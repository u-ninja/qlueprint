//! SSH tunnels to a database server (docs/plans/ssh-tunnels.md).
//!
//! One SSH session per open connection; every database connection (the main pool, other
//! databases' pools, SQL Server's) gets its own `direct-tcpip` channel through `Tunnel::dial`.
//! Never log a secret, a key's contents or russh's debug output.

use std::collections::HashMap;
use std::io;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use russh::client::{self, Handle, KeyboardInteractiveAuthResponse, Msg};
use russh::keys::ssh_key::known_hosts::{HostPatterns, KnownHosts, Marker};
use russh::keys::{Algorithm, HashAlg, PrivateKeyWithHashAlg, PublicKey};
use russh::{Channel, ChannelOpenFailure, MethodKind, Preferred};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinSet;

use crate::audit::{Audit, Details, EventKind};
use crate::db::{CONNECT_TIMEOUT, CommandError, ErrorCode};

/// Where the SSH server is and how to sign in. The password or key passphrase is not here: it
/// lives in the OS credential store under `<id>#ssh` (saved.rs).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnel {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: SshAuth,
    /// A private key file's path (OpenSSH or PEM); never copied.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key_file: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SshAuth {
    Password,
    KeyFile,
    Agent,
}

impl SshTunnel {
    /// Whether this sign-in uses a secret (password or key passphrase) from the credential store.
    pub(crate) fn has_secret(&self) -> bool {
        self.auth != SshAuth::Agent
    }

    /// `user@host:port`, for the audit log and messages.
    pub(crate) fn target(&self) -> String {
        format!("{}@{}:{}", self.user, self.host.trim(), self.port)
    }

    /// The same server and sign-in: what a saved secret may be reused for.
    pub(crate) fn same_login(&self, other: &Self) -> bool {
        self.host.trim().eq_ignore_ascii_case(other.host.trim())
            && self.port == other.port
            && self.user == other.user
            && self.auth == other.auth
            && self.key_file == other.key_file
    }

    fn address(&self) -> String {
        format!("{}:{}", self.host.trim(), self.port)
    }

    fn method(&self) -> &'static str {
        match self.auth {
            SshAuth::Password => "password",
            SshAuth::KeyFile => "key",
            SshAuth::Agent => "agent",
        }
    }
}

/// A host key the user has not trusted yet, for the confirmation dialog.
#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HostKeyInfo {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    /// `SHA256:` and the base64 digest, as `ssh-keygen -l` prints it.
    pub fingerprint: String,
}

fn failed(message: impl Into<String>) -> CommandError {
    CommandError::new(ErrorCode::SshFailed, message)
}

// ---------------------------------------------------------------------------------------------
// Host keys

static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Where QluePrint's own `known_hosts` lives: the app data folder. Set once at startup.
pub fn init(dir: &Path) {
    let _ = DATA_DIR.set(dir.to_owned());
}

/// A key seen from a server that nothing recorded yet, waiting for the user's yes. Only what the
/// backend itself saw can be trusted, never what the UI sends.
static PENDING: Mutex<Option<HashMap<String, (PublicKey, Instant)>>> = Mutex::new(None);

/// How long the user has to answer the fingerprint dialog.
const PENDING_TTL: Duration = Duration::from_secs(120);

fn expired(at: Instant) -> bool {
    at.elapsed() >= PENDING_TTL
}

/// Held from the check to the write, so a double click can't record a key twice.
static TRUST: Mutex<()> = Mutex::new(());

fn pending_key(host: &str, port: u16) -> String {
    format!("{}:{port}", host.trim().to_ascii_lowercase())
}

fn set_pending(host: &str, port: u16, key: PublicKey) {
    let mut guard = PENDING.lock().expect("pending lock poisoned");
    let map = guard.get_or_insert_with(HashMap::new);
    // A handful at most: one per server the user tried this session
    map.retain(|_, (_, at)| !expired(*at));
    if map.len() >= 16 {
        map.clear();
    }
    map.insert(pending_key(host, port), (key, Instant::now()));
}

fn take_pending(host: &str, port: u16) -> Option<PublicKey> {
    let mut guard = PENDING.lock().expect("pending lock poisoned");
    let (key, _) = guard.as_mut()?.remove(&pending_key(host, port))?;
    Some(key)
}

fn peek_pending(host: &str, port: u16) -> Option<PublicKey> {
    let guard = PENDING.lock().expect("pending lock poisoned");
    let (key, at) = guard.as_ref()?.get(&pending_key(host, port))?;
    (!expired(*at)).then(|| key.clone())
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

fn host_key_info(host: &str, port: u16, key: &PublicKey) -> HostKeyInfo {
    HostKeyInfo {
        host: host.trim().to_owned(),
        port,
        algorithm: key.algorithm().to_string(),
        fingerprint: fingerprint(key),
    }
}

/// What `known_hosts` says about a key a server presented.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum HostCheck {
    /// The same key is recorded.
    Trusted,
    /// Nothing is recorded for this host.
    Unknown,
    /// Only other keys are recorded (any type).
    Changed { file: String, line: usize },
    /// The key is marked `@revoked`.
    Revoked { file: String, line: usize },
}

struct Recorded {
    file: String,
    line: usize,
    revoked: bool,
    /// None: the line names this host but can't be read, so it may hold a key we can't compare.
    key: Option<PublicKey>,
}

/// The `known_hosts` entries that name one host.
pub(crate) struct KnownKeys(Vec<Recorded>);

/// How OpenSSH names a host in `known_hosts`: bare on port 22, `[host]:port` otherwise.
fn host_name(host: &str, port: u16) -> String {
    let host = host.trim().to_ascii_lowercase();
    if port == 22 {
        host
    } else {
        format!("[{host}]:{port}")
    }
}

/// `*` and `?` wildcards, as in `known_hosts` patterns.
fn glob(pattern: &[char], name: &[char]) -> bool {
    match pattern.split_first() {
        None => name.is_empty(),
        Some(('*', rest)) => (0..=name.len()).any(|skip| glob(rest, &name[skip..])),
        Some((&c, rest)) => match name.split_first() {
            Some((&n, tail)) => (c == '?' || c == n) && glob(rest, tail),
            None => false,
        },
    }
}

fn pattern_matches(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
    let name: Vec<char> = name.chars().collect();
    glob(&pattern, &name)
}

fn names_host(patterns: &HostPatterns, name: &str) -> bool {
    match patterns {
        HostPatterns::Patterns(list) => {
            let mut matched = false;
            for pattern in list {
                match pattern.strip_prefix('!') {
                    // A negated match excludes the whole line
                    Some(negated) if pattern_matches(negated, name) => return false,
                    Some(_) => {}
                    None => matched |= pattern_matches(pattern, name),
                }
            }
            matched
        }
        HostPatterns::HashedName { salt, hash } => {
            let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, salt);
            ring::hmac::verify(&key, name.as_bytes(), hash).is_ok()
        }
    }
}

/// Whether an unparseable line's host field names `name`: such a line may record another key for
/// the host, so it counts as a change rather than being skipped.
fn names_host_unparsed(line: &str, name: &str) -> bool {
    let mut fields = line.split_whitespace();
    let mut first = fields.next();
    if first.is_some_and(|f| f.starts_with('@')) {
        if first == Some("@cert-authority") {
            return false;
        }
        first = fields.next();
    }
    first
        .filter(|f| !f.starts_with('#'))
        .and_then(|f| f.parse::<HostPatterns>().ok())
        .is_some_and(|patterns| names_host(&patterns, name))
}

impl KnownKeys {
    /// The entries of one file's `text` that name `host`. A line naming it that doesn't parse
    /// counts as a changed key; other lines that don't parse are skipped, as OpenSSH does.
    pub(crate) fn parse(file: &str, text: &str, host: &str, port: u16, into: &mut Self) {
        let name = host_name(host, port);
        for (index, line) in text.lines().enumerate() {
            let Some(Ok(entry)) = KnownHosts::new(line).next() else {
                if names_host_unparsed(line, &name) {
                    into.0.push(Recorded {
                        file: file.to_owned(),
                        line: index + 1,
                        revoked: false,
                        key: None,
                    });
                }
                continue;
            };
            let revoked = match entry.marker() {
                // A certificate authority's key says nothing about this server's own key
                Some(Marker::CertAuthority) => continue,
                Some(Marker::Revoked) => true,
                None => false,
            };
            if names_host(entry.host_patterns(), &name) {
                into.0.push(Recorded {
                    file: file.to_owned(),
                    line: index + 1,
                    revoked,
                    key: Some(entry.public_key().clone()),
                });
            }
        }
    }

    pub(crate) fn empty() -> Self {
        Self(Vec::new())
    }

    /// The user's `~/.ssh/known_hosts` and QluePrint's own. A missing file is an empty one; a file
    /// that exists but can't be read stops the connection (we can't tell what it forbids).
    fn files() -> Vec<PathBuf> {
        let files = host_files();
        [files.user, files.own].into_iter().flatten().collect()
    }

    /// `load_from` on Tokio's blocking pool: the files are read with `std::fs`.
    async fn load(host: &str, port: u16) -> Result<Self, CommandError> {
        // The paths are chosen here, on the caller's thread
        let (files, host) = (Self::files(), host.to_owned());
        tokio::task::spawn_blocking(move || Self::load_from(files, &host, port))
            .await
            .map_err(|_| failed("Couldn’t read the known_hosts files."))?
    }

    fn load_from(
        files: impl IntoIterator<Item = PathBuf>,
        host: &str,
        port: u16,
    ) -> Result<Self, CommandError> {
        let mut keys = Self::empty();
        for path in files {
            match std::fs::read_to_string(&path) {
                Ok(text) => Self::parse(&path.display().to_string(), &text, host, port, &mut keys),
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(_) => {
                    return Err(failed(format!(
                        "Couldn’t read {}, so {}’s identity can’t be checked. Fix the file’s permissions or move it away.",
                        path.display(),
                        host.trim()
                    )));
                }
            }
        }
        Ok(keys)
    }

    /// The key types recorded, to offer those first.
    fn algorithms(&self) -> Vec<Algorithm> {
        self.0
            .iter()
            .filter(|r| !r.revoked)
            .filter_map(|r| r.key.as_ref().map(PublicKey::algorithm))
            .collect()
    }

    pub(crate) fn check(&self, key: &PublicKey) -> HostCheck {
        let mut trusted = false;
        let mut changed = None;
        for r in &self.0 {
            if r.key
                .as_ref()
                .is_some_and(|k| k.key_data() == key.key_data())
            {
                if r.revoked {
                    return HostCheck::Revoked {
                        file: r.file.clone(),
                        line: r.line,
                    };
                }
                trusted = true;
            } else if !r.revoked && changed.is_none() {
                changed = Some((r.file.clone(), r.line));
            }
        }
        match (trusted, changed) {
            (true, _) => HostCheck::Trusted,
            (false, Some((file, line))) => HostCheck::Changed { file, line },
            (false, None) => HostCheck::Unknown,
        }
    }
}

/// The two `known_hosts` files: the user's own (read only) and QluePrint's (read and written).
struct HostFiles {
    user: Option<PathBuf>,
    own: Option<PathBuf>,
}

fn host_files() -> HostFiles {
    #[cfg(test)]
    if let Some(files) = TEST_FILES.with(|f| f.borrow_mut().take_clone()) {
        return files;
    }
    HostFiles {
        user: std::env::home_dir().map(|h| h.join(".ssh").join("known_hosts")),
        own: DATA_DIR.get().map(|dir| dir.join("known_hosts")),
    }
}

#[cfg(test)]
thread_local! {
    /// Per test thread, so tests don't share a folder or read the real ~/.ssh/known_hosts.
    static TEST_FILES: std::cell::RefCell<TestFiles> = const { std::cell::RefCell::new(TestFiles(None)) };
}

#[cfg(test)]
struct TestFiles(Option<(Option<PathBuf>, Option<PathBuf>)>);

#[cfg(test)]
impl TestFiles {
    fn take_clone(&self) -> Option<HostFiles> {
        self.0.clone().map(|(user, own)| HostFiles { user, own })
    }
}

fn own_file() -> Option<PathBuf> {
    host_files().own
}

/// The key types to offer: ours minus SHA-1 RSA, the ones recorded for this host first.
fn preferred_keys(recorded: &[Algorithm]) -> Vec<Algorithm> {
    let ours: Vec<Algorithm> = Preferred::DEFAULT
        .key
        .iter()
        .filter(|a| !matches!(a, Algorithm::Rsa { hash: None }))
        .cloned()
        .collect();
    let is_recorded = |a: &Algorithm| {
        recorded
            .iter()
            .any(|r| r == a || (r.clone().is_rsa() && a.clone().is_rsa()))
    };
    let (first, rest): (Vec<_>, Vec<_>) = ours.into_iter().partition(is_recorded);
    first.into_iter().chain(rest).collect()
}

fn changed_message(host: &str, file: &str, line: usize) -> String {
    format!(
        "{host}’s identity key has changed. Someone may be intercepting the connection, or the server was rebuilt. Ask its admin. To accept the new key, remove line {line} of {file}."
    )
}

/// russh's handler: decides about the server's key before anything is sent for the login.
struct Client {
    host: String,
    port: u16,
    known: KnownKeys,
    /// What `check_server_key` decided, for `connect` to report once russh fails with its own
    /// "unknown key".
    refusal: Arc<Mutex<Option<CommandError>>>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &russh::keys::PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let russh::keys::PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            *self.refusal.lock().expect("refusal lock poisoned") = Some(failed(
                "The SSH server presented a certificate, which QluePrint doesn’t support yet.",
            ));
            return Ok(false);
        };
        let refusal = match self.known.check(key) {
            HostCheck::Trusted => return Ok(true),
            HostCheck::Unknown => {
                set_pending(&self.host, self.port, key.clone());
                CommandError::new(
                    ErrorCode::SshHostKeyUnknown,
                    format!(
                        "QluePrint hasn’t seen {} before. Check its fingerprint before trusting it.",
                        self.host
                    ),
                )
                .with_host_key(host_key_info(&self.host, self.port, key))
            }
            HostCheck::Changed { file, line } => CommandError::new(
                ErrorCode::SshHostKeyChanged,
                changed_message(&self.host, &file, line),
            ),
            HostCheck::Revoked { file, line } => CommandError::new(
                ErrorCode::SshHostKeyChanged,
                format!(
                    "{}’s key is marked as revoked (line {line} of {file}), so QluePrint won’t connect to it.",
                    self.host
                ),
            ),
        };
        *self.refusal.lock().expect("refusal lock poisoned") = Some(refusal);
        Ok(false)
    }
}

/// Saves the key the backend just saw for `host`, if the user's fingerprint is that key's and
/// nothing is recorded for the host yet. Only QluePrint's own file is written.
#[tauri::command]
#[specta::specta]
pub async fn trust_ssh_host(
    host: String,
    port: u16,
    fingerprint: String,
    audit: State<'_, Audit>,
) -> Result<(), CommandError> {
    // Reads and writes known_hosts, so off the async threads
    tokio::task::spawn_blocking({
        let (host, fingerprint) = (host.clone(), fingerprint.clone());
        move || trust(&host, port, &fingerprint)
    })
    .await
    .map_err(|_| failed("Couldn’t save the server’s key."))??;
    audit
        .record(
            EventKind::SshHostTrusted,
            None,
            Details {
                target: Some(format!("{}:{port} ({fingerprint})", host.trim())),
                ..Default::default()
            },
        )
        .await;
    Ok(())
}

/// `trust_ssh_host` without Tauri's State, for tests.
fn trust(host: &str, port: u16, fingerprint: &str) -> Result<(), CommandError> {
    valid_host(host)?;
    let _once = TRUST
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let key = peek_pending(host, port)
        .filter(|key| self::fingerprint(key) == fingerprint)
        .ok_or_else(|| {
            failed("That key isn’t the one the server just showed. Try connecting again.")
        })?;
    // Nothing may have been recorded since (another window, the user's own SSH)
    let known = KnownKeys::load_from(KnownKeys::files(), host, port)?;
    if known.check(&key) != HostCheck::Unknown {
        take_pending(host, port);
        return Err(failed(
            "A key for this server is already recorded, so QluePrint won’t add another.",
        ));
    }
    let file = own_file().ok_or_else(|| failed("Couldn’t find QluePrint’s data folder."))?;
    let line = known_hosts_line(&host_name(host, port), &key)?;
    append_line(&file, &line).map_err(|e| {
        failed(format!(
            "Couldn’t save the server’s key to {}: {e}",
            file.display()
        ))
    })?;
    take_pending(host, port);
    Ok(())
}

/// A host name safe to write into `known_hosts`: no whitespace or control characters, and none of
/// the ones that mean a pattern, a list, a hash or a comment there.
fn valid_host(host: &str) -> Result<(), CommandError> {
    let host = host.trim();
    if host.is_empty() {
        return Err(crate::db::invalid("SSH host is required."));
    }
    if host
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || ",*?![]|#".contains(c))
    {
        return Err(crate::db::invalid(
            "The SSH host can’t contain spaces or the characters , * ? ! [ ] | #.",
        ));
    }
    Ok(())
}

fn known_hosts_line(name: &str, key: &PublicKey) -> Result<String, CommandError> {
    let mut key = key.clone();
    key.set_comment("");
    let openssh = key
        .to_openssh()
        .map_err(|e| failed(format!("Couldn’t write the server’s key: {e}")))?;
    Ok(format!("{name} {}\n", openssh.trim()))
}

fn append_line(file: &Path, line: &str) -> io::Result<()> {
    use std::io::Write;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(file)?;
    file.write_all(line.as_bytes())
}

// ---------------------------------------------------------------------------------------------
// The tunnel

/// An SSH session, and the loopback streams carrying database connections through it.
pub(crate) struct Tunnel {
    config: SshTunnel,
    /// SSH password or key passphrase. Kept for reconnects; never logged.
    secret: String,
    session: tokio::sync::Mutex<Option<Handle<Client>>>,
    /// The copy task of each open stream; closed with the tunnel.
    tasks: Mutex<JoinSet<()>>,
}

impl Tunnel {
    /// Signs in to the SSH server. A failed `open` leaves nothing running.
    pub(crate) async fn open(config: &SshTunnel, secret: &str) -> Result<Arc<Self>, CommandError> {
        valid_host(&config.host)?;
        if config.user.trim().is_empty() {
            return Err(crate::db::invalid("SSH user is required."));
        }
        if config.auth == SshAuth::KeyFile && config.key_file.trim().is_empty() {
            return Err(crate::db::invalid("Choose the SSH key file."));
        }
        let tunnel = Arc::new(Self {
            config: config.clone(),
            secret: secret.to_owned(),
            session: tokio::sync::Mutex::new(None),
            tasks: Mutex::new(JoinSet::new()),
        });
        let session = tunnel.connect().await?;
        *tunnel.session.lock().await = Some(session);
        Ok(tunnel)
    }

    /// A new session: connect, check the host key, sign in. Bounded by `CONNECT_TIMEOUT`.
    async fn connect(&self) -> Result<Handle<Client>, CommandError> {
        match tokio::time::timeout(CONNECT_TIMEOUT, self.connect_inner()).await {
            Ok(result) => result,
            Err(_) => Err(self.unreachable()),
        }
    }

    fn unreachable(&self) -> CommandError {
        failed(format!(
            "Couldn’t reach the SSH server {}. Check the address, VPN or firewall.",
            self.config.address()
        ))
    }

    async fn connect_inner(&self) -> Result<Handle<Client>, CommandError> {
        let host = self.config.host.trim();
        let port = self.config.port;
        let known = KnownKeys::load(host, port).await?;
        let mut config = client::Config::default();
        config.keepalive_interval = Some(Duration::from_secs(4));
        config.keepalive_max = 2;
        config.inactivity_timeout = None;
        config.preferred.key = preferred_keys(&known.algorithms()).into();
        let refusal = Arc::new(Mutex::new(None));
        let handler = Client {
            host: host.to_owned(),
            port,
            known,
            refusal: refusal.clone(),
        };
        let tcp = TcpStream::connect((host, port))
            .await
            .map_err(|_| self.unreachable())?;
        let _ = tcp.set_nodelay(true);
        let mut handle = client::connect_stream(Arc::new(config), tcp, handler)
            .await
            .map_err(|_| {
                refusal
                    .lock()
                    .expect("refusal lock poisoned")
                    .take()
                    .unwrap_or_else(|| self.unreachable())
            })?;
        if !self.authenticate(&mut handle).await? {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
            return Err(failed(format!(
                "The SSH server refused {}. Check the user and {}.",
                self.config.user,
                self.config.method()
            )));
        }
        Ok(handle)
    }

    async fn authenticate(&self, handle: &mut Handle<Client>) -> Result<bool, CommandError> {
        let user = self.config.user.as_str();
        // A connection lost during sign-in is the server's doing, not the credentials'
        let lost = |_| self.unreachable();
        match self.config.auth {
            SshAuth::Password => self.password_login(handle, user).await.map_err(lost),
            SshAuth::KeyFile => {
                let key = self.load_key().await?;
                let hash = rsa_hash(handle).await;
                if key.algorithm().is_rsa() && hash.is_none() {
                    return Err(no_sha2());
                }
                let key = PrivateKeyWithHashAlg::new(Arc::new(key), hash);
                let result = handle.authenticate_publickey(user, key).await;
                result.map(|r| r.success()).map_err(lost)
            }
            SshAuth::Agent => self.agent_login(handle, user).await,
        }
    }

    /// The password, and if that is refused, a keyboard-interactive login that asks for exactly
    /// one hidden answer (some servers put the password there).
    async fn password_login(
        &self,
        handle: &mut Handle<Client>,
        user: &str,
    ) -> Result<bool, russh::Error> {
        let result = handle.authenticate_password(user, &self.secret).await?;
        let russh::client::AuthResult::Failure {
            remaining_methods, ..
        } = result
        else {
            return Ok(true);
        };
        if !remaining_methods.contains(&MethodKind::KeyboardInteractive) {
            return Ok(false);
        }
        let mut reply = handle
            .authenticate_keyboard_interactive_start(user, None)
            .await?;
        // Servers may send an empty info request before the prompt; never loop forever
        for _ in 0..4 {
            match reply {
                KeyboardInteractiveAuthResponse::Success => return Ok(true),
                KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
                KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                    let answers = match prompts.as_slice() {
                        [] => Vec::new(),
                        [prompt] if !prompt.echo => vec![self.secret.clone()],
                        _ => return Ok(false),
                    };
                    reply = handle
                        .authenticate_keyboard_interactive_respond(answers)
                        .await?;
                }
            }
        }
        Ok(false)
    }

    async fn load_key(&self) -> Result<russh::keys::PrivateKey, CommandError> {
        let path = expand_home(self.config.key_file.trim());
        let passphrase = (!self.secret.is_empty()).then(|| self.secret.clone());
        tokio::task::spawn_blocking(move || {
            russh::keys::load_secret_key(path, passphrase.as_deref())
        })
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| failed("Couldn’t open the key file. Check the path and passphrase."))
    }

    /// The agent's first five keys, each tried until the server accepts one.
    async fn agent_login(
        &self,
        handle: &mut Handle<Client>,
        user: &str,
    ) -> Result<bool, CommandError> {
        let no_agent = || {
            failed(
                "Couldn’t reach the SSH agent. Check that it is running and has your key loaded.",
            )
        };
        let mut agent = connect_agent().await.map_err(|_| no_agent())?;
        let identities = agent.request_identities().await.map_err(|_| no_agent())?;
        let hash = rsa_hash(handle).await;
        let keys = identities
            .into_iter()
            .filter_map(|identity| match identity {
                russh::keys::agent::AgentIdentity::PublicKey { key, .. } => Some(key),
                // SSH certificates aren't in the first version
                russh::keys::agent::AgentIdentity::Certificate { .. } => None,
            })
            // An RSA key would be signed with SHA-1 if the server offers no rsa-sha2
            .filter(|key| hash.is_some() || !key.algorithm().is_rsa())
            .take(5);
        for key in keys {
            match handle
                .authenticate_publickey_with(user, key, hash, &mut agent)
                .await
            {
                Ok(result) if result.success() => return Ok(true),
                Ok(_) => {}
                Err(_) => return Err(self.unreachable()),
            }
        }
        Ok(false)
    }

    /// A channel to `host:port` as the SSH server sees it. A dead session is replaced first,
    /// which checks the host key again.
    async fn open_channel(&self, host: &str, port: u16) -> Result<Channel<Msg>, CommandError> {
        let mut session = self.session.lock().await;
        if session.as_ref().is_none_or(|h| h.is_closed()) {
            *session = Some(self.connect().await?);
        }
        let handle = session.as_ref().expect("connected above");
        match handle
            .channel_open_direct_tcpip(host, u32::from(port), "127.0.0.1", 0)
            .await
        {
            Ok(channel) => Ok(channel),
            Err(russh::Error::ChannelOpenFailure(
                ChannelOpenFailure::AdministrativelyProhibited,
            )) => Err(failed(
                "The SSH server doesn’t allow tunnels. Ask its admin to turn on TCP forwarding.",
            )),
            Err(russh::Error::ChannelOpenFailure(_)) => Err(failed(format!(
                "Connected to {}, but it couldn’t reach {host}:{port}.",
                self.config.address()
            ))),
            Err(_) => {
                // The next dial starts a new session
                *session = None;
                Err(self.unreachable())
            }
        }
    }

    /// A plain TCP stream to `host:port` through the SSH server, for sqlx and tiberius. Errors
    /// are `io::Error::other(CommandError)`; see `CommandError::from_io`.
    pub(crate) async fn dial(&self, host: &str, port: u16) -> io::Result<TcpStream> {
        self.dial_inner(host, port).await.map_err(io::Error::other)
    }

    async fn dial_inner(&self, host: &str, port: u16) -> Result<TcpStream, CommandError> {
        let channel = tokio::time::timeout(CONNECT_TIMEOUT, self.open_channel(host, port))
            .await
            .map_err(|_| self.unreachable())??;
        let local =
            |e: io::Error| failed(format!("Couldn’t open the tunnel on this computer: {e}"));
        // Bind a loopback port, connect to it ourselves and take only that connection: no other
        // process can use the tunnel, and the listener goes away at once.
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .map_err(local)?;
        let addr = listener.local_addr().map_err(local)?;
        let ours = TcpStream::connect(addr).await.map_err(local)?;
        let ours_addr = ours.local_addr().map_err(local)?;
        let theirs = accept_peer(&listener, ours_addr, Duration::from_secs(5))
            .await
            .ok_or_else(|| failed("Couldn’t open the tunnel on this computer."))?;
        drop(listener);
        let _ = (ours.set_nodelay(true), theirs.set_nodelay(true));
        let mut stream = channel.into_stream();
        let mut theirs = theirs;
        let mut tasks = self.tasks.lock().expect("tasks lock poisoned");
        // Finished copies are collected so the set doesn't grow with every connection
        while tasks.try_join_next().is_some() {}
        tasks.spawn(async move {
            let _ = tokio::io::copy_bidirectional(&mut theirs, &mut stream).await;
        });
        Ok(ours)
    }

    /// Ends the SSH session and every stream through it. Close the pools first.
    pub(crate) async fn close(&self) {
        self.tasks.lock().expect("tasks lock poisoned").abort_all();
        if let Some(handle) = self.session.lock().await.take() {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "en")
                .await;
        }
    }

    /// `dial` as the closure the patched sqlx crates' `Dialer::new` takes.
    fn dial_with(self: &Arc<Self>) -> impl Fn(String, u16) -> DialFuture + Send + Sync + 'static {
        let tunnel = self.clone();
        move |host, port| {
            let tunnel = tunnel.clone();
            Box::pin(async move { tunnel.dial(&host, port).await })
        }
    }

    pub(crate) fn pg_dialer(self: &Arc<Self>) -> sqlx_postgres::Dialer {
        sqlx_postgres::Dialer::new(self.dial_with())
    }

    pub(crate) fn mysql_dialer(self: &Arc<Self>) -> sqlx_mysql::Dialer {
        sqlx_mysql::Dialer::new(self.dial_with())
    }
}

type DialFuture =
    std::pin::Pin<Box<dyn std::future::Future<Output = io::Result<TcpStream>> + Send>>;

/// The accepted connection whose peer address is `expected`; any other peer is dropped.
async fn accept_peer(
    listener: &TcpListener,
    expected: std::net::SocketAddr,
    wait: Duration,
) -> Option<TcpStream> {
    for _ in 0..8 {
        let accepted = tokio::time::timeout(wait, listener.accept()).await;
        let Ok(Ok((stream, peer))) = accepted else {
            return None;
        };
        if peer == expected {
            return Some(stream);
        }
    }
    None
}

fn no_sha2() -> CommandError {
    failed(
        "The SSH server only accepts SHA-1 signatures from RSA keys, which QluePrint won’t send. Use an Ed25519 or ECDSA key.",
    )
}

/// The RSA signature hash both sides support; None when only SHA-1 is on offer.
async fn rsa_hash(handle: &Handle<Client>) -> Option<HashAlg> {
    handle
        .best_supported_rsa_hash()
        .await
        .ok()
        .flatten()
        .flatten()
}

fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix("~/") {
        Some(rest) => std::env::home_dir().map_or_else(|| PathBuf::from(path), |h| h.join(rest)),
        None => PathBuf::from(path),
    }
}

type Agent = russh::keys::agent::client::AgentClient<
    Box<dyn russh::keys::agent::client::AgentStream + Send + Unpin>,
>;

#[cfg(unix)]
async fn connect_agent() -> Result<Agent, russh::keys::Error> {
    Ok(russh::keys::agent::client::AgentClient::connect_env()
        .await?
        .dynamic())
}

#[cfg(windows)]
async fn connect_agent() -> Result<Agent, russh::keys::Error> {
    let path =
        std::env::var("SSH_AUTH_SOCK").unwrap_or_else(|_| r"\\.\pipe\openssh-ssh-agent".to_owned());
    Ok(
        russh::keys::agent::client::AgentClient::connect_named_pipe(path)
            .await?
            .dynamic(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const ED25519: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEho43uzHvrnL0rg226HcYZydmLNlAw07ts+dNjWnVC2";
    const OTHER_ED25519: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBf1rK9XD2MTacmKEDBhNloHf5/8DHrjlZ7g1lhv3rXH";
    const RSA: &str = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDRNcZdm6G5a+zMCacrVAz3FQKAvcOsWFMyYkvwBHbBnYVsPUVi3exVwCYKdA7ocPcmAif3S1AznPzQ+K3KYVr0qZuy2wJp/MokEr0iC6sQAncl4srz1zzhImalg0lJ9qSnaQrSCjNxUhbapXOIEDUmOvxazMDHNEwfpXLlT/OZwVeNc7bDi5VCd/oBpMQSS5maSr+CSb21/CrtHebtKvLulLouiW8AQB0HpoR7BMkJ9zzMDhT3CBCK+K0up2jC0arTF4B/zn1bP6p+JNBfu+G//X2Y6UBYAQ6svgeUaQ4G9zRzpvFO5Nr2iq+q/3n5ZJou20wATl7u+iFhsaqThTlX";

    /// This test thread's known_hosts files live in `dir`; the user's own file is not read.
    fn isolate(dir: &Path) {
        TEST_FILES.with(|f| f.borrow_mut().0 = Some((None, Some(dir.join("known_hosts")))));
    }

    fn key(text: &str) -> PublicKey {
        PublicKey::from_openssh(text).expect("test key")
    }

    fn check(file: &str, host: &str, port: u16, presented: &str) -> HostCheck {
        let mut keys = KnownKeys::empty();
        KnownKeys::parse("test", file, host, port, &mut keys);
        keys.check(&key(presented))
    }

    #[test]
    fn nothing_recorded_is_unknown() {
        assert_eq!(check("", "db.example", 22, ED25519), HostCheck::Unknown);
        assert_eq!(
            check(
                &format!("other.example {ED25519}\n"),
                "db.example",
                22,
                ED25519
            ),
            HostCheck::Unknown
        );
    }

    #[test]
    fn the_same_key_is_trusted_by_name_port_wildcard_and_hash() {
        assert_eq!(
            check(
                &format!("db.example {ED25519}\n"),
                "DB.example",
                22,
                ED25519
            ),
            HostCheck::Trusted
        );
        assert_eq!(
            check(
                &format!("[db.example]:2222 {ED25519}\n"),
                "db.example",
                2222,
                ED25519
            ),
            HostCheck::Trusted
        );
        // A bare name is port 22 only
        assert_eq!(
            check(
                &format!("db.example {ED25519}\n"),
                "db.example",
                2222,
                ED25519
            ),
            HostCheck::Unknown
        );
        assert_eq!(
            check(
                &format!("*.example,!bad.example {ED25519}\n"),
                "db.example",
                22,
                ED25519
            ),
            HostCheck::Trusted
        );
        assert_eq!(
            check(
                &format!("*.example,!bad.example {ED25519}\n"),
                "bad.example",
                22,
                ED25519
            ),
            HostCheck::Unknown
        );
        assert_eq!(
            check(
                &format!("d?.example {ED25519}\n"),
                "db.example",
                22,
                ED25519
            ),
            HostCheck::Trusted
        );
        // ssh-keygen -H of "db.example" with this salt
        let salt = base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            b"0123456789abcdefghij",
        );
        let hash = ring::hmac::sign(
            &ring::hmac::Key::new(
                ring::hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
                b"0123456789abcdefghij",
            ),
            b"db.example",
        );
        let hashed =
            base64::Engine::encode(&base64::engine::general_purpose::STANDARD, hash.as_ref());
        assert_eq!(
            check(
                &format!("|1|{salt}|{hashed} {ED25519}\n"),
                "db.example",
                22,
                ED25519
            ),
            HostCheck::Trusted
        );
    }

    #[test]
    fn a_different_key_or_key_type_is_changed_not_unknown() {
        let file = format!("# comment\n\ndb.example {ED25519}\n");
        assert_eq!(
            check(&file, "db.example", 22, OTHER_ED25519),
            HostCheck::Changed {
                file: "test".into(),
                line: 3
            }
        );
        // A different type for the same host is a change too, which russh's checker misses
        assert!(matches!(
            check(&file, "db.example", 22, RSA),
            HostCheck::Changed { line: 3, .. }
        ));
        // Another key recorded for the host doesn't hide the match
        let both = format!("db.example {OTHER_ED25519}\ndb.example {ED25519}\n");
        assert_eq!(check(&both, "db.example", 22, ED25519), HostCheck::Trusted);
    }

    #[test]
    fn a_revoked_key_stops_even_when_also_recorded() {
        let file = format!("db.example {ED25519}\n@revoked db.example {ED25519}\n");
        assert_eq!(
            check(&file, "db.example", 22, ED25519),
            HostCheck::Revoked {
                file: "test".into(),
                line: 2
            }
        );
        // Lines we can't use are skipped, and a CA marker is not a host key
        let junk = format!("garbage line\n@cert-authority *.example {ED25519}\n");
        assert_eq!(check(&junk, "db.example", 22, ED25519), HostCheck::Unknown);
    }

    #[test]
    fn an_unreadable_file_stops_and_a_missing_one_does_not() {
        let dir = std::env::temp_dir().join(format!("qc-ssh-{}", crate::saved::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (missing, bad, good) = (dir.join("none"), dir.join("bad"), dir.join("good"));
        // Not valid UTF-8, so it can't be read as text
        std::fs::write(&bad, [0xff, 0xfe, 0xfd]).unwrap();
        std::fs::write(&good, format!("db.example {ED25519}\n")).unwrap();

        let keys = KnownKeys::load_from([missing.clone(), good.clone()], "db.example", 22).unwrap();
        assert_eq!(keys.check(&key(ED25519)), HostCheck::Trusted);
        let error = KnownKeys::load_from([good, bad.clone()], "db.example", 22)
            .err()
            .expect("unreadable file stops");
        assert_eq!(error.code(), ErrorCode::SshFailed);
        assert!(error.message().contains(&bad.display().to_string()));
        // A directory where the file should be is unreadable too
        assert!(KnownKeys::load_from([dir.clone()], "db.example", 22).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn offers_recorded_key_types_first_and_never_sha1_rsa() {
        let all = preferred_keys(&[]);
        assert!(!all.contains(&Algorithm::Rsa { hash: None }));
        assert_eq!(all.first(), Some(&Algorithm::Ed25519));
        let recorded = preferred_keys(&[key(RSA).algorithm()]);
        assert!(matches!(recorded.first(), Some(Algorithm::Rsa { .. })));
        assert!(recorded.contains(&Algorithm::Ed25519));
    }

    #[test]
    fn a_line_naming_the_host_that_cant_be_read_counts_as_changed() {
        let file = "# note\nother.example ssh-unknown AAAA\ndb.example ssh-unknown AAAAB3\n@revoked db.example garbage\n@cert-authority db.example garbage\n";
        assert!(matches!(
            check(file, "db.example", 22, ED25519),
            HostCheck::Changed { line: 3, .. }
        ));
        // Another host's bad line, and comments, don't matter
        assert_eq!(
            check(
                "other.example ssh-unknown AAAA\n# db.example x y\n",
                "db.example",
                22,
                ED25519
            ),
            HostCheck::Unknown
        );
        // A good line for the same key still wins over a bad one
        let both = format!("db.example ssh-unknown AAAA\ndb.example {ED25519}\n");
        assert_eq!(check(&both, "db.example", 22, ED25519), HostCheck::Trusted);
    }

    #[test]
    fn hosts_that_could_forge_known_hosts_entries_are_refused() {
        assert!(valid_host(" db.example ").is_ok());
        assert!(valid_host("10.0.0.5").is_ok());
        for bad in [
            "",
            "  ",
            "a b",
            "a\nb",
            "a\tb",
            "a\u{7}b",
            "a,b",
            "*.example",
            "a?",
            "!a",
            "[::1]",
            "a|b",
            "a#b",
        ] {
            assert!(valid_host(bad).is_err(), "{bad:?}");
        }
        let error = trust("evil host\n*", 22, "SHA256:x").unwrap_err();
        assert_eq!(error.code(), crate::db::ErrorCode::InvalidInput);
    }

    #[test]
    fn a_pending_key_expires_and_is_trusted_once() {
        assert!(!expired(Instant::now()));
        assert!(expired(
            Instant::now() - PENDING_TTL - Duration::from_secs(1)
        ));

        let dir = std::env::temp_dir().join(format!("qc-ssh-{}", crate::saved::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        isolate(&dir);
        let own = own_file().expect("isolated");
        let seen = key(ED25519);
        set_pending("once.example", 22, seen.clone());
        let print = fingerprint(&seen);
        trust("once.example", 22, &print).unwrap();
        // A second click finds nothing pending, and nothing is written twice
        assert!(trust("once.example", 22, &print).is_err());
        let text = std::fs::read_to_string(&own).unwrap();
        assert_eq!(text.lines().count(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn writes_a_known_hosts_line_for_the_host() {
        let line = known_hosts_line("[db.example]:2222", &key(ED25519)).unwrap();
        assert_eq!(line, format!("[db.example]:2222 {ED25519}\n"));
    }

    #[tokio::test]
    async fn accepts_only_our_own_connection() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        // A foreign process connects first
        let foreign = TcpStream::connect(addr).await.unwrap();
        let ours = TcpStream::connect(addr).await.unwrap();
        let accepted = accept_peer(
            &listener,
            ours.local_addr().unwrap(),
            Duration::from_secs(5),
        )
        .await
        .expect("our connection");
        assert_eq!(accepted.peer_addr().unwrap(), ours.local_addr().unwrap());
        assert_ne!(foreign.local_addr().unwrap(), ours.local_addr().unwrap());
        // Nothing of ours is waiting: a foreign-only listener yields none
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _foreign = TcpStream::connect(addr).await.unwrap();
        let nobody = "127.0.0.1:1".parse().unwrap();
        assert!(
            accept_peer(&listener, nobody, Duration::from_millis(200))
                .await
                .is_none()
        );
    }

    /// Needs sshd and Postgres in containers on one private network (docs/plans/ssh-tunnels.md,
    /// tests): QLUEPRINT_SSH_PORT is sshd's published port on 127.0.0.1 (user `ada`, password
    /// `pw`), QLUEPRINT_SSH_DB_HOST the name Postgres has inside that network.
    #[tokio::test]
    #[ignore]
    async fn tunnels_postgres_through_sshd_with_first_use_trust() {
        use crate::db::{self, ConnectRequest, Server, ServerLogin};
        let port: u16 = std::env::var("QLUEPRINT_SSH_PORT")
            .unwrap()
            .parse()
            .unwrap();
        let db_host = std::env::var("QLUEPRINT_SSH_DB_HOST").unwrap();
        let dir = std::env::temp_dir().join(format!("qc-ssh-it-{}", crate::saved::new_id()));
        isolate(&dir);
        let request = |db_host: &str, password: &str| {
            ConnectRequest::Postgres(ServerLogin {
                server: Server {
                    host: db_host.into(),
                    port: 5432,
                    user: "postgres".into(),
                    database: "postgres".into(),
                    ssh: Some(SshTunnel {
                        host: "127.0.0.1".into(),
                        port,
                        user: "ada".into(),
                        auth: SshAuth::Password,
                        key_file: String::new(),
                    }),
                    ..Default::default()
                },
                password: "secret".into(),
                ssh_secret: password.into(),
            })
        };
        // First use: stopped before the login, with the key to show
        let error = db::open(request(&db_host, "pw")).await.err().unwrap();
        assert_eq!(error.code(), ErrorCode::SshHostKeyUnknown);
        let info = error.host_key.clone().expect("hostKey");
        assert!(info.fingerprint.starts_with("SHA256:"));
        // Only the key the backend saw can be trusted
        assert!(trust("127.0.0.1", port, "SHA256:nope").is_err());
        trust("127.0.0.1", port, &info.fingerprint).unwrap();
        assert!(
            std::fs::read_to_string(dir.join("known_hosts"))
                .unwrap()
                .contains(&format!("[127.0.0.1]:{port} ssh-"))
        );

        // Wrong SSH password, then a database the SSH server can't reach
        let error = db::open(request(&db_host, "wrong")).await.err().unwrap();
        assert_eq!(error.code(), ErrorCode::SshFailed);
        assert!(
            error.message().contains("refused ada"),
            "{}",
            error.message()
        );
        let error = db::open(request("no-such-db", "pw")).await.err().unwrap();
        assert!(
            error.message().contains("couldn’t reach no-such-db"),
            "{}",
            error.message()
        );

        // It works, with several connections and other databases through one session
        let open = db::open(request(&db_host, "pw")).await.expect("opens");
        let crate::db::Pool::Postgres(pool) = &open.pool else {
            panic!("postgres")
        };
        let n: i32 = sqlx::query_scalar("SELECT 41 + 1")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(n, 42);
        open.close().await;

        // A swapped host key is stopped, naming the file and line
        let file = dir.join("known_hosts");
        std::fs::write(&file, format!("[127.0.0.1]:{port} {OTHER_ED25519}\n")).unwrap();
        let error = db::open(request(&db_host, "pw")).await.err().unwrap();
        assert_eq!(error.code(), ErrorCode::SshHostKeyChanged);
        assert!(error.message().contains("line 1 of"), "{}", error.message());
        let _ = std::fs::remove_dir_all(dir);
    }
}
