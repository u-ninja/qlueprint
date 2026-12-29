//! Saved connections: settings in `<app data>/connections.json`, Postgres, MySQL and SQL Server
//! passwords (or a Microsoft sign-in's refresh token) in the OS credential store (Windows
//! Credential Manager, macOS Keychain, Secret Service). Neither the file nor the UI ever holds one.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use keyring::Entry;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use crate::audit::{Audit, Details, Engine, EventKind};
use crate::db::{self, CommandError, ConnectRequest, Connections, ErrorCode, Server, ServerLogin};
use crate::mssql::{MssqlLogin, MssqlServer};
use crate::ssh::{SshAuth, SshTunnel};

// The name from before the rename to QluePrint: saved passwords are filed under it, so it stays
const KEYRING_SERVICE: &str = "QueryCraft";
const FILE: &str = "connections.json";
// Windows Credential Manager holds 2560 bytes per entry, as UTF-16, and a Microsoft refresh
// token can be longer: there, a longer secret continues in the entries `<id>#1`, `<id>#2`, …
const PART_UNITS: usize = if cfg!(windows) { 1280 } else { usize::MAX };

/// A `ConnectRequest` minus its secrets.
#[derive(Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SavedConfig {
    Postgres(Server),
    Mysql(Server),
    Mssql(MssqlServer),
    Sqlite { path: String },
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct SavedConnection {
    id: String,
    label: String,
    config: SavedConfig,
}

impl SavedConfig {
    fn ssh(&self) -> Option<&SshTunnel> {
        match self {
            Self::Postgres(s) | Self::Mysql(s) => s.ssh.as_ref(),
            Self::Mssql(s) => s.ssh.as_ref(),
            Self::Sqlite { .. } => None,
        }
    }
}

impl SavedConnection {
    pub(crate) fn id(&self) -> &str {
        &self.id
    }

    pub(crate) fn label(&self) -> &str {
        &self.label
    }

    /// What audit entries say about this connection: never the password.
    fn audit_details(&self) -> Details {
        Details {
            label: Some(self.label.clone()),
            ..config_details(&self.config)
        }
    }
}

/// What audit entries say about a connection's settings: never the password.
fn config_details(config: &SavedConfig) -> Details {
    let server = |engine, s: &Server| Details {
        engine: Some(engine),
        target: Some(format!("{}@{}:{}", s.user, s.host, s.port)),
        database: (!s.database.is_empty()).then(|| s.database.clone()),
        ..Default::default()
    };
    let mut details = match config {
        SavedConfig::Postgres(s) => server(Engine::Postgres, s),
        SavedConfig::Mysql(s) => server(Engine::Mysql, s),
        SavedConfig::Mssql(s) => {
            let user = Some(s.user.trim())
                .filter(|u| !u.is_empty())
                .map_or_else(String::new, |u| format!("{u}@"));
            Details {
                engine: Some(Engine::Mssql),
                target: Some(format!("{user}{}:{}", s.address(), s.port)),
                database: (!s.database.is_empty()).then(|| s.database.clone()),
                ..Default::default()
            }
        }
        SavedConfig::Sqlite { path } => Details {
            engine: Some(Engine::Sqlite),
            target: Some(path.clone()),
            ..Default::default()
        },
    };
    // `via user@ssh:22` when the connection goes through an SSH tunnel
    if let (Some(ssh), Some(target)) = (config.ssh(), details.target.as_mut()) {
        target.push_str(&format!(" via {}", ssh.target()));
    }
    details
}

/// A connection name as saved: trimmed, and never blank.
fn clean_label(label: &str) -> Result<String, CommandError> {
    let label = label.trim();
    if label.is_empty() {
        return Err(CommandError::new(
            ErrorCode::InvalidInput,
            "Give the connection a name.",
        ));
    }
    Ok(label.to_owned())
}

pub struct Saved {
    file: PathBuf,
    // Held only to read or swap the list, never across an await.
    list: Mutex<Vec<SavedConnection>>,
}

fn save_failed(what: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        ErrorCode::SaveFailed,
        format!("Couldn't save {what}: {error}"),
    )
}

fn credential_failed(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(
        ErrorCode::CredentialFailed,
        format!("Couldn't use the system credential store: {error}"),
    )
}

/// The credential store entry for one saved connection's password.
fn credential(id: &str) -> Result<Entry, CommandError> {
    Entry::new(KEYRING_SERVICE, id).map_err(credential_failed)
}

/// `secret` cut into pieces of at most `max` UTF-16 units, never inside a character.
fn parts(mut secret: &str, max: usize) -> Vec<&str> {
    let mut parts = Vec::new();
    loop {
        let mut units = 0;
        let end = secret.char_indices().find(|(_, c)| {
            units += c.len_utf16();
            units > max
        });
        let Some((end, _)) = end else {
            parts.push(secret);
            return parts;
        };
        parts.push(&secret[..end]);
        secret = &secret[end..];
    }
}

/// The entry holding the `n`th continuation of a long secret.
fn continuation(id: &str, n: usize) -> Result<Entry, CommandError> {
    credential(&format!("{id}#{n}"))
}

/// Deletes the continuation entries from the `n`th on.
fn delete_continuations(id: &str, n: usize) -> Result<(), CommandError> {
    if PART_UNITS == usize::MAX {
        return Ok(());
    }
    for n in n.. {
        match continuation(id, n)?.delete_credential() {
            Ok(()) => {}
            Err(keyring::Error::NoEntry) => break,
            Err(e) => return Err(credential_failed(e)),
        }
    }
    Ok(())
}

/// A connection's secret once read from or written to the credential store (`None`: there's no
/// entry). Concurrent first reads wait for one Keychain read.
type SecretCell = Arc<tokio::sync::OnceCell<Option<String>>>;

// Secrets this run, by connection id. Each read of the macOS Keychain can prompt for the login
// password (always, for an unsigned dev build), so a connection's secret is read at most once.
static SECRETS: LazyLock<Mutex<HashMap<String, SecretCell>>> = LazyLock::new(Default::default);

fn secrets() -> std::sync::MutexGuard<'static, HashMap<String, SecretCell>> {
    SECRETS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Runs a credential store call on Tokio's blocking pool: it can wait on a Keychain prompt.
async fn keychain<T: Send + 'static>(
    id: &str,
    call: impl FnOnce(&str, Entry) -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    let entry = credential(id)?;
    let id = id.to_owned();
    tokio::task::spawn_blocking(move || call(&id, entry))
        .await
        .map_err(credential_failed)?
}

/// Removes a stored secret and its continuations; whether there was one.
async fn delete_secret(id: &str) -> Result<bool, CommandError> {
    secrets().remove(id);
    keychain(id, |id, entry| {
        delete_continuations(id, 1)?;
        match entry.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(e) => Err(credential_failed(e)),
        }
    })
    .await
}

/// The connection's stored secret (password or refresh token), `None` when it has none
async fn read_secret(id: &str) -> Result<Option<String>, CommandError> {
    let cell = secrets().entry(id.to_owned()).or_default().clone();
    cell.get_or_try_init(|| {
        keychain(id, |id, entry| {
            let mut secret = match entry.get_password() {
                Ok(secret) => secret,
                Err(keyring::Error::NoEntry) => return Ok(None),
                Err(e) => return Err(credential_failed(e)),
            };
            if PART_UNITS != usize::MAX {
                for n in 1.. {
                    match continuation(id, n)?.get_password() {
                        Ok(part) => secret.push_str(&part),
                        Err(keyring::Error::NoEntry) => break,
                        Err(e) => return Err(credential_failed(e)),
                    }
                }
            }
            Ok(Some(secret))
        })
    })
    .await
    .cloned()
}

async fn store_secret(id: &str, secret: &str) -> Result<(), CommandError> {
    let owned = secret.to_owned();
    keychain(id, move |id, entry| {
        let parts = parts(&owned, PART_UNITS);
        entry.set_password(parts[0]).map_err(credential_failed)?;
        for (n, part) in parts.iter().enumerate().skip(1) {
            continuation(id, n)?
                .set_password(part)
                .map_err(credential_failed)?;
        }
        // Left over from a longer secret
        delete_continuations(id, parts.len())
    })
    .await?;
    let cell = tokio::sync::OnceCell::new_with(Some(Some(secret.to_owned())));
    secrets().insert(id.to_owned(), Arc::new(cell));
    Ok(())
}

/// Opens `request`'s pool; a failure is audited as ConnectionFailed under `id` (None: nothing
/// was saved).
async fn open_audited(
    request: impl Future<Output = Result<ConnectRequest, CommandError>>,
    id: Option<&str>,
    details: &Details,
    audit: &Audit,
) -> Result<db::Open, CommandError> {
    let opened = async { db::open(request.await?).await }.await;
    if let Err(error) = &opened {
        let details = details.clone().with_error(error);
        audit.record(EventKind::ConnectionFailed, id, details).await;
    }
    opened
}

impl Saved {
    pub fn load(dir: PathBuf) -> Self {
        let file = dir.join(FILE);
        let list = match fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|_| {
                // Keep the unreadable file for the user instead of overwriting it on the next save
                let _ = fs::rename(&file, file.with_extension("json.unreadable"));
                Vec::new()
            }),
            Err(_) => Vec::new(),
        };
        Self {
            file,
            list: Mutex::new(list),
        }
    }

    fn snapshot(&self) -> Vec<SavedConnection> {
        self.list.lock().expect("saved lock poisoned").clone()
    }

    fn find(&self, id: &str) -> Option<SavedConnection> {
        let list = self.list.lock().expect("saved lock poisoned");
        list.iter().find(|s| s.id == id).cloned()
    }

    /// The audit details of a saved connection, `None` if it no longer exists.
    pub(crate) fn audit_details(&self, id: &str) -> Option<Details> {
        self.find(id).map(|s| s.audit_details())
    }

    /// Writes the new list to disk, then makes it current. Write-then-rename, so a crash
    /// mid-write leaves the previous file intact.
    fn replace(&self, list: Vec<SavedConnection>) -> Result<(), CommandError> {
        write_json(&self.file, &list).map_err(|e| save_failed("the connection", e))?;
        *self.list.lock().expect("saved lock poisoned") = list;
        Ok(())
    }

    /// The request that opens a saved connection, with its password from the credential store.
    pub(crate) async fn request(&self, id: &str) -> Result<ConnectRequest, CommandError> {
        let entry = self.find(id).ok_or_else(missing)?;
        connect_request(id, entry.config).await
    }

    /// Changes one saved connection in place (same id, same position) and writes the list.
    fn edit(
        &self,
        id: &str,
        change: impl FnOnce(&mut SavedConnection),
    ) -> Result<SavedConnection, CommandError> {
        let mut list = self.snapshot();
        let entry = list.iter_mut().find(|s| s.id == id).ok_or_else(missing)?;
        change(entry);
        let entry = entry.clone();
        self.replace(list)?;
        Ok(entry)
    }

    /// Renames a saved connection; the name is trimmed and can't be blank.
    fn rename(&self, id: &str, label: &str) -> Result<SavedConnection, CommandError> {
        let label = clean_label(label)?;
        self.edit(id, |s| s.label = label)
    }
}

fn missing() -> CommandError {
    CommandError::new(
        ErrorCode::InvalidInput,
        "This saved connection no longer exists.",
    )
}

/// What gets saved from a request: its settings, its password (empty for none or SQLite) and its
/// SSH password or key passphrase (empty for none).
fn split(request: &ConnectRequest) -> (SavedConfig, String, String) {
    let config = match request {
        ConnectRequest::Postgres(login) => SavedConfig::Postgres(login.server.clone()),
        ConnectRequest::Mysql(login) => SavedConfig::Mysql(login.server.clone()),
        ConnectRequest::Mssql(login) => SavedConfig::Mssql(login.server.clone()),
        ConnectRequest::Sqlite { path } => SavedConfig::Sqlite { path: path.clone() },
    };
    let (password, ssh_secret) = request.secrets();
    (config, password.to_owned(), ssh_secret.to_owned())
}

/// The credential store entry for a connection's SSH password or key passphrase.
fn ssh_entry(id: &str) -> String {
    format!("{id}#ssh")
}

/// Keeps the SSH secret of a connection that just opened: stored if the tunnel uses one, else
/// removed (the tunnel was turned off or switched to the agent). Returns whether one was stored.
async fn keep_ssh_secret(
    id: &str,
    config: &SavedConfig,
    secret: &str,
    had_tunnel: bool,
) -> Result<bool, CommandError> {
    match config.ssh() {
        Some(ssh) if ssh.has_secret() && !secret.is_empty() => {
            store_secret(&ssh_entry(id), secret).await?;
            Ok(true)
        }
        _ => {
            if had_tunnel {
                delete_secret(&ssh_entry(id)).await?;
            }
            Ok(false)
        }
    }
}

/// `request` with the secrets left blank filled from the credential store, as saved under `id`
/// (whose settings were `old`). The SSH secret is reused only for the same SSH server, port, user,
/// sign-in and key file, so a saved secret is never sent to another host.
async fn fill_blanks(
    id: &str,
    old: &SavedConfig,
    mut request: ConnectRequest,
) -> Result<ConnectRequest, CommandError> {
    let ssh = request.ssh().map(|(ssh, _)| ssh.clone());
    let Some((password, ssh_secret)) = request.secrets_mut() else {
        return Ok(request);
    };
    let read_password = password.is_empty();
    if read_password && !same_tunnel(old.ssh(), ssh.as_ref()) {
        // The saved password must not go through a different SSH server than it was saved with
        return Err(db::invalid("Enter the password again."));
    }
    let mut read_ssh = false;
    if let Some(ssh) = &ssh
        && ssh_secret.is_empty()
    {
        match reuse(old, ssh) {
            Reuse::Saved => read_ssh = true,
            Reuse::Ask => return Err(db::invalid("Enter the SSH password again.")),
            Reuse::Blank => {}
        }
    }
    let (saved_password, saved_ssh) = tokio::try_join!(
        async {
            if read_password {
                read_secret(id).await
            } else {
                Ok(None)
            }
        },
        async {
            if read_ssh {
                read_secret(&ssh_entry(id)).await
            } else {
                Ok(None)
            }
        }
    )?;
    // No entry means it was saved without a password
    if read_password {
        *password = saved_password.unwrap_or_default();
    }
    if read_ssh {
        *ssh_secret = saved_ssh.unwrap_or_default();
    }
    Ok(request)
}

/// Both without a tunnel, or the same SSH server, port, user, sign-in and key file.
fn same_tunnel(old: Option<&SshTunnel>, new: Option<&SshTunnel>) -> bool {
    match (old, new) {
        (None, None) => true,
        (Some(old), Some(new)) => old.same_login(new),
        _ => false,
    }
}

/// What a blank SSH secret means for a tunnel, given the saved settings.
#[derive(Debug, PartialEq, Eq)]
enum Reuse {
    /// Same SSH server, port, user, sign-in and key file: use the stored secret.
    Saved,
    /// A password for a changed tunnel: the stored one must not go to it.
    Ask,
    /// Nothing to reuse (agent, or a key without a passphrase).
    Blank,
}

fn reuse(old: &SavedConfig, ssh: &SshTunnel) -> Reuse {
    if !ssh.has_secret() {
        Reuse::Blank
    } else if old.ssh().is_some_and(|saved| saved.same_login(ssh)) {
        Reuse::Saved
    } else if ssh.auth == SshAuth::Password {
        Reuse::Ask
    } else {
        Reuse::Blank
    }
}

/// What the credential store keeps for a connection that just opened: its password, or for a
/// Microsoft interactive sign-in the newest refresh token (the connect may have signed in again
/// or been given a new one).
fn secret(config: &SavedConfig, password: String) -> String {
    match config {
        SavedConfig::Mssql(server) => crate::entra::refresh_token(server).unwrap_or(password),
        _ => password,
    }
}

/// Writes `value` as pretty JSON to `file`, creating its directory. Write-then-rename, so a
/// crash mid-write leaves the previous file intact.
pub(crate) fn write_json(file: &Path, value: &impl Serialize) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_string_pretty(value).expect("JSON serializes");
    let tmp = file.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, file)
}

pub(crate) fn new_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{nanos:x}")
}

/// Registers a pool for a saved connection, closing it if one was already open.
async fn register(connections: &Connections, id: String, open: db::Open) {
    if let Some(duplicate) = connections.insert(id, open) {
        duplicate.close().await;
    }
}

#[tauri::command]
#[specta::specta]
pub fn list_saved(saved: State<'_, Saved>) -> Vec<SavedConnection> {
    saved.snapshot()
}

/// Connects, and saves the connection under `label` (trimmed, not blank) only once that worked.
#[tauri::command]
#[specta::specta]
pub async fn connect_and_save(
    request: ConnectRequest,
    label: String,
    saved: State<'_, Saved>,
    connections: State<'_, Connections>,
    audit: State<'_, Audit>,
) -> Result<SavedConnection, CommandError> {
    save_connection(request, label, &saved, &connections, &audit).await
}

/// `connect_and_save` without Tauri's State, so tests and local provisioning can call it.
pub(crate) async fn save_connection(
    request: ConnectRequest,
    label: String,
    saved: &Saved,
    connections: &Connections,
    audit: &Audit,
) -> Result<SavedConnection, CommandError> {
    let label = clean_label(&label)?;
    let (config, password, ssh_secret) = split(&request);
    let entry = SavedConnection {
        id: new_id(),
        label,
        config,
    };
    let details = entry.audit_details();
    // No connection id: nothing was saved
    let pool = open_audited(async { Ok(request) }, None, &details, audit).await?;
    let password = secret(&entry.config, password);

    let mut password_stored = false;
    let stored = async {
        if !password.is_empty() {
            store_secret(&entry.id, &password).await?;
            password_stored = true;
        }
        password_stored |= keep_ssh_secret(&entry.id, &entry.config, &ssh_secret, false).await?;
        let mut list = saved.snapshot();
        list.push(entry.clone());
        saved.replace(list)
    }
    .await;
    let id = Some(entry.id.as_str());
    if password_stored {
        audit
            .record(EventKind::CredentialStored, id, details.clone())
            .await;
    }
    if let Err(error) = stored {
        // Not saved, so don't leave it open either: the UI shows the error instead
        pool.close().await;
        return Err(error);
    }

    register(connections, entry.id.clone(), pool).await;
    audit
        .record(EventKind::ConnectionSaved, id, details.clone())
        .await;
    audit.record(EventKind::ConnectionOpened, id, details).await;
    Ok(entry)
}

/// Opens a saved connection; a no-op if it's already open (e.g. after a UI reload).
#[tauri::command]
#[specta::specta]
pub async fn connect_saved(
    id: String,
    saved: State<'_, Saved>,
    connections: State<'_, Connections>,
    audit: State<'_, Audit>,
) -> Result<(), CommandError> {
    if connections.is_open(&id) {
        return Ok(());
    }
    let Some(entry) = saved.find(&id) else {
        return Err(missing());
    };
    let details = entry.audit_details();
    let request = connect_request(&id, entry.config.clone());
    let pool = open_audited(request, Some(&id), &details, &audit).await?;
    // A refresh or a new sign-in replaced the stored refresh token
    if let SavedConfig::Mssql(server) = &entry.config
        && let Some(refresh) = crate::entra::refresh_token(server)
        && read_secret(&id).await.ok().flatten().as_ref() != Some(&refresh)
    {
        store_secret(&id, &refresh).await?;
        audit
            .record(EventKind::CredentialStored, Some(&id), details.clone())
            .await;
    }
    register(&connections, id.clone(), pool).await;
    audit
        .record(EventKind::ConnectionOpened, Some(&id), details)
        .await;
    Ok(())
}

/// Renames a saved connection. Returns it as saved.
#[tauri::command]
#[specta::specta]
pub async fn rename_saved(
    id: String,
    label: String,
    saved: State<'_, Saved>,
    audit: State<'_, Audit>,
) -> Result<SavedConnection, CommandError> {
    let entry = saved.rename(&id, &label)?;
    audit
        .record(EventKind::ConnectionSaved, Some(&id), entry.audit_details())
        .await;
    Ok(entry)
}

/// Changes a saved connection's settings and name, keeping its id. An empty password keeps the
/// saved one. Like `connect_and_save`, nothing changes unless the new settings connect; the
/// connection is then (re)opened with them.
#[tauri::command]
#[specta::specta]
pub async fn update_saved(
    id: String,
    request: ConnectRequest,
    label: String,
    saved: State<'_, Saved>,
    connections: State<'_, Connections>,
    audit: State<'_, Audit>,
) -> Result<SavedConnection, CommandError> {
    update(&id, request, &label, &saved, &connections, &audit).await
}

/// `update_saved` without Tauri's State, for tests.
pub(crate) async fn update(
    id: &str,
    request: ConnectRequest,
    label: &str,
    saved: &Saved,
    connections: &Connections,
    audit: &Audit,
) -> Result<SavedConnection, CommandError> {
    let label = clean_label(label)?;
    let old = saved.find(id).ok_or_else(missing)?;
    let (config, password, ssh_secret) = split(&request);
    let request = fill_blanks(id, &old.config, request).await?;
    // The secrets as opened (blanks filled), which is what's kept
    let ssh_secret = if ssh_secret.is_empty() {
        request.secrets().1.to_owned()
    } else {
        ssh_secret
    };
    let entry = SavedConnection {
        id: id.to_owned(),
        label,
        config,
    };
    let details = entry.audit_details();
    let pool = open_audited(async { Ok(request) }, Some(id), &details, audit).await?;
    let password = secret(&entry.config, password);

    let mut password_stored = false;
    let stored = async {
        if !password.is_empty() {
            store_secret(id, &password).await?;
            password_stored = true;
        }
        let had_tunnel = old.config.ssh().is_some();
        password_stored |= keep_ssh_secret(id, &entry.config, &ssh_secret, had_tunnel).await?;
        let (config, label) = (entry.config.clone(), entry.label.clone());
        saved.edit(id, |s| {
            s.config = config;
            s.label = label;
        })
    }
    .await;
    if password_stored {
        audit
            .record(EventKind::CredentialStored, Some(id), details.clone())
            .await;
    }
    if let Err(error) = stored {
        pool.close().await;
        return Err(error);
    }
    audit
        .record(EventKind::ConnectionSaved, Some(id), details.clone())
        .await;

    // Swap the pool: the old one (and its other-database pools) used the old settings
    if let Some(old) = connections.remove(id) {
        old.close().await;
        audit
            .record(EventKind::ConnectionClosed, Some(id), details.clone())
            .await;
    }
    register(connections, id.to_owned(), pool).await;
    audit
        .record(EventKind::ConnectionOpened, Some(id), details)
        .await;
    Ok(entry)
}

/// Turns on "Show all databases" for a saved connection and reopens it, keeping the stored
/// password. Like `update_saved`, nothing changes if it doesn't reopen.
#[tauri::command]
#[specta::specta]
pub async fn show_all_databases(
    id: String,
    saved: State<'_, Saved>,
    connections: State<'_, Connections>,
    audit: State<'_, Audit>,
) -> Result<SavedConnection, CommandError> {
    show_all(&id, &saved, &connections, &audit).await
}

/// `show_all_databases` without Tauri's State, for tests.
pub(crate) async fn show_all(
    id: &str,
    saved: &Saved,
    connections: &Connections,
    audit: &Audit,
) -> Result<SavedConnection, CommandError> {
    let entry = saved.find(id).ok_or_else(missing)?;
    // An empty password makes `update` use the stored one
    let request = with_password(showing_all(entry.config)?, String::new(), String::new());
    update(id, request, &entry.label, saved, connections, audit).await
}

/// `config` with "Show all databases" on.
fn showing_all(mut config: SavedConfig) -> Result<SavedConfig, CommandError> {
    match &mut config {
        SavedConfig::Postgres(s) | SavedConfig::Mysql(s) => s.show_all_databases = true,
        SavedConfig::Mssql(s) => s.show_all_databases = true,
        SavedConfig::Sqlite { .. } => {
            return Err(db::invalid("A SQLite file is a single database."));
        }
    }
    Ok(config)
}

/// Tries settings without saving them or storing the password. With `saved_id` and an empty
/// password, the saved connection's password is used, as `update_saved` would.
#[tauri::command]
#[specta::specta]
pub async fn test_connection(
    request: ConnectRequest,
    saved_id: Option<String>,
    saved: State<'_, Saved>,
    audit: State<'_, Audit>,
) -> Result<(), CommandError> {
    test(request, saved_id.as_deref(), &saved, &audit).await
}

/// `test_connection` without Tauri's State, for tests.
pub(crate) async fn test(
    request: ConnectRequest,
    saved_id: Option<&str>,
    saved: &Saved,
    audit: &Audit,
) -> Result<(), CommandError> {
    let (config, ..) = split(&request);
    let details = config_details(&config);
    let request = match saved_id.and_then(|id| saved.find(id).map(|old| (id, old))) {
        Some((id, old)) => fill_blanks(id, &old.config, request).await?,
        None => request,
    };
    // No connection id: nothing is saved, and the pool closes right away
    let pool = open_audited(async { Ok(request) }, None, &details, audit).await?;
    pool.close().await;
    audit
        .record(EventKind::ConnectionOpened, None, details.clone())
        .await;
    audit
        .record(EventKind::ConnectionClosed, None, details)
        .await;
    Ok(())
}

/// A saved connection's request, with the password (if any) from the credential store.
async fn connect_request(id: &str, config: SavedConfig) -> Result<ConnectRequest, CommandError> {
    if matches!(config, SavedConfig::Sqlite { .. }) {
        return Ok(with_password(config, String::new(), String::new()));
    }
    let wants_ssh = config.ssh().is_some_and(SshTunnel::has_secret);
    // Two keychain reads, which can each wait on a prompt: together
    let (password, ssh_secret) = tokio::try_join!(read_secret(id), async {
        if wants_ssh {
            read_secret(&ssh_entry(id)).await
        } else {
            Ok(None)
        }
    })?;
    // No entry means it was saved without a password
    let (password, ssh_secret) = (password.unwrap_or_default(), ssh_secret.unwrap_or_default());
    Ok(with_password(config, password, ssh_secret))
}

/// The inverse of `split`.
fn with_password(config: SavedConfig, password: String, ssh_secret: String) -> ConnectRequest {
    match config {
        SavedConfig::Postgres(server) => ConnectRequest::Postgres(ServerLogin {
            server,
            password,
            ssh_secret,
        }),
        SavedConfig::Mysql(server) => ConnectRequest::Mysql(ServerLogin {
            server,
            password,
            ssh_secret,
        }),
        SavedConfig::Mssql(server) => ConnectRequest::Mssql(MssqlLogin {
            server,
            password,
            ssh_secret,
        }),
        SavedConfig::Sqlite { path } => ConnectRequest::Sqlite { path },
    }
}

/// Forgets a saved connection and its password, closing it if open.
#[tauri::command]
#[specta::specta]
pub async fn forget_saved(
    id: String,
    saved: State<'_, Saved>,
    connections: State<'_, Connections>,
    audit: State<'_, Audit>,
) -> Result<(), CommandError> {
    forget(&id, &saved, &connections, &audit).await
}

/// `forget_saved` without Tauri's State, for local databases whose data was deleted.
pub(crate) async fn forget(
    id: &str,
    saved: &Saved,
    connections: &Connections,
    audit: &Audit,
) -> Result<(), CommandError> {
    let details = saved.audit_details(id).unwrap_or_default();
    let list = saved
        .snapshot()
        .into_iter()
        .filter(|s| s.id != id)
        .collect();
    saved.replace(list)?;
    let forgotten = Some(id);
    audit
        .record(EventKind::ConnectionForgotten, forgotten, details.clone())
        .await;
    let mut deleted = delete_secret(id).await?;
    deleted |= delete_secret(&ssh_entry(id)).await?;
    if deleted {
        audit
            .record(EventKind::CredentialDeleted, forgotten, details.clone())
            .await;
    }
    if let Some(pool) = connections.remove(id) {
        pool.close().await;
        audit
            .record(EventKind::ConnectionClosed, forgotten, details)
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_reloads_without_passwords() {
        let dir = std::env::temp_dir().join(format!("qc-saved-{}", new_id()));
        let saved = Saved::load(dir.clone());
        let entry = SavedConnection {
            id: "a".into(),
            label: "shop@localhost".into(),
            config: SavedConfig::Postgres(Server {
                host: "localhost".into(),
                port: 5432,
                user: "postgres".into(),
                database: "shop".into(),
                show_all_databases: true,
                ..Default::default()
            }),
        };
        saved.replace(vec![entry]).unwrap();

        let text = fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(!text.contains("password"));
        assert!(text.contains(r#""showAllDatabases": true"#));
        let reloaded = Saved::load(dir.clone()).snapshot();
        assert_eq!(reloaded.len(), 1);
        assert_eq!(reloaded[0].label, "shop@localhost");
        let _ = fs::remove_dir_all(dir);
    }

    fn tunnel(host: &str, port: u16, user: &str, auth: SshAuth, key: &str) -> SshTunnel {
        SshTunnel {
            host: host.into(),
            port,
            user: user.into(),
            auth,
            key_file: key.into(),
        }
    }

    fn tunnelled(ssh: Option<SshTunnel>) -> SavedConfig {
        SavedConfig::Postgres(Server {
            host: "db.internal".into(),
            port: 5432,
            user: "app".into(),
            ssh,
            ..Default::default()
        })
    }

    #[test]
    fn connections_saved_before_tunnels_still_load() {
        let old = r#"[{"id":"a","label":"x","config":{"kind":"postgres","host":"h","port":5432,"user":"u","database":""}},
            {"id":"b","label":"y","config":{"kind":"mssql","host":"h","port":1433,"user":"u","database":"","auth":"sql_login","encrypt":true,"trustServerCertificate":false}}]"#;
        let list: Vec<SavedConnection> = serde_json::from_str(old).unwrap();
        assert!(list.iter().all(|c| c.config.ssh().is_none()));
        // And a request from the UI without the new field
        let login: ServerLogin = serde_json::from_str(
            r#"{"host":"h","port":1,"user":"u","database":"","password":"p"}"#,
        )
        .unwrap();
        assert!(login.ssh_secret.is_empty() && login.server.ssh.is_none());
    }

    #[test]
    fn the_saved_file_keeps_tunnel_settings_but_no_secret() {
        let dir = std::env::temp_dir().join(format!("qc-saved-{}", new_id()));
        let saved = Saved::load(dir.clone());
        let ssh = tunnel(
            "bastion",
            22,
            "ada",
            SshAuth::KeyFile,
            "/home/ada/.ssh/id_ed25519",
        );
        saved
            .replace(vec![SavedConnection {
                id: "a".into(),
                label: "db".into(),
                config: tunnelled(Some(ssh.clone())),
            }])
            .unwrap();
        let text = fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(text.contains(r#""auth": "key_file""#) && text.contains("id_ed25519"));
        assert!(!text.to_lowercase().contains("secret") && !text.contains("passphrase"));
        assert_eq!(
            Saved::load(dir.clone()).snapshot()[0].config.ssh(),
            Some(&ssh)
        );
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_blank_ssh_secret_is_reused_only_for_the_same_login() {
        let saved = tunnel("bastion", 22, "ada", SshAuth::Password, "");
        let old = tunnelled(Some(saved.clone()));
        assert_eq!(reuse(&old, &saved), Reuse::Saved);
        // Host compare ignores case and padding
        assert_eq!(
            reuse(&old, &tunnel(" BASTION ", 22, "ada", SshAuth::Password, "")),
            Reuse::Saved
        );
        for changed in [
            tunnel("other", 22, "ada", SshAuth::Password, ""),
            tunnel("bastion", 2222, "ada", SshAuth::Password, ""),
            tunnel("bastion", 22, "bob", SshAuth::Password, ""),
        ] {
            assert_eq!(reuse(&old, &changed), Reuse::Ask);
        }
        // Another sign-in or key file: the password isn't a passphrase, nothing carries over
        let key = tunnel("bastion", 22, "ada", SshAuth::KeyFile, "/k1");
        assert_eq!(reuse(&old, &key), Reuse::Blank);
        let old_key = tunnelled(Some(key.clone()));
        assert_eq!(reuse(&old_key, &key), Reuse::Saved);
        assert_eq!(
            reuse(
                &old_key,
                &tunnel("bastion", 22, "ada", SshAuth::KeyFile, "/k2")
            ),
            Reuse::Blank
        );
        // The agent has no secret to reuse; a tunnel that wasn't there has none either
        assert_eq!(
            reuse(&old, &tunnel("bastion", 22, "ada", SshAuth::Agent, "")),
            Reuse::Blank
        );
        assert_eq!(reuse(&tunnelled(None), &saved), Reuse::Ask);
    }

    #[test]
    fn a_changed_tunnel_asks_for_the_password_before_anything_is_read() {
        let saved = tunnel("bastion", 22, "ada", SshAuth::Password, "");
        let old = tunnelled(Some(saved));
        let request = with_password(
            tunnelled(Some(tunnel("evil", 22, "ada", SshAuth::Password, ""))),
            // A typed database password, so the credential store isn't touched
            "db-password".into(),
            String::new(),
        );
        let error = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(fill_blanks("a", &old, request))
            .err()
            .expect("asks again");
        assert_eq!(error.message(), "Enter the SSH password again.");
    }

    #[test]
    fn a_blank_database_password_is_not_reused_through_a_changed_tunnel() {
        let a = tunnel("bastion", 22, "ada", SshAuth::Agent, "");
        let b = tunnel("other", 22, "ada", SshAuth::Agent, "");
        assert!(same_tunnel(None, None));
        assert!(same_tunnel(Some(&a), Some(&a)));
        assert!(!same_tunnel(Some(&a), Some(&b)));
        assert!(!same_tunnel(None, Some(&a)));
        assert!(!same_tunnel(Some(&a), None));
        // End to end: the check comes before the credential store is read
        let run = |old: SavedConfig, new: SavedConfig| {
            let request = with_password(new, String::new(), String::new());
            tokio::runtime::Builder::new_current_thread()
                .build()
                .unwrap()
                .block_on(fill_blanks("a", &old, request))
                .err()
                .map(|e| e.message().to_owned())
        };
        let message = run(tunnelled(Some(a.clone())), tunnelled(Some(b)));
        assert_eq!(message.as_deref(), Some("Enter the password again."));
        let message = run(tunnelled(None), tunnelled(Some(a)));
        assert_eq!(message.as_deref(), Some("Enter the password again."));
    }

    #[test]
    fn audit_names_the_tunnel_in_the_target() {
        let config = tunnelled(Some(tunnel("bastion", 22, "ada", SshAuth::Agent, "")));
        let details = config_details(&config);
        assert_eq!(
            details.target.as_deref(),
            Some("app@db.internal:5432 via ada@bastion:22")
        );
        assert_eq!(
            config_details(&tunnelled(None)).target.as_deref(),
            Some("app@db.internal:5432")
        );
    }

    #[test]
    fn splits_long_secrets_to_fit_a_windows_credential() {
        assert_eq!(parts("", 4), [""]);
        assert_eq!(parts("abcd", 4), ["abcd"]);
        assert_eq!(parts("abcdefghi", 4), ["abcd", "efgh", "i"]);
        // A character that takes two units moves to the next part whole
        assert_eq!(parts("abc\u{1F511}d", 4), ["abc", "\u{1F511}d"]);
        let token = "x".repeat(4000);
        let split = parts(&token, 1280);
        assert!(split.iter().all(|p| p.len() <= 1280));
        assert_eq!(split.concat(), token);
    }

    /// A secret longer than one Windows credential, through the real store: `-- --ignored`
    #[tokio::test]
    #[ignore]
    async fn round_trips_a_long_secret_through_the_os_store() {
        let id = new_id();
        for secret in ["x".repeat(4000), "short".into()] {
            store_secret(&id, &secret).await.unwrap();
            secrets().remove(&id);
            assert_eq!(read_secret(&id).await.unwrap(), Some(secret));
        }
        keychain(&id, |id, entry| {
            delete_continuations(id, 1)?;
            entry.delete_credential().map_err(credential_failed)
        })
        .await
        .unwrap();
    }

    /// Touches the real OS credential store, so it only runs when asked: `cargo test -- --ignored`
    #[test]
    #[ignore]
    fn round_trips_a_password_through_the_os_store() {
        let entry = Entry::new("QueryCraft-test", &new_id()).unwrap();
        entry.set_password("s3cret").unwrap();
        assert_eq!(entry.get_password().unwrap(), "s3cret");
        entry.delete_credential().unwrap();
        assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
    }

    /// Files written before MySQL support keep loading: the JSON shape didn't change.
    #[test]
    fn reads_flat_server_configs() {
        let json = r#"[
            {"id":"a","label":"pg","config":{"kind":"postgres","host":"h","port":5432,"user":"u","database":""}},
            {"id":"b","label":"my","config":{"kind":"mysql","host":"h","port":3306,"user":"root","database":"shop"}}
        ]"#;
        let list: Vec<SavedConnection> = serde_json::from_str(json).unwrap();
        assert!(matches!(&list[0].config, SavedConfig::Postgres(s) if s.port == 5432));
        assert!(matches!(&list[1].config, SavedConfig::Mysql(s) if s.database == "shop"));
        // Saved before the SSL option: today's behaviour, prefer
        assert!(
            matches!(&list[0].config, SavedConfig::Postgres(s) if s.ssl_mode == db::SslMode::Prefer)
        );
    }

    /// The SSL mode and SQL Server's settings round-trip; the default mode isn't written.
    #[test]
    fn saves_ssl_modes_and_sql_server_settings() {
        let json = r#"[
            {"id":"a","label":"pg","config":{"kind":"postgres","host":"h","port":5432,"user":"u","database":"","sslMode":"verify-full","sslCa":"/ca.pem"}},
            {"id":"b","label":"az","config":{"kind":"mssql","host":"x.database.windows.net","port":1433,"user":"ada@contoso.com","database":"shop",
              "auth":"entra_interactive","encrypt":true,"trustServerCertificate":false}}
        ]"#;
        let list: Vec<SavedConnection> = serde_json::from_str(json).unwrap();
        assert!(
            matches!(&list[0].config, SavedConfig::Postgres(s) if s.ssl_mode == db::SslMode::VerifyFull && s.ssl_ca == "/ca.pem")
        );
        let SavedConfig::Mssql(server) = &list[1].config else {
            panic!("not SQL Server")
        };
        assert_eq!(server.auth, crate::mssql::MssqlAuth::EntraInteractive);
        assert!(server.instance.is_empty() && server.tenant_id.is_empty());
        assert_eq!(
            config_details(&list[1].config).target.as_deref(),
            Some("ada@contoso.com@x.database.windows.net:1433")
        );
        let text = serde_json::to_string(&list).unwrap();
        assert!(text.contains(r#""sslMode":"verify-full""#));
        let plain = SavedConfig::Mysql(Server::default());
        assert!(!serde_json::to_string(&plain).unwrap().contains("sslMode"));
    }

    /// The password goes to the OS store only; the audit file never sees it, even when the
    /// connect fails and the entry records the error.
    #[tokio::test]
    async fn connect_and_save_never_writes_the_password_to_the_audit_log() {
        use crate::audit::tests::{file_text, temp_dir};
        let dir = temp_dir();
        let saved = Saved::load(dir.clone());
        let connections = Connections::default();
        let audit = Audit::open(&dir).await;
        let password = "hunter2-do-not-log";
        // Nothing listens on port 1, so the connect fails before the credential store is used
        let request = ConnectRequest::Postgres(ServerLogin {
            server: Server {
                host: "127.0.0.1".into(),
                port: 1,
                user: "app".into(),
                database: "shop".into(),
                show_all_databases: false,
                ..Default::default()
            },
            password: password.into(),
            ssh_secret: String::new(),
        });
        let result = save_connection(request, "shop".into(), &saved, &connections, &audit).await;
        assert!(result.is_err());

        // A SQLite connection saves and opens for real
        let file = dir.join("shop.db");
        fs::write(&file, b"").unwrap();
        let path = file.to_string_lossy().into_owned();
        let request = ConnectRequest::Sqlite { path };
        save_connection(request, "shop.db".into(), &saved, &connections, &audit)
            .await
            .unwrap();
        let report = audit.verify().await.unwrap();
        assert!(report.intact && report.entries == 3);

        let text = file_text(audit, &dir).await;
        assert!(text.contains("connection_failed") && text.contains("app@127.0.0.1:1"));
        assert!(text.contains("connection_saved") && text.contains("connection_opened"));
        assert!(!text.contains(password));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn renames_in_place_trimmed_and_never_blank() {
        let dir = std::env::temp_dir().join(format!("qc-saved-{}", new_id()));
        let saved = Saved::load(dir.clone());
        let entry = |id: &str| SavedConnection {
            id: id.into(),
            label: id.into(),
            config: SavedConfig::Sqlite {
                path: "x.db".into(),
            },
        };
        saved.replace(vec![entry("a"), entry("b")]).unwrap();

        assert_eq!(saved.rename("a", "  Shop  ").unwrap().label, "Shop");
        assert!(saved.rename("a", "   ").is_err());
        assert!(saved.rename("missing", "x").is_err());
        let reloaded = Saved::load(dir.clone()).snapshot();
        let labels: Vec<_> = reloaded.iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels, ["Shop", "b"]);
        let _ = fs::remove_dir_all(dir);
    }

    /// Editing keeps the id and name, changes only once the new settings connect, and swaps
    /// the open pool.
    #[tokio::test]
    async fn update_keeps_the_entry_and_swaps_the_pool() {
        use crate::audit::tests::{file_text, temp_dir};
        let dir = temp_dir();
        let saved = Saved::load(dir.clone());
        let connections = Connections::default();
        let audit = Audit::open(&dir).await;
        let db = |name: &str| {
            let file = dir.join(name);
            fs::write(&file, b"").unwrap();
            ConnectRequest::Sqlite {
                path: file.to_string_lossy().into_owned(),
            }
        };
        let first = save_connection(db("a.db"), "Mine".into(), &saved, &connections, &audit)
            .await
            .unwrap();

        // A file in a missing folder can't open: nothing changes
        let bad = ConnectRequest::Sqlite {
            path: dir.join("nope/x.db").to_string_lossy().into_owned(),
        };
        assert!(
            update(&first.id, bad, "Mine", &saved, &connections, &audit)
                .await
                .is_err()
        );
        assert!(
            matches!(&saved.find(&first.id).unwrap().config, SavedConfig::Sqlite { path } if path.ends_with("a.db"))
        );

        assert!(
            update(&first.id, db("b.db"), "  ", &saved, &connections, &audit)
                .await
                .is_err()
        );
        let updated = update(
            &first.id,
            db("b.db"),
            " Ours ",
            &saved,
            &connections,
            &audit,
        )
        .await
        .unwrap();
        assert_eq!(
            (updated.id.as_str(), updated.label.as_str()),
            (first.id.as_str(), "Ours")
        );
        assert!(
            matches!(&saved.find(&first.id).unwrap().config, SavedConfig::Sqlite { path } if path.ends_with("b.db"))
        );
        assert_eq!(saved.snapshot().len(), 1);
        assert!(connections.is_open(&first.id));

        let text = file_text(audit, &dir).await;
        assert!(text.contains("connection_closed"));
        let _ = fs::remove_dir_all(dir);
    }

    /// Turning on "Show all databases" changes only that flag; when the server can't be
    /// reached, or there is none (SQLite), nothing changes.
    #[tokio::test]
    async fn show_all_databases_keeps_the_entry() {
        use crate::audit::tests::{file_text, temp_dir};
        let dir = temp_dir();
        let saved = Saved::load(dir.clone());
        let connections = Connections::default();
        let audit = Audit::open(&dir).await;
        // Nothing listens on port 1
        let server = Server {
            host: "127.0.0.1".into(),
            port: 1,
            user: "app".into(),
            database: "shop".into(),
            ..Default::default()
        };
        let id = new_id();
        let file = SavedConfig::Sqlite {
            path: "x.db".into(),
        };
        let entry = |id: &str, config| SavedConnection {
            id: id.into(),
            label: "Shop".into(),
            config,
        };
        saved
            .replace(vec![
                entry(&id, SavedConfig::Postgres(server.clone())),
                entry("file", file.clone()),
            ])
            .unwrap();
        // The stored password, cached so the test leaves the OS store alone
        let password = "hunter2-do-not-log";
        let cell = tokio::sync::OnceCell::new_with(Some(Some(password.to_owned())));
        secrets().insert(id.clone(), Arc::new(cell));

        let on = showing_all(SavedConfig::Postgres(server)).unwrap();
        assert!(matches!(on, SavedConfig::Postgres(s) if s.show_all_databases && s.port == 1));

        let failed = show_all(&id, &saved, &connections, &audit).await;
        assert!(matches!(failed, Err(e) if matches!(e.code(), ErrorCode::ConnectFailed)));
        let refused = show_all("file", &saved, &connections, &audit).await;
        assert!(matches!(refused, Err(e) if matches!(e.code(), ErrorCode::InvalidInput)));
        assert!(matches!(
            &saved.find(&id).unwrap().config,
            SavedConfig::Postgres(s) if !s.show_all_databases
        ));
        assert!(!file_text(audit, &dir).await.contains(password));
        secrets().remove(&id);
        let _ = fs::remove_dir_all(dir);
    }

    /// The reopen itself, against a throwaway Postgres on localhost with trust authentication
    /// (it writes to the OS store, and removes what it wrote):
    /// `QLUEPRINT_PG_TRUST_PORT=5499 cargo test show_all_databases_reopens -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn show_all_databases_reopens_with_the_same_password() {
        use crate::audit::tests::temp_dir;
        let port = std::env::var("QLUEPRINT_PG_TRUST_PORT").expect("QLUEPRINT_PG_TRUST_PORT");
        let dir = temp_dir();
        let saved = Saved::load(dir.clone());
        let connections = Connections::default();
        let audit = Audit::open(&dir).await;
        let request = ConnectRequest::Postgres(ServerLogin {
            server: Server {
                host: "127.0.0.1".into(),
                port: port.parse().unwrap(),
                user: "postgres".into(),
                database: "postgres".into(),
                ..Default::default()
            },
            password: "kept".into(),
            ssh_secret: String::new(),
        });
        let first = save_connection(request, "Temp".into(), &saved, &connections, &audit)
            .await
            .unwrap();
        let other = Some("template1");
        let limited = connections.get(&first.id).unwrap();
        assert!(limited.pool_for(other).await.is_err());

        let entry = show_all(&first.id, &saved, &connections, &audit)
            .await
            .unwrap();
        assert_eq!((&entry.id, entry.label.as_str()), (&first.id, "Temp"));
        assert!(matches!(&entry.config, SavedConfig::Postgres(s) if s.show_all_databases));
        secrets().remove(&first.id);
        assert_eq!(
            read_secret(&first.id).await.unwrap().as_deref(),
            Some("kept")
        );
        let open = connections.get(&first.id).unwrap();
        assert!(open.pool_for(other).await.is_ok());

        forget(&first.id, &saved, &connections, &audit)
            .await
            .unwrap();
        let _ = fs::remove_dir_all(dir);
    }

    /// The name given at creation is saved trimmed; a blank one is refused before connecting.
    #[tokio::test]
    async fn saves_under_the_given_name() {
        use crate::audit::tests::temp_dir;
        let dir = temp_dir();
        let saved = Saved::load(dir.clone());
        let connections = Connections::default();
        let audit = Audit::open(&dir).await;
        let file = dir.join("shop.db");
        fs::write(&file, b"").unwrap();
        let request = || ConnectRequest::Sqlite {
            path: file.to_string_lossy().into_owned(),
        };
        let blank = save_connection(request(), " \t".into(), &saved, &connections, &audit).await;
        assert!(blank.is_err() && saved.snapshot().is_empty());
        let entry = save_connection(
            request(),
            "  Shop (dev) ".into(),
            &saved,
            &connections,
            &audit,
        )
        .await
        .unwrap();
        assert_eq!(entry.label, "Shop (dev)");
        assert_eq!(Saved::load(dir.clone()).snapshot()[0].label, "Shop (dev)");
        let _ = fs::remove_dir_all(dir);
    }

    /// Testing saves nothing, opens nothing, and keeps the password out of the audit log.
    #[tokio::test]
    async fn test_connection_saves_nothing() {
        use crate::audit::tests::{file_text, temp_dir};
        let dir = temp_dir();
        let audit = Audit::open(&dir).await;
        let saved = Saved::load(dir.clone());
        let password = "hunter2-do-not-log";
        let request = ConnectRequest::Postgres(ServerLogin {
            server: Server {
                host: "127.0.0.1".into(),
                port: 1,
                user: "app".into(),
                database: "shop".into(),
                show_all_databases: false,
                ..Default::default()
            },
            password: password.into(),
            ssh_secret: String::new(),
        });
        assert!(test(request, None, &saved, &audit).await.is_err());
        let file = dir.join("shop.db");
        fs::write(&file, b"").unwrap();
        let path = file.to_string_lossy().into_owned();
        test(ConnectRequest::Sqlite { path }, None, &saved, &audit)
            .await
            .unwrap();
        assert!(!dir.join(FILE).exists());

        let text = file_text(audit, &dir).await;
        assert!(text.contains("connection_failed") && text.contains("connection_closed"));
        assert!(!text.contains(password));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sets_an_unreadable_file_aside() {
        let dir = std::env::temp_dir().join(format!("qc-saved-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(FILE), "not json").unwrap();
        assert!(Saved::load(dir.clone()).snapshot().is_empty());
        assert!(dir.join("connections.json.unreadable").exists());
        let _ = fs::remove_dir_all(dir);
    }
}
