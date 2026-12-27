# Database, schema and table actions: design

Approved by the owner on 2026-12-26. Runs as sprint work.

**Why:** people can't create or drop a database without writing SQL, even on a local server. "Create local database" makes a server, not a database on one.

**Goal:** everyday server work from the explorer's right-click menus, on local and remote servers alike.

**Not in scope:** users and permissions, backup and restore, data import, the redesign. Each is its own project.

**Must not happen:** disconnecting other people's sessions, running SQL the user hasn't seen, or creating a database that then can't be found in the explorer.

## Approaches

1. **Build SQL in the UI, run it through `run_query` (chosen).** Table edits already work this way: the SQL shown is the SQL run, and it is audited. Runs outside a transaction, which `CREATE DATABASE` needs.
2. A Rust command per action. Safer typing, but duplicates the DDL builder and the preview would need a second call.
3. Open a query tab with the SQL filled in. Cheapest, but still leaves the user running SQL.

## Menus

| Row | PostgreSQL | SQL Server | MySQL / MariaDB | SQLite |
| --- | --- | --- | --- | --- |
| Connection | New database | New database | New database | – |
| Database | New schema, Rename, Drop | New schema, Rename, Drop | (its rows are the schema level) | – |
| Schema | New table, Rename, Drop | New table, Drop | New table, Drop database | New table |
| Table | Rename, Edit structure, Empty, Drop | same | same | same |

A connection limited to one database has no database row, so its connection menu also gets New schema (PostgreSQL, SQL Server). Views get no table actions. SQLite's connection dialog gets "New database file…", using the existing local SQLite creation.

## Rules

- Database and schema actions run straight away from a dialog that shows the exact SQL. Table actions are staged in the Changes panel, as today.
- Options for a new database: PostgreSQL owner and encoding (encoding adds `TEMPLATE template0`), MySQL character set and collation, SQL Server collation. All optional.
- Dropping a database, or a schema with everything in it, needs its name typed. PostgreSQL's schema drop only adds `CASCADE` when the user ticks "Also drop everything in it".
- The database a connection is using can't be renamed or dropped; the item is disabled and says why.
- Before a rename or drop, QluePrint closes its own connections to that database. Never `WITH (FORCE)` or `SINGLE_USER`: if someone else is connected, the database's own error is shown.
- After a rename or drop, table and graph tabs on it close, staged edits go, and query tabs on it move to the connection's own database. If there are unsaved edits, the dialog says how many will be lost.
- If a new database is hidden because the connection shows only one, the dialog says so and offers "Show all databases".
