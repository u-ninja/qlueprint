# Cell history: design

**Status:** approved by the owner on 2026-12-29, with the recommendation for each of the decisions at the end (history is opt-in per connection, so values aren't encrypted in v1). Reviewed by Vic (architecture) and Sol (privacy). To be built after release 0.5.0, which ships the unknown-audit-event fallback this design relies on.

Mode: gated (it adds a new file of user data and touches the audit-log neighbourhood, which is hard to reverse). Sources were read, nothing was compiled. Facts about SQL Server and MariaDB temporal syntax are from memory and must be checked against the versions we test on.

**The request:** a "History" tab in the value panel showing a cell's past values, from (1) edits saved through QluePrint and (2) the database's own history where the table has it. The tab must say which source it shows, and that changes made outside QluePrint are missing when only (1) is available.

**What exists today**
- The value panel is `ValuePanel.tsx:50`, opened from `ResultsGrid.tsx:1229`. It gets only `column`, `row` (a display number), `value` and `edit`. It does not know the table, schema, connection or primary key; the grid does.
- Save runs `editPlan` (`stores/query.ts:489`) and sends only SQL strings: `commands.applyEdits(connectionId, database, statements)` (`stores/query.ts:1045`). The old value is in the staged edit (`RowEdit.changes[col].from`, `stores/query.ts:37-48`) but is thrown away at the call.
- `apply_edits` (`query.rs:531`) audits each statement like a query run (`query.rs:595`): SQL text, count, timing. **That SQL already holds the new values and the key**, so edit values are already in the audit log today. The old value is not, and the SQL is free text, so it can't be searched by cell.
- The audit log never holds result values (`audit.rs:3-5`, `audit.rs:131`).
- Every open connection is registered under a saved id (`saved.rs:513`, `:582`, `:618`, `:720`); there is no unsaved connection. `Saved::audit_details` (`saved.rs:311`) gives label, engine, target.
- `database` can be `None` (`query.rs:542`: the connection's default).

## 1. Recording QluePrint edits

**One record per changed cell**

| Field | Source |
|---|---|
| `connection_id`, `target` | Saved id; `user@host:port` or the SQLite path (as `Details.target`, `audit.rs:135`) |
| `database`, `schema`, `table` | Resolved by the backend on the server (see below), not trusted from the UI |
| `key_hmac` | HMAC of the row key (section 2); the key itself is not stored |
| `column` | Column name |
| `old`, `new` | Text as the grid holds them; `null` kept distinct from the empty string; masked columns store a mask (section 2) |
| `kind` | `update`, `insert`, `delete` (a delete stores every old value) |
| `at` | Unix ms, UTC, like `audit.rs:44` |
| `batch` | One id per Save, so one Save's cells group together |

**Names.** `database` may be `None`, so the backend asks the server on the same connection: `current_database()` (Postgres), `DATABASE()` (MySQL/MariaDB), `DB_NAME()` (SQL Server), and `main` for SQLite. On MySQL and MariaDB schema and database are the same thing: store the database and leave `schema` empty. On Postgres and SQL Server store both.

**Inserted rows.** The grid gives a new row a made-up key (`stores/query.ts:39-40`), so an insert has no real key to file the cell under. v1 records an insert only when the insert itself names every key column (a key the user typed). A key the database generates (identity, serial, auto-increment) is not recorded in v1, and the tab says "A new row's first values aren't kept". Recording them needs the real key read back in the same transaction (`RETURNING` on Postgres, SQLite 3.35+ and MariaDB 10.5+; `OUTPUT` or `SCOPE_IDENTITY` on SQL Server; `LAST_INSERT_ID` on MySQL), which means the backend builds the `INSERT` itself. That is the later step below.

**How the old values reach the backend.** Add a second argument to `apply_edits`: a list of `{kind, schema, table, key, changes}` built from `PlannedStatement.row` (`stores/query.ts:484`), next to the unchanged `statements`. It is only a label for what the SQL did, so:
- One group per statement, same order. A count mismatch means no history is written (the edit still saves).
- The `from` is what the grid loaded, not what the database held a moment before Save. If someone else changed the cell in between, our "old" is wrong. v1 accepts this and says "as you saw it". Reading the true old value inside the transaction (`SELECT ... FOR UPDATE`) costs a query per row and differs per engine: later.
- **Later (recommended, not v1):** the backend builds the SQL from the structured edits, so no label is trusted, generated keys can be read back, and old values can be read in the transaction. It is a bigger change to `apply_edits` and to the "View SQL" preview, which must show the same text.

**Where to keep it: three options**

| Option | For | Against |
|---|---|---|
| A. New event in `audit.db`, hash-chained | One file, one chain, tamper-evident for free | The log is append-only by trigger (`audit.rs:60-63`), so "clear history", "keep N days" and erasure are impossible. Cell values enter a log whose rule is "never result rows" (`audit.rs:5`). `verify` reads every row, so cell volume slows it. |
| B. Separate store `cell-history.db`, no chain | Deletable and prunable; indexed; audit format untouched | Not tamper-evident |
| **C. Separate store, plus a salted digest in the audit log** | Prunable and fast like B; each Save leaves a tamper-evident mark | A little more code |

**Recommended: C.**

**Order of work in `apply_edits`:**
1. The transaction commits.
2. Only on `Ok`, the history rows for the batch are written in one transaction to `cell-history.db`.
3. Then the audit entries are written (`query.rs:595`). The **first** `QueryRun` entry of the Save carries the optional detail field `history`: `{batch, cells, digest}`. If step 2 failed, it carries `{batch, failed: true}` instead. A rolled-back Save writes no history and no `history` field.
4. A crash after step 1 loses that batch's history and its audit mark; the user's edit is saved. This is the failure policy of `product-spec.md:547`: a failed history write never fails the Save, it is counted and shown.

**The digest.** `digest = SHA-256(salt || canonical records of the batch, masked)`, where `salt` is 16 random bytes, generated per batch and kept only in the history store (table `batches`). The audit log can't be used to guess values: the edit SQL beside it already has the new value, and an unsalted hash of low-entropy old values (a status, a boolean, a small number) could be tested offline. With the salt in the other file, the digest says nothing without that file. Clearing a batch deletes its salt and rows, so its digest can then never be recomputed, and the check reports "cleared" for it, not "tampered".

**Checking.** A check recomputes each batch digest from the store. Results per audit entry: *matches*, *changed* (tampered), *missing* (batch gone, not cleared or pruned: tampered), *cleared or pruned* (matches a recorded clear), *write failed* (the entry's own marker). The store keeps a `meta` marker `pruned_through` for age pruning and a `clears` list.

**Format and old logs.** `Details` gains one field, left out when empty (`skip_serializing_if`, as `audit.rs:137-155`). Old entries hash exactly as before. `chain_hash` hashes a `Value` (`audit.rs:311-329`), so confirm at build time that `verify` hashes the stored JSON and does not round-trip through `Details`; a fixture log from the current build proves it. Section 2 adds one new `EventKind`; an older build lists events by parsing each name into `EventKind` with `?` (`audit.rs:~496`), so one unknown name blanks its whole Audit screen (verify and export use the raw string and are fine). `history_setting` therefore relies on the release 0.5.0 fallback that lists an unknown event by its raw name (0.5.0 already adds `ssh_host_trusted` and `table_imported`). Builds before 0.5.0 would show an empty Audit screen once a newer build has written the event; say so in the release notes.

**Store**

| Item | Choice |
|---|---|
| File | `cell-history.db` in `app_local_data_dir`, not the roaming `app_data_dir` that the audit log uses (`lib.rs:179`) |
| Version | `PRAGMA user_version`, with numbered migrations run at open; an unknown newer version opens read-only with a notice |
| Tables | `cell_history(id, batch, at, connection_id, target, database, schema_name, table_name, key_hmac, column_name, kind, old, new, old_len, new_len)`; `batches(batch, at, salt, cells)`; `key_moves(batch, connection_id, database, schema_name, table_name, old_hmac, new_hmac)`; `meta(key, value)` holding `pruned_through`, `clears`, settings |
| Lookup index | `(connection_id, database, schema_name, table_name, column_name, key_hmac, at DESC)`: one range scan per cell |
| Other indexes | `(at)` for pruning; `(batch)` |
| Pragmas | `journal_mode=WAL`, `synchronous=FULL` as `audit.rs:362-363`, plus `secure_delete=ON` and a `busy_timeout` of 5 s |
| Second instance | Two app windows or processes share the file. WAL plus `busy_timeout` makes writes wait, not fail; a write that still times out follows the failure policy. The audit log has the same exposure (it assigns `id` from the last row, `audit.rs:414-431`), so this is noted, not solved here. |
| Value cap | 64 KiB per value; when cut, keep the length and a salted hash; a binary column stores only its length |

## 2. Privacy and retention

Values may be secrets or personal data. The spec says local-first and account-free (`product-spec.md:30`); this feature stays on the machine and is never synced or sent to the cloud API.

| Question | Proposal |
|---|---|
| On or off | **Off globally.** The first time Save would write history on a connection, QluePrint asks once: "Keep a history of cell edits on {connection}?" with a plain description of what is stored. The answer is a per-connection setting, changeable in Settings. This follows data protection by default (GDPR Art. 25): nothing is stored until someone chooses it. Decision 2 lays out the other choice. |
| Keep N days | Forever / 1 year / 90 days / 30 days; default 1 year once on. Pruning runs at start (after first paint) and once a day. It deletes rows older than N and writes `pruned_through`. |
| Size cap | 250 MiB, oldest first. Eviction writes an audit entry and a notice. |
| Encryption of values | **No, in v1**, and only because history is opt-in. The values are as readable as the user's own database export. A key we hold next to the file protects against a stolen file but not against the logged-in user or malware, and adds key loss. If the owner picks on-by-default instead, encrypt each `old` and `new` field with AES-GCM and a key in the OS keychain (as `saved.rs` keeps passwords). Decision 4. |
| Row key | The key is personal data too (an email or an id). It is stored only as `HMAC-SHA256(history key, canonical key JSON)`. The history key is 32 random bytes in the OS keychain. Lookup needs only the HMAC. If the keychain entry is lost, history for old rows can no longer be found and is treated as cleared. |
| Masking | A safety net, not a promise. A column stores a mask ("changed", no values) when its name contains `password`, `passwd`, `pwd`, `secret`, `token`, `api_key`, `private_key`, `credential`, `session`, `otp`, `hash`, `salt`, `card`, `cvv`, `iban`, `ssn`, when its type is binary, or when the value itself looks like a secret: a JWT (three base64url parts), starts with `-----BEGIN`, an AWS key (`AKIA` plus 16), or is a long (over 32 characters) high-entropy string. Masking applies to delete and insert full-row records, and to the digest input. Users can add column names by hand. `redact` (`audit.rs`) is for SQL text and does not apply here. |
| Files | Created with mode 0600, including `-wal` and `-shm` (the pattern at `ssh.rs:569-572`); on Windows, the user's profile ACL. On macOS the file is excluded from Time Machine; on Windows it is outside the roaming profile. |
| Export | Not in v1 from the tab. The audit export (`audit.rs:551`) stays value-free. A later export warns that it contains values. |
| Clear history | Settings, by connection, by table, or all, with the count. It deletes the rows and salts, then `PRAGMA wal_checkpoint(TRUNCATE)`, then `VACUUM`, with `secure_delete=ON` so freed pages are zeroed. It writes one audit entry (counts and range, no values). **The dialog says plainly:** "This removes the history QluePrint kept. The SQL of edits you saved, which includes the new values, stays in the Audit log, which can't be changed." This is not erasure; the audit log keeps those values, as it does today. Masking edit SQL in the audit log is a separate decision for the audit design and is not made here. |
| Forgetting a connection | The same command that forgets the connection deletes its history (default; confirmed in the dialog). At start, rows whose `connection_id` is not saved any more are cleared (orphans). |
| Uninstall | The uninstaller offers to remove `cell-history.db` and its keychain entry; the docs say where the file is. macOS has no uninstaller, so there the removal is docs-only: the docs name the file and the keychain entry to delete by hand. |

**New audit event** (`history_setting`, one `EventKind`): history turned on or off for a connection, retention changed, cap eviction, clear. Counts and ids only, never values.

**STRIDE**

| Risk | Mitigation |
|---|---|
| S: UI sends fake old values or a fake table | The backend takes connection and database from its own state, resolves names on the server, and checks the count against the statements; the label is shown as "as you saw it" |
| T: someone edits `cell-history.db` | Salted batch digests in the audit log; the check reports changed, missing or cleared. Residual: a whole-file replacement together with the audit chain |
| R: "I never changed that" | Time, connection and batch are recorded; there is no user name, because there is no sign-in. The database login is in `target`. |
| I: another process or a backup reads the file | 0600 on all three files; local, not roaming; excluded from Time Machine; opt-in; masking; retention. Residual: OS-level backups of the whole disk, and the user's own account |
| I: freed pages and the WAL keep deleted values | `secure_delete=ON`, `wal_checkpoint(TRUNCATE)`, then `VACUUM` on clear and on prune |
| I: the row key is personal data | Stored as an HMAC only |
| I: the digest lets someone guess values | Random salt per batch, kept only in the history store and deleted on clear; the audit log has no salt |
| I: values leak through the audit export, logs or the cloud API | Audit holds digests and counts only (edit SQL already holds new values: said in the clear dialog); history values never go to `tracing`, errors or the cloud API |
| D: a huge value or bulk update fills the disk | 64 KiB per value, 250 MiB cap with an audited eviction, write after commit |
| D: second instance holds the lock | `busy_timeout`; a timed-out write follows the failure policy |
| E: SQL or the grid reads the file | The file is not reachable from SQL; the one read command takes a cell identity and returns that cell's rows |
| Gaps closed | Turning history on or off and cap eviction are audited; forgetting a connection and uninstalling remove the history |

## 3. The database's own history

Shown only for a table that has it, detected when the History tab opens (cached per table for the session). Read-only `SELECT`s, quoted with `quote_ident` (`inspect.rs:715`) and `mssql::quote` (`mssql.rs:578`); the key values are bound parameters.

| Engine | Detect | History query | Notes |
|---|---|---|---|
| SQL Server 2016+ | `sys.tables.temporal_type = 2`; period column names from `sys.periods` and `sys.columns` | `SELECT col, <start>, <end> FROM t FOR SYSTEM_TIME ALL WHERE <key> ORDER BY <start> DESC` | Needs SELECT on both tables. Times are UTC. **Rows that lived for zero time are dropped from `FOR SYSTEM_TIME`**, so several updates in one transaction appear as one change (the last). The tab says so in a note under the list. |
| MariaDB 10.3+ | `information_schema.TABLES.TABLE_TYPE = 'SYSTEM VERSIONED'` | `SELECT col, <start>, <end> FROM t FOR SYSTEM_TIME ALL WHERE <key> ORDER BY <start> DESC` | The period columns are `ROW_START` and `ROW_END` for the implicit form, but a table can declare its own names with `PERIOD FOR SYSTEM_TIME (a, b)`: read them from `information_schema.COLUMNS` for the table (which column holds the marker depends on the version: check the MariaDB docs), never assume. A transaction-precise table (`BIGINT UNSIGNED` period columns) stores transaction ids, not times: map them through `mysql.transaction_registry` (`transaction_id`, `begin_timestamp`, `commit_timestamp`), and if that table is unreadable show "Time unknown" for those entries. |
| PostgreSQL | None built in | none | `temporal_tables` and `pgaudit` need an extension and their own layout; out of scope. |
| MySQL | None | none | Detection is false, so no history query is sent. |
| SQLite | None | none | |

**From versions to a list.** The database returns whole row versions with their validity. Walk them newest first and keep an entry only where this column's value differs from its neighbour: the entry is `old → new`, timed at when the newer version began. Versions that changed other columns are skipped. The current version's value is not an entry; the panel shows it.

**Matching the row.** By primary key, from the grid's `pk` as loaded (`RowEdit.pk`).
- **Key never changed:** one scan by key finds everything.
- **Key changed:** the versions under an old key aren't found from the new key. If the change was ours (`key_moves`), run the query once per past key. Otherwise say "This row had a different key before {time}. Earlier history isn't shown."
- **Row deleted:** deleted versions are kept by both engines but the grid can't show a deleted row. Out of scope.
- **No primary key:** not editable and not shown: "History needs a primary key."
- **Cap:** 200 entries, with "Show more".

## 4. UI (Quiet)

- **Placement:** the value panel gets two quiet text tabs, **Value** (today's view) and **History**, in the header next to the close button. Column, type and row stay above both. Existing tab component under `components/ui/`; no new style. Arrow keys move between tabs.
- **The list:** one row per entry: time (relative, full on hover, as `readableDate`, `ValuePanel.tsx:31`), `old → new` (one line each, NULL as `NullMark`; click opens the pair in full with the JSON and long-text views the Value tab has), and source in `text-fg4`. No pills (`design-system.md:167`).
- **By whom:** QluePrint rows show the database login from `target`. Database rows show nothing unless the table has a user column; we don't guess.
- **Which source it shows:** a one-line header over the list, always present.

| Case | Header and empty state |
|---|---|
| Database history available | "From the database's own history. Includes changes made outside QluePrint." Empty: "No earlier values." |
| Only QluePrint's, with entries | "Edits saved in QluePrint. Changes made outside QluePrint aren't included." |
| Only QluePrint's, none | "No edits to this cell were saved in QluePrint. Changes made outside it aren't shown." |
| History not on for this connection | "QluePrint isn't keeping a history of edits on this connection. Turn it on in Settings." |
| Both exist | A "Source" choice in the header, default **database**, the complete one; QluePrint's list stays one click away. Never merged: the clocks and key rules differ. |
| No key or read-only result | "History needs a table with a primary key." |
| Row was added in QluePrint with a generated key | "A new row's first values aren't kept." |
| Not saved yet | A staged edit shows as the top entry, dashed ("Not saved"), as Solid and dashed has it. |
| Error | The existing error text style, with Retry. |

The tab loads only when opened; the Value tab is untouched.

## 5. Identity: the same cell

The identity is `(connection_id, database, schema, table, column, key_hmac)`.
- **Connection:** the saved `id`, not the label or host, so renaming and moving the server keep history (`saved.rs:40`). Every connection has one, so no special case. A duplicate saved connection to the same server has a different id and its own history; the header names the connection.
- **Key changed by our own edit:** a key-column change writes a `key_moves` row (old HMAC, new HMAC). A lookup first follows the chain to collect every past key, then reads them all.
- **Key changed outside QluePrint:** not detectable; the old history is orphaned. Said only in the database-history case (section 3).
- **Delete and re-insert:** same key, a new row. The `delete` record holds all old values; the later `insert` is a record only if the key was typed (section 1). The list shows "Row deleted" and "Row added" marks so the cell's two lives don't blur; values before a delete are dimmed.
- **Table renamed or dropped:** history stays under the old name; not followed. Said in the docs.

## 6. Tests and budgets

**Unit (Rust)**
- Record building: update, insert (typed key kept, generated key skipped), delete, NULL versus empty, key change, value cut at 64 KiB, database `None` resolved, MySQL schema empty.
- Order: history is written only after a committed `Ok`; a rolled-back Save writes nothing; a failed history write leaves the Save saved and the entry marked `failed`; count mismatch writes nothing.
- Digest: same batch and salt give the same digest; a different salt differs; one changed row differs; the check reports matches, changed, missing, cleared or pruned, and write failed.
- Old audit logs verify after the `history` field and new event (fixture log from the current build); an older build tolerates the new event name.
- Masking by column name, by type and by value pattern (JWT, `-----BEGIN`, `AKIA`, long high-entropy), also in delete and insert records and in the digest input; no value in audit entries, errors or exports.
- Row key: only the HMAC is stored; lost keychain entry is treated as cleared.
- Files: mode 0600 on the database, `-wal` and `-shm`; created in `app_local_data_dir`; after clear, the deleted value is not found in the file bytes or the WAL.
- Migrations from `user_version` 0; a newer version opens read-only. Prune, cap eviction, clear (by connection, table, all), forgetting a connection, orphan clear. Two handles writing at once with `busy_timeout`.

**Integration (containers)**
- SQL Server temporal and MariaDB system-versioned tables: detect, query, collapse versions to one column, key changed, row deleted, no SELECT right on the history table, SQL Server several updates in one transaction (one version), MariaDB custom period names and a transaction-precise table.
- Postgres, MySQL and SQLite: detection says none and no history query is sent.

**UI (`apps/desktop/tests/`):** each state in section 4's table; the header always names the source; a staged edit shows as dashed; the first-Save question.

**Budgets** (reference laptop, 1 million records in the store)

| Action | Budget |
|---|---|
| Save of 1,000 edited cells | History adds under 50 ms (one transaction, one batch insert) |
| Open the History tab, QluePrint source | First list under 30 ms |
| Open it, database source | One detect query cached per table; list under 300 ms on a local server |
| Store size | About 300 bytes plus the values per record; 1 million records under 500 MiB with typical values; hard cap 250 MiB |
| Prune of one day's rows | Under 1 s, never blocks Save (own connection, own file) |
| Clear of everything | Under 10 s at the cap, with progress |
| App start | No added work before first paint |

## Decisions for the owner
1. **Where should the old values be kept?** I recommend a separate local history file, with a short salted fingerprint of every Save in the tamper-evident audit log. It keeps your data out of the audit log, lets you delete history, and shows if history was altered. Someone who carefully edits both files can still hide a change. The alternative, putting values in the audit log, is simpler but can never be cleared or shortened.
2. **On by default, or only when you choose?** On by default means the History tab is useful at once, but QluePrint quietly starts keeping copies of your data, possibly secrets or personal details, on the computer; many people won't know. Opt-in means nothing is kept until you answer a one-time question on a connection's first Save, so the tab is empty until then, but nothing is stored without a choice (data protection by default). I recommend opt-in, per connection.
3. **How long do we keep it?** I recommend one year by default, with 30 days, 90 days and forever as options, and a 250 MiB cap.
4. **Do we encrypt the history file?** If history is opt-in, I recommend no for the first version, and saying so plainly; a key kept on the same computer protects little. If you choose on by default, I recommend encrypting each value with a key in the system keychain.
5. **Do we hide values that look like secrets?** I recommend yes: columns named like password, token, card or session, binary columns, and values that look like keys or tokens store only "changed". You can add columns. It is a guess, so it is a safety net and not a promise.
6. **When both sources exist, which shows first?** I recommend the database's own history, since it includes changes made outside QluePrint, with QluePrint's list one click away. We don't merge them.
7. **Is "old value as you saw it" fine for the first version?** If someone else changed the cell after you loaded it, the record can be wrong. Reading the true value during Save fixes that but adds a query per row. I recommend accepting it for now. Rows added with a generated key also have no first values kept until a later step.

**Next:** Vic and Sol re-review, you approve, then Torry builds the store and the `apply_edits` change, Nat builds the tab, Milo reviews the digest and the audit field, and Lena verifies. Nothing starts before 0.5.0 ships.
