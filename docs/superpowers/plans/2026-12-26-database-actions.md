# Database Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** create, rename and drop databases and schemas, and rename, empty and drop tables, from the explorer.

**Architecture:** a pure SQL builder in `src/lib`, one dialog driven by a small store, and two small Rust commands for what SQL can't do (close our own pool, turn on "Show all databases"). Statements run through the existing audited `run_query`.

**Tech Stack:** React 19, Zustand, Radix, Tauri 2, sqlx, tiberius.

**Spec:** `docs/superpowers/specs/2026-12-26-database-actions-design.md`

## Global Constraints

- Paths below are relative to `apps/desktop`. Stay inside the existing components and tokens.
- No commits. `src-tauri/src/query.rs` has an unrelated uncommitted fix: leave it alone.
- Names always go through `quoteName`; bare words (character set, collation) must match `/^\w+$/`.
- Never disconnect other sessions.

## Review Focus

- A name with quotes, brackets, spaces or capitals: quoted, created exactly as typed.
- Dropping a database already browsed in the explorer: works, our pool is closed first.
- Someone else is connected: the database's error shows in the dialog, which stays open.
- Pressing the button twice: runs once.
- A new database on a connection limited to one: the user is told and can show it.

## Task 1: Rust commands (`torry`)

**Files:** `src-tauri/src/db.rs`, `src-tauri/src/saved.rs`, `src-tauri/src/lib.rs`, `src-tauri/build.rs`, `src-tauri/permissions/app.toml`, generated `src/bindings.ts`

**Produces:**
- `close_database(id: String, database: String) -> Result<(), CommandError>`: takes that database's pool out of `Open::others` and closes it. Not open: Ok. The connection's own database: an `invalid` error.
- `show_all_databases(id: String) -> Result<SavedConnection, CommandError>`: turns the saved flag on, keeps the stored password, reopens the pool and returns the entry. SQLite: an `invalid` error. If reopening fails, the saved settings and the open pool stay as they were.

- [ ] Failing tests: `closes_only_the_named_database` (other pools and the main one stay open; a missing one is Ok; the own one is refused) and `show_all_databases_keeps_the_entry` (flag on, label, id and password kept).
- [ ] Implement, reusing `saved::update`'s path. Register both, regenerate bindings.
- [ ] `cargo test`, `cargo clippy`, `cargo fmt --check`.

## Task 2: Explorer, dialog and SQL (`ben`)

**Files:**
- Create `src/lib/database-ddl.ts`, `src/stores/database-actions.ts`, `src/components/shell/DatabaseDialog.tsx`, `tests/database-ddl.test.mjs`
- Modify `src/components/shell/Explorer.tsx`, `src/App.tsx`, `src/lib/schema-ddl.ts`, `src/lib/schema-graph.ts`, `src/stores/query.ts`, `src/stores/schema-edit.ts`, `src/stores/connections.ts`, `src/components/shell/ConnectDialog.tsx`

**Consumes:** `commands.closeDatabase(id, database)`, `commands.showAllDatabases(id)`.

**Produces:**
- `type DatabaseAction = { op: 'createDatabase'; name; owner?; encoding?; charset?; collation? } | { op: 'renameDatabase'; name; to } | { op: 'dropDatabase'; name } | { op: 'createSchema'; name } | { op: 'renameSchema'; name; to } | { op: 'dropSchema'; name; cascade: boolean }` (all strings)
- `databaseSql(kind, action): string` and `supports(kind, op): boolean`
- `SchemaChange` gains `{ op: 'emptyTable'; table }`: `TRUNCATE TABLE`, or `DELETE FROM` on SQLite; `destroysData` is true.

Exact SQL the tests pin:

- postgres create: `CREATE DATABASE "Shop ""A""" OWNER "bob" ENCODING 'UTF8' TEMPLATE template0`
- mysql create: ``CREATE DATABASE `shop` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci``
- mssql create: `CREATE DATABASE [a]]b] COLLATE Latin1_General_CI_AS`
- rename: `ALTER DATABASE "a" RENAME TO "b"`; mssql `ALTER DATABASE [a] MODIFY NAME = [b]`
- drop: `DROP DATABASE "a"`; schema `DROP SCHEMA "s"`, with cascade `DROP SCHEMA "s" CASCADE`
- schema: `CREATE SCHEMA "s"`; postgres `ALTER SCHEMA "s" RENAME TO "t"`

`supports`: MySQL has no renameDatabase or schema ops; SQL Server has no renameSchema or cascade; SQLite has none.

- [ ] Failing tests for the SQL above, `supports`, and a charset of `utf8; DROP` throwing. Run `node --test tests/database-ddl.test.mjs`.
- [ ] Implement the builder, then the store and dialog, then the menus, following the spec's Menus and Rules.
- [ ] `pnpm exec tsc --noEmit`, prettier, the node tests.

## Task 3: Check together (main session)

- [ ] Run every PostgreSQL and MySQL statement against temporary servers, including dropping a database that was browsed.
- [ ] `web-design-guidelines` on the changed UI, `/simplify`, then the full checks.
- [ ] Changelog and README lines.
