# SSH tunnels: design

**Status:** approved by the owner on 2026-12-27, with yes to all three decisions at the end.

Mode: gated. Sources were read, but nothing was compiled. `russh:` = 0.67.1 source, `sqlx-*:` = 0.9.0.

**Corrections to the brief**
- Nothing reconnects at launch (`stores/connections.ts`, comment above `restore()`).
- Saved connections have no Duplicate action.

## 1. Library: russh, pinned `=0.67.1`
- **Fit:** Apache-2.0, released 2026-12-22, has a `ring` backend like our sqlx.
- **Features:** `default-features = false`, with `ring, cipher-aes-gcm, cipher-aes-ctr, kex-mlkem, key-rsa, key-ecdsa, key-encryption`. No compression. Remove SHA-1 RSA from `Preferred.key`.
- **Advisories:** OSV lists about 30, most from 2026. All are fixed by 0.65.1 ([latest](https://advisories.gitlab.com/cargo/russh/CVE-2026-128087/)).
- **Lockfile minimums:** `pageant` 0.2.5, `curve25519-dalek` 5.1.0, `rsa` 0.10.0 (earlier versions have advisories). Add `cargo audit` to CI.
- **Why not system `ssh`:** it may be missing, password login needs askpass workarounds, errors are free text, and it needs an open listener.

## 2. Data model
```rust
#[serde(rename_all = "camelCase")]
pub struct SshTunnel {
    pub host: String, pub port: u16, pub user: String, pub auth: SshAuth,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub key_file: String, // path only, never copied
}
#[serde(rename_all = "snake_case")]
pub enum SshAuth { Password, KeyFile, Agent }

// Server and MssqlServer
#[serde(default, skip_serializing_if = "Option::is_none")]
pub ssh: Option<SshTunnel>,
// ServerLogin and MssqlLogin
#[serde(default, rename = "sshSecret")]
pub ssh_secret: String, // SSH password or key passphrase
```
- **Storage:** credential-store entry `<id>#ssh`, through the existing `read_secret`/`store_secret`. `split`, `with_password` and `connect_request` carry both secrets.
- **Edit/Test:** a blank secret reuses the saved one only if SSH host, port, user, auth and key path are all unchanged. Otherwise return "Enter the SSH password again."
- **Delete `#ssh`:** when the tunnel is turned off, on switching to agent, and in `forget`.
- **Future Duplicate:** copies settings, never secrets.
- **Entra:** `server_key` (`entra.rs:156`) must include the SSH host, port and user. Otherwise two tunnelled `localhost` servers share a sign-in authority.

## 3. Sign-in
- **Password:** if refused, answer keyboard-interactive only when it is one hidden prompt.
- **Key file:** OpenSSH or PEM, optional passphrase.
- **Agent:** `\\.\pipe\openssh-ssh-agent` or `SSH_AUTH_SOCK`. Try at most 5 keys.
- **Not in v1:** `~/.ssh/config`, ProxyJump, Pageant, 2FA, SSH certificates.

## 4. Host keys
Don't use russh's checker. It treats an unreadable file as empty, and a different key type as unknown rather than changed (`russh: keys/known_hosts.rs:29-54, 75-79`).

Parse with `ssh_key::known_hosts`. Match exact, `[host]:port`, wildcard, negated and hashed names. Read `~/.ssh/known_hosts` and `<app data>/known_hosts`; write only the second.

| Result | Action |
|---|---|
| Same key recorded | Continue |
| Nothing recorded | Prompt |
| Only different keys, or `@revoked` | Stop |
| File exists but unreadable | Stop |

Offer the recorded key types first in `Preferred.key`.

**First-use flow**
1. `check_server_key` runs before login. It stores the key in backend state and returns false.
2. The command fails with `ssh_host_key_unknown` plus `hostKey {host, port, algorithm, fingerprint}`, a new optional field on `CommandError`.
3. A dialog shows the SHA256 fingerprint. Buttons: Cancel (default), "Trust and connect".
4. `trust_ssh_host(host, port, fingerprint)` saves only the key the backend just saw, and only if none is recorded.
5. The UI retries once.

One frontend wrapper covers `test_connection`, `connect_and_save`, `update_saved`, `connect_saved` and `list_databases`. Trust from Test persists. A changed key names the file and line, with no button to continue.

## 5. Tunnel (`src/ssh.rs`)
**sqlx 0.9 has no public custom stream.** The connect address and the TLS name are the same field (`sqlx-postgres: connection/stream.rs:47`, `tls.rs` `hostname: &options.host`; `sqlx-mysql: establish.rs:20`, `tls.rs`). Unix sockets avoid this, but fail on Windows.

**Patch:** vendor `sqlx-postgres` and `sqlx-mysql`, as with tiberius. Add an optional `dialer` returning `Box<dyn Socket>`, checked before socket and host. `host` stays the real name, so verify-full works unchanged.

**tiberius** already takes our stream, and checks the certificate against `config.host` (`vendor/tiberius/src/client/config.rs:813`). In `connect_routed`, replace `connect_named` with `dial` when tunnelled.

**`Tunnel::dial(host, port)`**
1. Open a `direct-tcpip` channel.
2. Bind `127.0.0.1:0` and connect to it ourselves.
3. Accept only the peer whose address equals our socket's, then drop the listener.
4. Run `copy_bidirectional`.

Both drivers get a plain `TcpStream`, and no other process can use the tunnel.

- **Sharing:** one SSH session per `Open`, used by the main, sibling and SQL Server pools.
- **Keepalive:** 4 s, max 2, so a dead link drops in about 12 s, inside the 15 s pool timeout. The next `dial` reconnects and rechecks the host key. The first query after sleep may still fail once.
- **Close:** pools first, then the tunnel; also on every failed `open`.
- **SQL Server redirects:** dial the new host through the same tunnel; the certificate is checked against the new name.
- **Named instances on port 1433:** refuse, because lookup uses UDP: "Enter the instance's port."

**UI:** an "SSH tunnel" group in Advanced. Host hint: "As the SSH server sees it." Pasting a connection string leaves the tunnel unchanged.

## 6. Errors
`dial` returns `io::Error::other(CommandError)`. `connect_failed` and `describe` downcast it. The pool retries only `ConnectionRefused` (`sqlx-core: pool/inner.rs:378`), so other errors surface at once.

| Stage | Wording |
|---|---|
| SSH unreachable | Couldn't reach the SSH server {host}:{port}. Check the address, VPN or firewall. |
| Key changed | {host}'s identity key has changed. Someone may be intercepting the connection, or the server was rebuilt. Ask its admin. To accept the new key, remove line {n} of {file}. |
| SSH login | The SSH server refused {user}. Check the user and {password/key/agent}. |
| Key file | Couldn't open the key file. Check the path and passphrase. |
| Forwarding off | The SSH server doesn't allow tunnels. Ask its admin to turn on TCP forwarding. |
| DB unreachable | Connected to {ssh}, but it couldn't reach {db}:{port}. |
| DB login | Existing message |

New codes: `ssh_failed`, `ssh_host_key_unknown`, `ssh_host_key_changed`.

**Audit:** `target` becomes `user@db:5432 via user@ssh:22`, so the format is unchanged. Add event `ssh_host_trusted` with host and fingerprint (Milo reviews). Never log secrets, key contents or russh debug output.

## 7. STRIDE
| Risk | Mitigation |
|---|---|
| S: fake SSH server | Section 4 |
| S: fake DB behind the tunnel | verify-full against the real name |
| T: UI trusts an unseen key | Backend matches the pending key |
| I: another process uses the tunnel | Peer check; listener closes at once |
| I: plaintext from SSH server to DB | Keep SSL settings; hint in dialog |
| I: saved secret sent to a new host | Reuse rule, section 2 |
| D: hostile server panics russh; release uses `panic = "abort"`, so the app dies | Pin, audit, update quickly; residual risk accepted |

**Tests**
- **Unit:** old JSON loads; no secrets in the file; secret reuse and deletion; every known_hosts case, including a different key type and an unreadable file; foreign peer rejected; Entra key separation.
- **Containers:** sshd plus Postgres, MySQL, MariaDB and SQL Server on a private network. Cover:
  - each sign-in method and each error row
  - verify-full passing and failing on name
  - a swapped host key
  - sshd killed, then recovery
  - "Show all databases"
  - no tasks or sockets left after close
- **Fake TDS server:** redirect.
- **Manual:** sleep/wake and agent on Windows, macOS and Linux.

## Decisions for the owner
1. **Where should QluePrint remember servers you trust?** I recommend its own list, while also respecting the one your SSH tools keep. It never edits your SSH files, but a server first trusted in QluePrint will be asked about again in a terminal.
2. **Is a small first version fine?** It covers password, key file and the standard SSH agent. Hopping through several servers, SSH config files, PuTTY's agent and one-time codes would wait. I recommend yes.
3. **May we keep our own lightly changed copies of two database libraries?** Without them, the strictest SSL setting can't check the real database through a tunnel on Windows. The cost is redoing a small change at each library update. I recommend yes.

**Next:** Vic reviews, you approve, torry builds, Lena verifies.
