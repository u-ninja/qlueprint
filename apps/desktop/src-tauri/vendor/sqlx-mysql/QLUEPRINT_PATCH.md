# QluePrint's patch to sqlx-mysql 0.9.0

This is sqlx-mysql 0.9.0 from crates.io, used through `[patch.crates-io]` in `../../Cargo.toml`
(`sqlx-postgres` has the same change, see its `QLUEPRINT_PATCH.md`). Every changed line is marked
`// qlueprint:`. Left out of the copy: `Cargo.lock`, `.cargo_vcs_info.json`.

## What it adds

`MySqlConnectOptions::dialer(Dialer)`, so a connection can use a TCP stream the caller opened, an SSH
tunnel's (docs/plans/ssh-tunnels.md section 5). Stock sqlx 0.9 uses one field, `host`, both as the
address to dial and as the name the TLS certificate is checked against, and it has no public custom
stream. With a dialer:

- `MySqlConnection::establish` (`src/connection/establish.rs`) asks the dialer for the stream, checked before the
  socket path and the host, then runs the handshake and TLS upgrade on it.
- `host` stays the real server name, so `verify-full` checks the certificate against it.
- `src/dialer.rs` is new: `Dialer::new(|host, port| async { io::Result<tokio::net::TcpStream> })`.
- `Cargo.toml` gains a `tokio` dependency with the `net` feature (already in the tree).

## At each sqlx update

Copy the new release over this folder, then redo: `src/dialer.rs`, the `mod dialer`/`pub use` lines in
`src/lib.rs`, the `dialer` field and method in `src/options/mod.rs`, the branch in
`src/connection/establish.rs`, and the `tokio` dependency. `grep -rn "qlueprint:" .` lists them. Drop the
patch if sqlx gains a public custom stream.
