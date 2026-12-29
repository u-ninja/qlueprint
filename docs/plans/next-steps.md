# Next steps

Written on 2026-12-27. Work is on the branch `feat/essentials`, which also holds everything from `feat/database-actions` (the Quiet redesign). Neither is merged into `main`.

To continue, open Claude Code in this repo and say: "continue from docs/plans/next-steps.md".

The owner approved this order: finish the missing basics, then the GitHub page and release 0.5.0, then the website (changed on 2026-12-29; see [release-0.5.0.md](release-0.5.0.md)).

## 1. Missing basics

### Stop a running query: backend written, no button yet

- Done: `src-tauri/src/cancel.rs`, the `cancel_query` command, and a run id on `run_query` and `explain_query`. Postgres, MySQL and SQLite stop on the server; SQL Server by closing the connection.
- [ ] Give each run one id in `stores/query.ts`. The six callers pass a throwaway `crypto.randomUUID()` for now, so nothing can be stopped yet.
- [ ] Turn on Stop in `QueryToolbar.tsx` ("Stopping…" after the press), a Stop beside a table that is loading, Ctrl/Cmd+. and a Query menu item.
- [ ] A stopped query says "Stopped after 3.2 s", not a red error, and the earlier results stay.
- [ ] Closing a tab or disconnecting stops its query.
- [ ] Test on real databases: a 60-second query stops in under 2 seconds and is gone from the server; stopping one that just ended harms nothing.

### Export a whole table: backend written, not connected

- Done: `src-tauri/src/export.rs` and the `export_query` command. It writes CSV, JSON or INSERT rows straight to a file, with progress, and can be stopped.
- [ ] Run its ignored tests against real databases, with a million rows, and check that memory stays flat.
- [ ] Add it to the Export menu (loaded rows, or everything), with progress and Stop.

### JSON editor: written, not looked at yet

- Done: `components/workspace/JsonEditor.tsx`, `lib/json-doc.ts` (keeps long numbers, decimals and field order as they were), and the changes to the grid, value panel and Changes panel. The parser's tests pass.
- [ ] Open it in the app and check every part: Fields and Text views, adding, renaming and removing, Apply and Esc, NULL, a 1 MB document, keyboard only, both themes, a 900 px window.
- [ ] Check that saving writes only what was edited, on PostgreSQL and MySQL.
- [ ] Show the owner pictures before calling it done.

### SSH tunnels: design approved

- [x] The owner approved [ssh-tunnels.md](ssh-tunnels.md), with yes to all three decisions.
- [ ] `torry` builds it, then `lena` checks it.

### CSV import: design approved

- [x] The owner approved [csv-import.md](csv-import.md), with yes to all six decisions.
- [ ] Pick a file, match its columns to the table's, see the first rows and any problems, then import all or nothing. Must handle quotes, NULL, other separators and big files.

## 2. Website

- [ ] A marketing page in plain HTML or React that makes people want to try the app: real screenshots, a download button that picks the visitor's system, honest first-launch steps for Windows and Mac.
- [ ] Show it to the owner before it goes online. Decide where it lives (GitHub Pages is not on yet) and whether it gets its own domain.

## 3. GitHub page and release 0.5.0

- [ ] New README screenshots and feature list. Its "Not built yet" line needs checking too.
- [ ] `CHANGELOG.md`, version number, merge into `main`, tag. The owner approves the release first.
- [ ] Delete the merged branches, locally and on GitHub.

## Next: 0.5.1

- [ ] Move vendor/sqlx-postgres and vendor/sqlx-mysql to sqlx 0.9.1 (finn, gwen), so libsqlite3-sys reaches 0.39 and RUSTSEC-2026-0459 is fixed. Then remove its entry from `src-tauri/.cargo/audit.toml` and re-run the database and SSH tests.

## Later

- Cell History tab in the value inspector: design approved ([cell-history.md](cell-history.md)). Build after 0.5.0: milo reviews the history store and audit digest, liv builds the tab, lena verifies.
- Redesign step 3: dashed amber edited cells and filter chips. Then step 4 (schema graph) and step 5 (dialogs and the other pages). See `docs/design/blueprint/README.md`.
- Saved queries, backup and restore, a read-only mode for live databases, an Intel Mac version.
- Signed installers for Windows and Mac: needs paid certificates, the owner's decision.
- Not tested yet: macOS, Linux, SQL Server, screen readers.
- `localhost` can take about 2 seconds to connect on Windows when the database only listens on IPv4.
- The owner sees no hand cursor on buttons. The current code sets it; release 0.4.0 doesn't have it, and their Windows cursor theme may draw it as an arrow. Find out which.
