//! Writes a whole table or result straight to a file, row by row, without holding it in memory.
//! The layouts are `src/lib/row-copy.ts`'s, so an export looks the same whichever side made it.

use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use specta::Type;
use sqlx::mysql::MySqlPool;
use sqlx::postgres::PgPool;
use sqlx::sqlite::SqlitePool;
use sqlx::{AssertSqlSafe, Either, Executor, Row, SqlSafeStr};
use tauri::{AppHandle, State};
use tauri_plugin_fs::FsExt;
use tauri_specta::Event;
use tokio_util::sync::CancellationToken;

use crate::audit::{Audit, EventKind};
use crate::cancel::{self, release, release_sqlite, stopped, supervise, unless_stopped};
use crate::db::{CommandError, Connections, ErrorCode, Pool, invalid, query_failed, require};
use crate::inspect::quote_ident;
use crate::mssql::MssqlPool;
use crate::plan::{one_statement, read_only};
use crate::query::{
    ColumnKind, QueryOutput, ResultColumn, audit_base, column_type, columns_of, elapsed_ms,
    mysql_cell, name_columns, non_empty, pg_cell, run_details, sqlite_cell, sqlite_type,
    use_database,
};
use crate::saved::Saved;

/// Progress is reported at most this often.
const PROGRESS_EVERY: Duration = Duration::from_millis(200);
/// Rows per INSERT statement at most: SQL Server takes no more than 1000.
const BATCH_ROWS: usize = 500;
/// An INSERT statement past this size is closed, well under MySQL's `max_allowed_packet`.
const BATCH_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum RowFormat {
    Csv,
    Json,
    Sql,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportDone {
    #[specta(type = specta_typescript::Number)]
    rows: u64,
    elapsed_ms: u32,
}

/// Rows written so far by the export `run_id`.
#[derive(Debug, Clone, Serialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    run_id: String,
    #[specta(type = specta_typescript::Number)]
    rows: u64,
}

/// What to export and where.
#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    /// Connection
    id: String,
    database: Option<String>,
    sql: String,
    format: RowFormat,
    /// Picked in the Save As dialog
    path: String,
    /// The INSERTs' target, already qualified and quoted (`RowFormat::Sql` only)
    table: Option<String>,
}

/// Runs one read statement and writes every row to the file. `cancel_query(run_id)` stops it.
/// A failed or stopped export leaves the file as it was. Audited like a query run.
#[tauri::command]
#[specta::specta]
pub async fn export_query(
    run_id: String,
    request: ExportRequest,
    app: AppHandle,
    connections: State<'_, Connections>,
    saved: State<'_, Saved>,
    audit: State<'_, Audit>,
) -> Result<ExportDone, CommandError> {
    require(&request.sql, "Query")?;
    require(&request.path, "File")?;
    // The dialog puts the chosen file in the fs scope; the UI can't name any other
    if !app.fs_scope().is_allowed(&request.path) {
        return Err(invalid("Choose the file in the Save dialog."));
    }
    let progress = |rows| {
        let _ = ExportProgress {
            run_id: run_id.clone(),
            rows,
        }
        .emit(&app);
    };
    let id = request.id.clone();
    let run = connections.runs.start(&id, &run_id);
    let started = Instant::now();
    let database = non_empty(request.database.clone());
    let details = audit_base(&saved, &id, database.as_deref());
    let sql = request.sql.clone();
    let result = export(request, &connections, &run.token, &progress).await;
    let elapsed_ms = elapsed_ms(started);
    let outcome = result.as_ref().copied().map_err(CommandError::message);
    let details = run_details(details, sql, elapsed_ms, outcome);
    audit.record(EventKind::QueryRun, Some(&id), details).await;
    result.map(|rows| ExportDone { rows, elapsed_ms })
}

async fn export(
    request: ExportRequest,
    connections: &Connections,
    token: &CancellationToken,
    progress: &(dyn Fn(u64) + Send + Sync),
) -> Result<u64, CommandError> {
    let open = connections.get(&request.id)?;
    let database = request.database.as_deref().filter(|d| !d.is_empty());
    let pool = unless_stopped(token, open.pool_for(database)).await??;
    export_from(pool, request, token, progress).await
}

async fn export_from(
    pool: Pool,
    request: ExportRequest,
    token: &CancellationToken,
    progress: &(dyn Fn(u64) + Send + Sync),
) -> Result<u64, CommandError> {
    // Exporting runs the statement, so it must be one that changes nothing
    let statement = one_statement(&request.sql)
        .ok()
        .filter(|statement| read_only(&without_strings(statement)))
        .ok_or_else(|| invalid("Only a single SELECT (or WITH, VALUES, TABLE) can be exported."))?;
    let dialect = match &pool {
        Pool::Postgres(_) => Dialect::Postgres,
        Pool::Mysql(_) => Dialect::Mysql,
        Pool::Mssql(_) => Dialect::Mssql,
        Pool::Sqlite(_) => Dialect::Sqlite,
    };
    let table = match (request.format, request.table) {
        (RowFormat::Sql, None) => return Err(invalid("Table name is required.")),
        (_, table) => table.unwrap_or_default(),
    };
    let path = PathBuf::from(request.path);
    let temp = Temp::beside(&path)?;
    let file = File::options()
        .write(true)
        .create_new(true)
        .open(&temp.0)
        .map_err(file_failed)?;
    let mut writer = Writer::new(
        BufWriter::new(file),
        request.format,
        dialect,
        table,
        progress,
    );
    let sql = statement.to_owned();
    match pool {
        Pool::Postgres(pool) => from_postgres(&pool, sql, &mut writer, token).await?,
        Pool::Mysql(pool) => {
            let database = request.database.as_deref().filter(|d| !d.is_empty());
            from_mysql(&pool, sql, database, &mut writer, token).await?;
        }
        Pool::Sqlite(pool) => from_sqlite(&pool, sql, &mut writer, token).await?,
        Pool::Mssql(pool) => from_mssql(&pool, sql, &mut writer, token).await?,
    }
    // Some statements end normally when stopped (MySQL's SLEEP): their rows are not all of them
    if token.is_cancelled() {
        return Err(stopped());
    }
    let rows = writer.rows;
    writer
        .finish()
        .and_then(|out| out.into_inner().map_err(io::IntoInnerError::into_error))
        .and_then(|file| file.sync_all())
        .map_err(file_failed)?;
    temp.rename(&path)?;
    progress(rows);
    Ok(rows)
}

/// `sql` with what's inside quotes blanked, so a filter on the word 'delete' doesn't read as one.
/// A string with a backslash is kept: engines disagree on where it ends, and refusing is safe.
fn without_strings(sql: &str) -> String {
    let mut out = String::with_capacity(sql.len());
    let mut rest = sql;
    while let Some(at) = rest.find(['\'', '"', '`']) {
        let quote = &rest[at..=at];
        out.push_str(&rest[..=at]);
        rest = &rest[at + 1..];
        let end = rest.find(quote).unwrap_or(rest.len());
        if rest[..end].contains('\\') {
            out.push_str(&rest[..end]);
        }
        out.push_str(quote);
        rest = rest.get(end + 1..).unwrap_or("");
    }
    out.push_str(rest);
    out
}

/// The statement's rows into `writer`: what the three sqlx engines share. The cells are read the
/// way the grid reads them.
macro_rules! write_rows {
    ($conn:ident, $sql:ident, $writer:ident, $token:ident, $cell:ident, $type_name:ident) => {{
        let text = std::sync::Arc::new($sql);
        {
            let mut results = cancel::watched(
                sqlx::raw_sql(AssertSqlSafe(text.clone())).fetch_many(&mut *$conn),
                $token,
            );
            while let Some(item) = results.try_next().await.map_err(query_failed)? {
                let Either::Right(row) = item else { continue };
                if !$writer.started {
                    $writer.start(columns_of(&row, $type_name))?;
                }
                let cells = (0..row.len())
                    .map(|i| $cell(&row, i))
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(query_failed)?;
                $writer.row(&cells)?;
            }
        }
        if !$writer.started {
            // No rows, but the file still names its columns
            let mut none = QueryOutput::default();
            let prepared = (&mut *$conn)
                .prepare(AssertSqlSafe(text).into_sql_str())
                .await;
            name_columns(&mut none, prepared);
            $writer.start(none.columns)?;
        }
        Ok::<(), CommandError>(())
    }};
}

async fn from_postgres<W: Write + Send>(
    pool: &PgPool,
    sql: String,
    writer: &mut Writer<'_, W>,
    token: &CancellationToken,
) -> Result<(), CommandError> {
    let (mut conn, kill) = cancel::postgres(pool, token).await?;
    let work = async { write_rows!(conn, sql, writer, token, pg_cell, column_type) };
    let ran = supervise(work, token, kill).await;
    release(conn, ran.discard);
    ran.settle()
}

async fn from_mysql<W: Write + Send>(
    pool: &MySqlPool,
    sql: String,
    database: Option<&str>,
    writer: &mut Writer<'_, W>,
    token: &CancellationToken,
) -> Result<(), CommandError> {
    let (mut conn, kill) = cancel::mysql(pool, token).await?;
    let work = async {
        if let Some(database) = database {
            sqlx::raw_sql(AssertSqlSafe(use_database(database)))
                .execute(&mut *conn)
                .await
                .map_err(query_failed)?;
        }
        write_rows!(conn, sql, writer, token, mysql_cell, column_type)
    };
    let ran = supervise(work, token, kill).await;
    release(conn, ran.discard);
    ran.settle()
}

async fn from_sqlite<W: Write + Send>(
    pool: &SqlitePool,
    sql: String,
    writer: &mut Writer<'_, W>,
    token: &CancellationToken,
) -> Result<(), CommandError> {
    let (mut conn, kill) = cancel::sqlite(pool, token).await?;
    let work = async { write_rows!(conn, sql, writer, token, sqlite_cell, sqlite_type) };
    let ran = supervise(work, token, kill).await;
    release_sqlite(conn, ran.answered()).await;
    ran.settle()
}

async fn from_mssql<W: Write + Send>(
    pool: &MssqlPool,
    sql: String,
    writer: &mut Writer<'_, W>,
    token: &CancellationToken,
) -> Result<(), CommandError> {
    use crate::mssql::{cell, column, query_failed};
    let mut conn = unless_stopped(token, pool.get()).await??;
    conn.mark_dirty();
    let work = async {
        let client = conn.client();
        let mut stream = client.simple_query(sql).await.map_err(query_failed)?;
        while let Some(item) = stream.try_next().await.map_err(query_failed)? {
            match item {
                tiberius::QueryItem::Metadata(meta) if !writer.started => {
                    writer.start(meta.columns().iter().map(column).collect())?;
                }
                tiberius::QueryItem::Row(row) if writer.started => {
                    let cells: Vec<_> = row.cells().map(|(_, value)| cell(value)).collect();
                    writer.row(&cells)?;
                }
                _ => {}
            }
        }
        Ok::<(), CommandError>(())
    };
    let done = unless_stopped(token, work).await.and_then(|result| result);
    // Stopped or failed, its session state is unknown; closing it also ends the statement
    if done.is_err() {
        conn.discard();
    }
    done
}

fn file_failed(e: io::Error) -> CommandError {
    CommandError::new(
        ErrorCode::SaveFailed,
        format!("Couldn’t write the file: {e}"),
    )
}

/// The file being written, in the target's folder so the rename is atomic. Removed unless renamed.
struct Temp(PathBuf);

impl Temp {
    fn beside(target: &Path) -> Result<Self, CommandError> {
        let name = target
            .file_name()
            .ok_or_else(|| invalid("Choose a file to export to."))?;
        let mut unique = [0; 6];
        getrandom::fill(&mut unique).map_err(|e| file_failed(io::Error::other(e.to_string())))?;
        let mut temp = name.to_owned();
        temp.push(format!(".{}.part", hex::encode(unique)));
        Ok(Self(target.with_file_name(temp)))
    }

    fn rename(&self, target: &Path) -> Result<(), CommandError> {
        fs::rename(&self.0, target).map_err(file_failed)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        // Gone already after a rename
        let _ = fs::remove_file(&self.0);
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Dialect {
    Postgres,
    Mysql,
    Mssql,
    Sqlite,
}

impl Dialect {
    fn name(self, name: &str) -> String {
        match self {
            Self::Mysql => quote_ident(name, '`'),
            Self::Mssql => crate::mssql::quote(name),
            Self::Postgres | Self::Sqlite => quote_ident(name, '"'),
        }
    }

    /// `sqlValue` of sql-quote.ts, plus binary as each engine writes it.
    fn value(self, out: &mut String, value: Option<&str>, kind: ColumnKind) {
        let Some(value) = value else {
            return out.push_str("NULL");
        };
        if kind == ColumnKind::Number && is_number(value.trim()) {
            return out.push_str(value.trim());
        }
        // Binary cells read `\x…`, which only Postgres takes back as a string
        if kind == ColumnKind::Binary
            && self != Self::Postgres
            && let Some(hex) = value.strip_prefix("\\x")
            && hex.len().is_multiple_of(2)
            && hex.bytes().all(|b| b.is_ascii_hexdigit())
        {
            let _ = match self {
                Self::Mssql => write!(out, "0x{hex}"),
                _ => write!(out, "X'{hex}'"),
            };
            return;
        }
        if self == Self::Mssql {
            out.push('N');
        }
        out.push('\'');
        for c in value.chars() {
            match c {
                '\'' => out.push_str("''"),
                // MySQL reads a backslash as an escape
                '\\' if self == Self::Mysql => out.push_str("\\\\"),
                c => out.push(c),
            }
        }
        out.push('\'');
    }
}

/// `-?digits(.digits)?([eE][+-]?digits)?`, the NUMBER of sql-quote.ts.
fn is_number(text: &str) -> bool {
    fn digits(s: &str) -> Option<&str> {
        let rest = s.trim_start_matches(|c: char| c.is_ascii_digit());
        (rest.len() < s.len()).then_some(rest)
    }
    let parse = || {
        let mut rest = digits(text.strip_prefix('-').unwrap_or(text))?;
        if let Some(fraction) = rest.strip_prefix('.') {
            rest = digits(fraction)?;
        }
        if let Some(exponent) = rest.strip_prefix(['e', 'E']) {
            rest = digits(exponent.strip_prefix(['+', '-']).unwrap_or(exponent))?;
        }
        rest.is_empty().then_some(())
    };
    parse().is_some()
}

fn is_json(text: &str) -> bool {
    serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok()
}

fn json_string(text: &str) -> String {
    serde_json::to_string(text).expect("a string serializes")
}

/// A JSON value. Numbers and JSON columns go in as the database wrote them, so no digit of a big
/// integer or decimal is lost; what isn't valid JSON (NaN, `$1.00`) stays a string.
fn json_value(out: &mut String, value: Option<&str>, kind: ColumnKind) {
    let Some(value) = value else {
        return out.push_str("null");
    };
    match kind {
        ColumnKind::Number if is_number(value) && is_json(value) => out.push_str(value),
        ColumnKind::Bool if matches!(value, "true" | "1") => out.push_str("true"),
        ColumnKind::Bool if matches!(value, "false" | "0") => out.push_str("false"),
        ColumnKind::Json if is_json(value) => out.push_str(value),
        _ => out.push_str(&json_string(value)),
    }
}

/// A CSV field. NULL is empty; an empty string is `""`, so the two stay apart.
fn csv_field(out: &mut String, value: Option<&str>) {
    let Some(value) = value else { return };
    if value.is_empty() || value.contains([',', '"', '\r', '\n']) {
        out.push('"');
        out.push_str(&value.replace('"', "\"\""));
        out.push('"');
    } else {
        out.push_str(value);
    }
}

struct Writer<'a, W: Write> {
    out: W,
    format: RowFormat,
    dialect: Dialect,
    table: String,
    columns: Vec<ResultColumn>,
    started: bool,
    rows: u64,
    /// The row being written, reused
    line: String,
    /// JSON: each key and the column that gives its value (a repeated name keeps its last)
    keys: Vec<(String, usize)>,
    /// SQL: `INSERT INTO … VALUES`, and how full the open statement is
    insert: String,
    batch_rows: usize,
    batch_bytes: usize,
    progress: &'a (dyn Fn(u64) + Send + Sync),
    reported: Instant,
}

impl<'a, W: Write> Writer<'a, W> {
    fn new(
        out: W,
        format: RowFormat,
        dialect: Dialect,
        table: String,
        progress: &'a (dyn Fn(u64) + Send + Sync),
    ) -> Self {
        Self {
            out,
            format,
            dialect,
            table,
            columns: Vec::new(),
            started: false,
            rows: 0,
            line: String::new(),
            keys: Vec::new(),
            insert: String::new(),
            batch_rows: 0,
            batch_bytes: 0,
            progress,
            reported: Instant::now(),
        }
    }

    /// Takes the columns and writes what goes before the first row.
    fn start(&mut self, columns: Vec<ResultColumn>) -> Result<(), CommandError> {
        self.started = true;
        self.columns = columns;
        match self.format {
            RowFormat::Csv => {
                let mut header = String::new();
                for (i, column) in self.columns.iter().enumerate() {
                    if i > 0 {
                        header.push(',');
                    }
                    csv_field(&mut header, Some(&column.name));
                }
                self.out.write_all(header.as_bytes())
            }
            RowFormat::Json => {
                for (i, column) in self.columns.iter().enumerate() {
                    let key = json_string(&column.name);
                    match self.keys.iter_mut().find(|(k, _)| *k == key) {
                        Some(found) => found.1 = i,
                        None => self.keys.push((key, i)),
                    }
                }
                self.out.write_all(b"[")
            }
            RowFormat::Sql => {
                let names: Vec<String> = self
                    .columns
                    .iter()
                    .map(|c| self.dialect.name(&c.name))
                    .collect();
                self.insert = format!("INSERT INTO {} ({}) VALUES", self.table, names.join(", "));
                Ok(())
            }
        }
        .map_err(file_failed)
    }

    fn row(&mut self, cells: &[Option<String>]) -> Result<(), CommandError> {
        self.write_row(cells).map_err(file_failed)?;
        self.rows += 1;
        if self.reported.elapsed() >= PROGRESS_EVERY {
            self.reported = Instant::now();
            (self.progress)(self.rows);
        }
        Ok(())
    }

    fn write_row(&mut self, cells: &[Option<String>]) -> io::Result<()> {
        let line = &mut self.line;
        line.clear();
        match self.format {
            RowFormat::Csv => {
                line.push_str("\r\n");
                for (i, cell) in cells.iter().enumerate() {
                    if i > 0 {
                        line.push(',');
                    }
                    csv_field(line, cell.as_deref());
                }
            }
            RowFormat::Json => {
                line.push_str(if self.rows == 0 { "\n  {" } else { ",\n  {" });
                for (at, (key, i)) in self.keys.iter().enumerate() {
                    line.push_str(if at == 0 { "\n    " } else { ",\n    " });
                    line.push_str(key);
                    line.push_str(": ");
                    json_value(line, cells[*i].as_deref(), self.columns[*i].kind);
                }
                line.push_str(if self.keys.is_empty() { "}" } else { "\n  }" });
            }
            RowFormat::Sql => {
                if self.batch_rows == BATCH_ROWS || self.batch_bytes >= BATCH_BYTES {
                    self.batch_rows = 0;
                    self.batch_bytes = 0;
                    line.push_str(";\n");
                }
                if self.batch_rows == 0 {
                    line.push_str(&self.insert);
                    line.push_str("\n  (");
                } else {
                    line.push_str(",\n  (");
                }
                for (i, cell) in cells.iter().enumerate() {
                    if i > 0 {
                        line.push_str(", ");
                    }
                    self.dialect
                        .value(line, cell.as_deref(), self.columns[i].kind);
                }
                line.push(')');
                self.batch_rows += 1;
                self.batch_bytes += line.len();
            }
        }
        self.out.write_all(line.as_bytes())
    }

    fn finish(mut self) -> io::Result<W> {
        match self.format {
            RowFormat::Csv => {}
            RowFormat::Json if self.rows == 0 => self.out.write_all(b"]")?,
            RowFormat::Json => self.out.write_all(b"\n]")?,
            RowFormat::Sql if self.rows > 0 => self.out.write_all(b";")?,
            RowFormat::Sql => {}
        }
        Ok(self.out)
    }
}

#[cfg(test)]
mod tests;
