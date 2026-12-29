<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/qlueprint-logo-dark.svg">
  <img src="docs/brand/qlueprint-logo-light.svg" width="320" alt="QluePrint">
</picture>

### Every Database. One Workspace.

QluePrint (_KLOO-print_) is a local-first desktop workspace for your databases.
Connect to PostgreSQL, MySQL, MariaDB, SQL Server and SQLite, write and run SQL, browse and edit data, and spin up local database servers in a click. No account, no cloud, no telemetry.

[Download](https://github.com/u-ninja/qlueprint/releases/latest) · [Features](#features) · [Install](#install) · [Build from source](#build-from-source) · [License](#license)

</div>

<!-- TODO(real screenshot): replace screenshot-query.png with the Quiet look: SQL editor, a result grid, the Stop button while a query runs. -->
![Writing and running SQL in QluePrint](docs/assets/screenshot-query.png)

<!-- TODO(real screenshot): replace screenshot-table-edits.png with the Quiet look and the Changes panel with View SQL open. -->
![Editing a table: a changed cell, a row staged for deletion, a new row, and the Changes panel](docs/assets/screenshot-table-edits.png)

<sub>Screenshots use a demo database with made-up data.</sub>

## Features

**Connections**

- PostgreSQL, MySQL, MariaDB, SQL Server and SQLite.
- Azure SQL and Microsoft Fabric warehouses with Microsoft Entra sign-in (MFA, Azure CLI, managed identity), including guest accounts in another tenant.
- Passwords and sign-ins live in your system’s credential store (Keychain, Credential Manager, Secret Service), never in plain files.
- **SSH tunnels**: reach a database through an SSH server, signing in with a password, a key file or your SSH agent. The first time you connect to a host, QluePrint shows its key to check and trust.
- **Workspaces**: keep each client’s connections and query tabs apart, and switch between them from the top bar.

**Explorer**

- Databases, schemas, tables, views, stored procedures and functions, grouped and filterable.
- Right-click to create, rename and drop databases and schemas (where the engine allows it). The exact SQL is shown before it runs, and dropping a database takes typing its name.
- Table sizes at a glance, and an inspector with columns, keys, indexes, foreign keys and DDL.
- Open a procedure or function’s definition in a new query tab.
- **Table graph**: right-click a table to see it in a tab with the tables it references and the tables that reference it. A schema’s menu has Show schema graph.

**SQL editor**

- Monaco editor with schema-aware autocomplete, diagnostics and formatting.
- Several query tabs, each with its own connection and database.
- Open and save `.sql` files from the File menu or the welcome screen.
- Explain and Explain Analyze with a readable plan.
- **Stop** a running query from the toolbar.
- **JSON editor** for JSON values and documents.

**Query history**

- Search and filter past queries by text, connection, date, status and duration.
- Inspect execution details, copy or rerun a query, or open it in a new tab.
- Clear history with confirmation and configure how long it is retained.

**Results and data**

- A fast, virtualized grid: sort, filter and find, with sorting done by the database when a result is cut off.
- Edit cells in table tabs and in single-table query results, and add, duplicate or delete rows. Changes are staged, undoable and saved in one transaction. Actions your login isn’t granted are hidden.
- Follow foreign keys to related rows; copy rows as CSV, JSON or INSERT statements.
- **Export a whole table** as CSV, JSON or INSERT statements, not just the rows on screen.
- **Import a CSV** into an existing table. It goes in as one transaction: all or nothing.
- **Date editor** with a time zone picker for timestamp-with-time-zone columns; the value is saved in the column’s zone.

**Table structure**

- Edit a table’s structure from the explorer, the graph, the table inspector or a table’s grid: add, rename and drop columns, add and drop indexes, link a column to another table, and create, rename, empty and drop tables.
- Changes wait in the Changes panel as the exact SQL, and nothing runs until you apply them. **View SQL** shows the statements before you save.

**Local servers**

- Create a PostgreSQL, MySQL or MariaDB server in Docker, or a SQLite file, with its connection set up for you. Start, stop and inspect logs from the app.

**Trust**

- A tamper-evident audit log of everything the app ran against your databases, kept on your machine.
- The **Quiet** look: calmer controls and forms, being applied across the app. Light and dark themes, full keyboard navigation and accessible contrast.
- Start QluePrint at login, hidden in the tray.
- Updates itself: when a new release is out, install it from the top bar. The update window shows what’s new in that version and the download progress, and a What’s new window opens after you update.

Not built yet: MongoDB and Redis support, a saved query library, backup and restore, a read-only mode for live databases, signed installers, an Intel Mac build and team collaboration. See the [product spec](docs/product-spec.md) for what’s planned.

## Install

Download the installer for your system from the [latest release](https://github.com/u-ninja/qlueprint/releases/latest).

| System                | File                                          |
| --------------------- | --------------------------------------------- |
| macOS (Apple Silicon) | `qlueprint_<version>_aarch64.dmg`             |
| Windows (64-bit)      | `qlueprint_<version>_x64-setup.exe` or `.msi` |
| Linux (64-bit)        | `.AppImage`, `.deb` or `.rpm`                 |

**First launch.** The builds aren’t notarized by Apple or signed for Windows yet, so the system asks once:

- **macOS 15 or later:** open the app and close the warning. Then go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. Or run `xattr -dr com.apple.quarantine /Applications/qlueprint.app`.
- **macOS 14 and earlier:** right-click the app, choose **Open**, then click **Open** again.
- **Windows:** on the SmartScreen prompt, click **More info**, then **Run anyway**.

## Build from source

You need [Node.js](https://nodejs.org) (current LTS or newer), [pnpm](https://pnpm.io), [Rust](https://www.rust-lang.org/tools/install) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your system.

```sh
cd apps/desktop
pnpm install
pnpm tauri dev      # run it
pnpm tauri build    # make installers in src-tauri/target/release/bundle
```

Local database servers need [Docker](https://www.docker.com) running.

<details>
<summary>Optional: the cloud API (sign-in, not used by the app yet)</summary>

The desktop app works without it. To run it, create `apps/api/.env`:

```sh
DATABASE_URL=postgres://...         # PostgreSQL connection string
NEON_AUTH_URL=https://...           # Neon Auth base URL
PORT=8080                           # optional, defaults to 8080
CORS_ORIGIN=http://localhost:1420   # optional, comma-separated origins
```

Then:

```sh
cd apps/api
pnpm install
pnpm db:migrate
pnpm dev
```

And point the desktop app at it in `apps/desktop/.env`:

```sh
VITE_NEON_AUTH_URL=https://...      # same Neon Auth base URL as the API
VITE_API_URL=http://localhost:8080
```

</details>

## Tech stack

| Layer         | Technology                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| Desktop UI    | [Tauri 2](https://tauri.app), React 19, TypeScript, Vite, Tailwind CSS, Monaco Editor                              |
| Local backend | Rust inside the app: database drivers (sqlx, tiberius), OS credential store, Docker. No local server, no open port |
| Cloud API     | Node.js, [Fastify](https://fastify.dev), [Drizzle ORM](https://orm.drizzle.team), PostgreSQL on Neon               |

```text
qlueprint/
├── apps/
│   ├── desktop/   # The app: React UI in src/, Rust backend in src-tauri/
│   └── api/       # Optional cloud API for sign-in and, later, collaboration
└── docs/          # Product spec and design
```

## Brand

Logo files, light and dark, one-colour and the app icon are in [docs/brand](docs/brand). The name is written **QluePrint**: capital Q, capital P, one word.

## Documentation

- [Product, UX and design system spec](docs/product-spec.md)
- [Design and prototypes](docs/design/README.md)

## License

QluePrint is **source-available** under the [PolyForm Shield License 1.0.0](LICENSE.md).

You may use, study, modify and share it for free, at home or at work. You may **not** use it, or code taken from it, to build or offer a product that competes with QluePrint. For any other arrangement, [open an issue](https://github.com/u-ninja/qlueprint/issues) to ask.

It is not an OSI open-source license. Third-party code keeps its own license: the vendored SQL Server driver in `apps/desktop/src-tauri/vendor/tiberius` is MIT or Apache-2.0, and dependencies keep theirs.

Copyright 2026 u-ninja.
