# CSV import: design

**Status:** approved by the owner on 2026-12-28, with yes to all six decisions at the end.

Mode: gated (it writes to the user's data, and "all or nothing" is a promise). Sources were read, but nothing was compiled. Facts about the `csv`, `csv_core` and `encoding_rs` crates are from memory and must be checked against the versions we pin.

**What exists today**
- Import is promised in `docs/product-spec.md` §1 (line 50) and as signed-out, offline work in §2 (line 147). `docs/plans/next-steps.md:38-40` is the requirement.
- Export is the model to copy: `export_query` (`export.rs:82-119`) registers a run, emits progress, audits, and honours Stop.
- There is no read-only connection flag in `db.rs` or `saved.rs`. Writes are guarded only by the SQL checks in `plan.rs:211`.

## 1. Parsing
- **Tokenizer:** our own, in `src-tauri/src/import.rs` (built 2026-12-29). It reads from a fixed buffer, so memory is flat, caps a record at 16 MiB and reports whether each cell was quoted; `csv_core` was the plan, but it doesn't report quoting. `encoding_rs` decodes; `csv` and `proptest` are test-only, to check the tokenizer against.
- **Encoding:** `encoding_rs_io` wraps the file and decodes to UTF-8 on the fly. `encoding_rs` maps ISO-8859-1 to windows-1252, so the list has one entry for both.

| Input | Handling |
|---|---|
| UTF-8, UTF-8 BOM | Strip the BOM. |
| UTF-16 LE/BE with BOM | Decode (Excel's "Unicode text"). |
| No BOM, invalid UTF-8 | Offer Windows-1252 (which also covers Latin-1) in the dialog. Never guess silently. |
| Any other encoding | The user picks from a short list. |

- **Separator:** sniff the first 64 KiB. Count `,` `;` `\t` `|` per line outside quotes; pick the one with the same non-zero count on most lines. The user can override. Quote is `"` by default, with `""` as the escape; a backslash escape is an option.
- **Header:** guess yes if row 1 has no cell that parses as a number or date while row 2 has one. A checkbox overrides it.
- **NULL vs empty string:** the dialog has one setting, "Treat as NULL", with the choices *empty cell* (default), *the word NULL*, *custom text*, *never*. A quoted `""` is always an empty string, even in the first mode (the tokenizer reports quoting, so this is decidable). For a NOT NULL text column, an empty cell stays an empty string.
- **Big files:** read the file in a blocking task (`spawn_blocking`) and hand batches to the async writer over a bounded channel (capacity 2 batches). A batch is capped by **bytes** as well as rows: 4 MiB, and on MySQL/MariaDB also below `@@max_allowed_packet` (read at start; 4 MiB by default on 5.7) minus a 25% margin. A batch always holds at least one row, even a 16 MiB one. This also keeps each statement under MySQL's `max_allowed_packet`. Memory is about two batches, whatever the file size. Progress comes from bytes read against file size, so no first pass is needed.
- **Malicious lines:** the `csv` crate has no record-size limit, so the tokenizer is `csv_core` (or our own), which lets us stop a record at 16 MiB. A longer one fails with its line number. No cap on file size. Lines are counted by the tokenizer, which handles newlines inside quotes.

## 2. Column matching
- **Source of truth:** `DetailColumn` (`inspect.rs:43-59`): name, type, nullable, default. It has **no identity or generated flag**; add one in `inspect.rs` (Postgres `attidentity`/`attgenerated`, MySQL `EXTRA`, SQLite `hidden`, MSSQL `is_identity`/`is_computed`). That is a small change in another agent's file: ask Ada.
- **Auto-match:** lowercase, trim, and collapse spaces, `_` and `-`; match exact first, then normalised. Ties stay unmatched.
- **Manual:** each CSV column gets a dropdown of table columns plus "Skip". A table column may take one CSV column only.
- **Flags:**

| Case | Result |
|---|---|
| NOT NULL, no default, not identity, unmapped | Blocks Import: "Column {x} needs a value." |
| Unmapped, has default or is nullable | Info: "Will use the default." |
| Identity or generated column mapped | Off by default. Allowing it needs the engine's override (`OVERRIDING SYSTEM VALUE`, `SET IDENTITY_INSERT`); not in v1. |
| CSV column with no match | Skipped, shown greyed. |

- Saved mapping is not remembered in v1.

## 3. Preview and problems
**Preview** shows the first 20 rows after mapping, as the cells that will be sent (NULL shown as the grid shows it, `query.rs` display rules), with the file line number in the gutter.

**Finding bad cells, three options**

| Option | For | Against |
|---|---|---|
| Client-side check by column type | Instant; works on the whole file | A guess. It disagrees with the server on dates, ranges, enums, collations, check constraints. |
| Dry run in a rolled-back transaction | Exact; the server is the judge | Reads the whole file twice; takes locks and burns identity values and WAL; MySQL DDL-free but still slow; first-error-only per batch. |
| **Both, split by size** | Quick feedback, and an exact final answer | More code |

**Recommended:**
1. A cheap type check runs on the first 1,000 rows and on every row during the real import. It only blocks for what is certain (a non-number in an integer column, text over a known length, an unparseable date in a date column). Everything else is a warning.
2. "Check with the database" is a button that dry-runs the first 10,000 rows in a transaction that is always rolled back (`ROLLBACK`, never `COMMIT`). The user can skip it.
3. The real import is the final judge. A server error is mapped back to file line and column (section 5).

Cell conversion is text in, text out, like `query.rs`: we send strings and let the server cast (`$n::type` on Postgres, `CAST(? AS ...)` where needed). We never parse a number or date ourselves for sending, so a big integer or decimal is never rounded.

## 4. Writing
All writes go through one function per engine and share one transaction. Identifiers are quoted with `quote_ident(name, '"' or '`')` (`inspect.rs:684`) and `mssql::quote` (`mssql.rs:523`); values are always bound parameters, never spliced.

| Engine | Method | Batch size |
|---|---|---|
| Postgres | `COPY ... FROM STDIN (FORMAT csv)` via sqlx `copy_in_raw`. We re-encode each row to CSV text ourselves, so the user's separator and encoding don't matter. | Chunks of about 1 MiB. The `PgCopyIn` is always finished or aborted, on success, error and Stop (`vendor/sqlx-postgres/src/copy.rs:138-142`: the connection is unusable otherwise) |
| MySQL / MariaDB | Multi-row `INSERT` with bound parameters | `min(1000 rows, 60,000 / columns, byte cap)` (limit 65,535 parameters) |
| SQLite | Multi-row `INSERT` | `min(500 rows, 30,000 / columns, byte cap)` (limits 999 old, 32,766 new; we bundle SQLite, so check the compiled limit with `sqlite3_limit`) |
| SQL Server | Multi-row `INSERT ... VALUES` | `min(1000 rows, 2,000 / columns, byte cap)` (limit 2,100 params; 1,000 rows per `VALUES`) |

- **Why not the fast paths:** `LOAD DATA LOCAL INFILE` is off by default, a known security risk (a server can ask for any file), and sqlx doesn't expose it. tiberius' `bulk_insert` (the vendored copy has it) is fast, but it fails with its own type rules and needs a column-by-column type map. Both are later work (decision 3).
- **All or nothing:** one transaction on one connection, committed at the end. `in_transaction` (`query.rs:581`) can't be reused: it uses `pool.begin()`, which Stop can't reach. Each engine's path:

| Engine | Connection | Then |
|---|---|---|
| Postgres | `cancel::postgres(pool, token)` (`cancel.rs`), which gives a connection plus its kill handle | `BEGIN`, then `COPY` |
| MySQL / MariaDB | `cancel::mysql` | `USE` the database as `query.rs:534, 588`, then `BEGIN`. Read `@@sql_mode`, then set it to that value plus `STRICT_ALL_TABLES` (never replace it), so a too-long or out-of-range value is an error and not a silent cut. Set it back afterwards, or close the connection if that fails. |
| SQLite | `cancel::sqlite` | `BEGIN IMMEDIATE`, so a lock conflict shows at the start, not at the first batch |
| SQL Server | No `cancel.rs` function. The work runs under `unless_stopped`, and Stop calls `conn.discard()` (`mssql.rs:585`), which closes the connection so the server rolls back | `SET XACT_ABORT OFF` explicitly (restored afterwards, or the connection closed), then `BEGIN TRANSACTION`, so a statement error doesn't kill the transaction before we can roll back to our savepoint |

| Cost of one big transaction | What we do |
|---|---|
| Locks held for the whole import (Postgres row locks; MySQL InnoDB; SQLite blocks all writers; MSSQL escalates to a table lock) | Warn above 1M rows: "Other users of this table may wait." |
| Undo/WAL growth | Show the file size before start; no limit. |
| MySQL implicit commit and non-transactional tables | Only DDL commits implicitly; we run none. MyISAM, MEMORY, ARCHIVE and CSV tables can't roll back: read the engine from `information_schema.TABLES` and block with a clear message. A deadlock (1213) or lock-wait timeout (1205, with `innodb_rollback_on_timeout`) can roll back the whole transaction silently, and later batches would then autocommit. Both are fatal: stop at once and report. |
| Triggers fire per row | Left as is; noted in the dialog. |
| Connection lost | Before `COMMIT`: the server rolls back, and we report "Nothing was imported." During `COMMIT` (likelier over an SSH tunnel): the outcome is unknown, and we report "The connection dropped while saving. The import may or may not have gone through. Check the table before trying again." |
| Long import holds a pool connection | The pool has 4 (`db.rs:27`); one stays busy for the whole import. The dialog says so. |

## 5. Progress, Stop, errors
- **Run and Stop:** same as export. Register `connections.runs.start(&id, &run_id)` (`cancel.rs:65`); the UI's Stop calls `cancel_query(run_id)` (`cancel.rs:115-118`). Cancel drops the transaction, so it rolls back. Once `COMMIT` has been sent, Stop is ignored (on SQL Server a stop closes the connection, and the outcome would be unknown); the dialog's Stop is disabled then. The result text is "Stopped. Nothing was imported." A commit that already finished reports success, as `cancel.rs:7-9` promises.
- **Progress:** a new `ImportProgress { run_id, rows, bytes }` event, shaped like `ExportProgress` (`export.rs:60-65`), at most 10 a second.
- **Errors:** every row carries its file line. The error is `Line {n}, column "{name}": {server message}`. A transaction that has failed can't be used again (Postgres aborts it; SQL Server with `XACT_ABORT` ends it), so we can't retry a bad batch afterwards. Instead: **Postgres COPY:** parse the error's `CONTEXT: COPY table, line N` and map it to the file line, at no cost on the success path. **Inserts:** open a `SAVEPOINT` before each batch (`SAVE TRANSACTION` on SQL Server). On failure, check `XACT_STATE()` first on SQL Server (some errors end the transaction anyway; then the import just fails). Otherwise roll back to the savepoint and replay that batch one row at a time to find the line, then abort the whole import. On SQLite each savepoint is `RELEASE`d after a good batch. The success-path cost is one extra round trip per batch (about 1,000 rows), under 1% of the time.
- **Server messages echo cell values** (Postgres `Key (email)=(...)`, MySQL `Duplicate entry '...'`). The dialog may show them, since the user owns the data, but they never reach the audit log (section 6).
- **One rule:** the import stops at the first server error, rolls back, and shows that error with its line. Problems the local check finds before starting (section 3) are listed (first 100, the rest counted) and block Import until the file is fixed. There is no "skip bad rows": it would break all or nothing.

## 6. Audit and safety
- **Event:** new `EventKind::TableImported` (`audit.rs:67`, `as_str` at `:92`). Its `Details` (`audit.rs:129`) set `target`, `database`, `rows_affected`, `duration_ms`, `error`, and `sql` is the text `import into "schema"."table" from file.csv (N columns)`. File name only, not the full path, and never a cell value ("Never a result value", `audit.rs:127`). A stopped or failed import is recorded with `error`, which holds only our own code and the file line (such as `constraint_failed, line 4021`), never the server's text, since that can contain cell values. The audit change needs Milo's review.
- **Read-only:** no read-only connection setting exists. If one is added, import must refuse on it. Until then the dialog shows the connection and database being written to, in the title.
- **File access:** as in export (`export.rs:96`), the path must come from the native file dialog (the fs scope allows only that file).

| STRIDE | Mitigation |
|---|---|
| T: SQL injection through cells or headers | Names quoted by helper; values only as parameters or COPY data |
| T: wrong table or database | The title and the summary line name both; the user confirms |
| D: huge line or file | 16 MiB record cap; bounded channel; Stop |
| D: lock held on a busy table | Warning above; Stop |
| I: row data in logs or audit | Never; only counts and a file name |
| R: who imported | Audit event |

CSV formula injection does not apply to import.

## 7. UI flow (outline)
- **Entry points:** Explorer table context menu "Import CSV..." (`components/shell/Explorer.tsx`, using `ui/context-menu.tsx`), and a button in the grid toolbar of an open table. Both open the same dialog; both are disabled with no connection.
- **Dialog** (`ui/dialog.tsx`, Quiet look from `docs/design/quiet/`; use Liv's grid cell styles in the preview):
  1. **File:** native picker; shows name, size, detected encoding, separator, header; each editable.
  2. **Columns:** two-column mapping table with flags from section 2.
  3. **Check:** preview of 20 rows, problem list, "Check with the database".
  4. **Import:** summary line ("12,400,000 rows into `public.orders`"), Import button, then progress with Stop, then a result.
- The backend commands: `import_inspect(path) -> sniff + preview`, `import_check(...)`, `import_run(run_id, request)`. Types go through specta like export.

## 8. Tests
- **Unit:** each encoding and BOM; separators; quotes, `""`, newline in a quoted cell; NULL modes; ragged rows; header guess; name matching; batch-size maths per engine; line/column mapping of errors.
- **Property/fuzz:** `proptest` writes random tables to CSV with our own export writer, then reads them back and compares (round trip with `export.rs:458`). `cargo-fuzz` on the sniffer and tokenizer: no panic, memory under the cap.
- **Containers (per engine, same pattern as the SSH plan):** happy path with quotes and Unicode; a bad cell in the middle rolls back everything; Stop mid-way leaves the table unchanged; NOT NULL, unique, and foreign-key failures name the right line; identity and default columns; MyISAM refusal; a lost connection.
- **Memory:** a generated 1M-row (and one 5 GB) file; peak resident memory stays under 150 MB, checked in CI by sampling RSS.
- **Manual:** Excel-made files on Windows and Mac (BOM, `;`, UTF-16).

## 9. Out of scope for v1
Creating a new table from a CSV; Excel or JSON import; upsert / skip-duplicates ("on conflict"); remembered mappings; importing into identity or generated columns; `LOAD DATA` and SQL Server bulk copy; importing several files at once; undo after commit; read-only connections (not built yet); fixed-width files; compressed files.

## Decisions for the owner
1. **Should an import be all or nothing, even for millions of rows?** I recommend yes, as the requirement says. The cost is that the table may be slow for other users while a very large import runs, and the database needs room to undo it. The dialog warns above 1M rows.
2. **Should the app check your data against the database before importing?** I recommend a quick built-in check plus an optional "Check with the database" button. The full check reads the file twice, so it's not forced.
3. **Is a plain, slightly slower write fine for the first version?** I recommend yes: PostgreSQL uses its fast bulk load, the other three use grouped inserts. Faster loaders for MySQL and SQL Server come later, because one of them has a security risk and the other needs more work. Expect about 20,000 to 50,000 rows a second on grouped inserts.
4. **How should an empty cell be treated by default?** I recommend as NULL, with a quoted empty `""` kept as empty text, and a setting to change it. Some spreadsheets don't quote, so this can't be perfect.
5. **Should the first version only import into an existing table?** I recommend yes. Making a new table from a file means guessing column types, which is a second feature. Upsert, Excel, JSON and remembered mappings come after.
6. **May I ask for a small change to the table inspector?** Import needs to know which columns are identity or generated. It is a few lines in `inspect.rs` (Ada's area). I recommend yes.

**Next:** hugh builds the backend, liv builds the dialog, lena verifies.
