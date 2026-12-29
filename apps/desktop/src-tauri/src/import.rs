//! CSV import into an existing table (docs/plans/csv-import.md): look at a file, match its columns
//! to the table's, check it, then write all of it or none. The file is read by a blocking task
//! (`parse`) and handed over in batches through a small bounded channel, so memory stays flat
//! whatever the file's size. Cells always travel as text and the database converts them, so a big
//! integer or a decimal is never rounded on the way.

mod parse;
mod write;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use encoding_rs::Encoding;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, State};
use tauri_specta::Event;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::audit::{Audit, EventKind};
use crate::db::{CommandError, Connections, Dialect, ErrorCode, Pool, chosen_file, invalid};
use crate::inspect::{DetailColumn, TableDetails, details};
use crate::query::{audit_base, elapsed_ms, non_empty, run_details};
use crate::saved::Saved;
use parse::{Decoded, Record, SAMPLE, Syntax};

/// Rows shown in the preview.
const PREVIEW_ROWS: usize = 20;
/// Rows the local check reads.
const CHECK_ROWS: usize = 1_000;
/// Problems kept for the dialog; the rest are only counted.
const MAX_PROBLEMS: usize = 100;
/// "Check with the database" writes this many rows, then rolls back.
const DRY_ROWS: u64 = 10_000;
/// A batch is closed at this many bytes of cell text (and below the server's packet size).
const BATCH_BYTES: usize = 4 * 1024 * 1024;

// ---- What the UI sends and gets -------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum NullKind {
    /// An empty cell is NULL; a quoted `""` is an empty string
    Empty,
    /// The word NULL (any case), unquoted
    Word,
    /// The text in `text`, unquoted
    Custom,
    /// No cell is NULL
    Never,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NullRule {
    kind: NullKind,
    text: String,
}

impl NullRule {
    fn matches(&self, text: &str, quoted: bool) -> bool {
        !quoted
            && match self.kind {
                NullKind::Empty => text.is_empty(),
                NullKind::Word => text.eq_ignore_ascii_case("null"),
                NullKind::Custom => text == self.text,
                NullKind::Never => false,
            }
    }
}

/// How the file is split into cells.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportFormat {
    /// One ASCII character; a tab is "\t" itself
    delimiter: String,
    /// One ASCII character
    quote: String,
    /// A backslash before a quote inside quotes stands for the quote
    backslash_escape: bool,
    /// A WHATWG label: "utf-8", "utf-16le", "windows-1252", ...
    encoding: String,
    /// The first row names the columns and isn't imported
    header: bool,
    null: NullRule,
}

impl ImportFormat {
    fn syntax(&self) -> Result<Syntax, CommandError> {
        let mark = |text: &str, what: &str| match text.as_bytes() {
            [b] if b.is_ascii() && !matches!(b, b'\n' | b'\r') => Ok(*b),
            _ => Err(invalid(format!("The {what} must be one plain character."))),
        };
        let syntax = Syntax {
            delimiter: mark(&self.delimiter, "separator")?,
            quote: mark(&self.quote, "quote")?,
            backslash: self.backslash_escape,
        };
        if syntax.delimiter == syntax.quote {
            return Err(invalid("The separator and the quote can’t be the same."));
        }
        Ok(syntax)
    }

    fn encoding(&self) -> Result<&'static Encoding, CommandError> {
        Encoding::for_label(self.encoding.as_bytes())
            .ok_or_else(|| invalid(format!("Unknown encoding “{}”.", self.encoding)))
    }
}

/// What the user changed from the guess; anything left out is guessed again.
#[derive(Debug, Default, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportHint {
    delimiter: Option<String>,
    quote: Option<String>,
    backslash_escape: Option<bool>,
    encoding: Option<String>,
    header: Option<bool>,
    null: Option<NullRule>,
}

/// The table to import into.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportTarget {
    /// Connection
    id: String,
    database: Option<String>,
    /// MySQL: the database; SQLite: "main"
    schema: String,
    table: String,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportInspectRequest {
    target: ImportTarget,
    /// Picked in the Open dialog
    path: String,
    hint: ImportHint,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    target: ImportTarget,
    path: String,
    format: ImportFormat,
    /// One entry per file column: the table column it goes to, or None to skip it
    mapping: Vec<Option<String>>,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportColumn {
    name: String,
    type_name: String,
    nullable: bool,
    has_default: bool,
    /// "identity" or "computed": filled in by the database, never imported into
    generated: Option<String>,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportRow {
    #[specta(type = specta_typescript::Number)]
    line: u64,
    /// As they would be sent: None is NULL. A cell over 1,024 characters is cut to that
    cells: Vec<Option<String>>,
    /// Some cell was cut
    truncated: bool,
}

/// What the preview shows of one cell, so a huge cell doesn't cross to the UI.
const PREVIEW_CELL_CHARS: usize = 1024;

/// `text` cut to `limit` characters, and whether anything was cut.
fn shorten(text: &str, limit: usize) -> (String, bool) {
    match text.char_indices().nth(limit) {
        Some((end, _)) => (text[..end].to_owned(), true),
        None => (text.to_owned(), false),
    }
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportProblem {
    #[specta(type = specta_typescript::Number)]
    line: u64,
    column: Option<String>,
    message: String,
    /// Stops the import; a warning only says the database may refuse the value
    blocking: bool,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportInspection {
    file_name: String,
    #[specta(type = specta_typescript::Number)]
    file_bytes: u64,
    /// What was guessed, or what the hint asked for
    format: ImportFormat,
    /// False when the encoding is a guess (no byte order mark, and not valid UTF-8)
    encoding_certain: bool,
    /// The file's column names: its first row, or "Column 1", ...
    file_columns: Vec<String>,
    first_rows: Vec<ImportRow>,
    /// Rows of the preview with a different number of cells than the first
    ragged_rows: u32,
    columns: Vec<ImportColumn>,
    /// A guess per file column
    mapping: Vec<Option<String>>,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportChecked {
    #[specta(type = specta_typescript::Number)]
    rows: u64,
    problems: Vec<ImportProblem>,
    #[specta(type = specta_typescript::Number)]
    problems_total: u64,
    #[specta(type = specta_typescript::Number)]
    blocking_total: u64,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportDone {
    /// Rows written; for a check, rows written and then rolled back
    #[specta(type = specta_typescript::Number)]
    rows: u64,
    elapsed_ms: u32,
    dry_run: bool,
}

/// How far the import `run_id` has got.
#[derive(Debug, Clone, Serialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    run_id: String,
    #[specta(type = specta_typescript::Number)]
    rows: u64,
    /// Bytes of the file read so far
    #[specta(type = specta_typescript::Number)]
    bytes: u64,
}

// ---- Failures -------------------------------------------------------------------------------

/// Why an import stopped, with where in the file when that is known. `code` and the line are
/// what the audit log keeps; the message may quote a value, so it never goes there.
#[derive(Debug, Clone)]
pub(crate) struct Failure {
    code: &'static str,
    line: Option<u64>,
    column: Option<String>,
    message: String,
    error: ErrorCode,
}

impl From<CommandError> for Failure {
    /// A stop stays a stop; anything else keeps its code and message.
    fn from(error: CommandError) -> Self {
        if error.code() == ErrorCode::Cancelled {
            return Self::stopped();
        }
        Self::new("failed", error.code(), error.message())
    }
}

impl Failure {
    fn new(code: &'static str, error: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            line: None,
            column: None,
            message: message.into(),
            error,
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_request", ErrorCode::InvalidInput, message)
    }

    fn at(mut self, line: u64, column: Option<String>) -> Self {
        self.line = Some(line);
        self.column = column;
        self
    }

    fn stopped() -> Self {
        Self::new(
            "stopped",
            ErrorCode::Cancelled,
            "Stopped. Nothing was imported.",
        )
    }

    /// The text for the dialog.
    fn text(&self) -> String {
        match (&self.line, &self.column) {
            (Some(line), Some(column)) => {
                format!("Line {line}, column “{column}”: {}", self.message)
            }
            (Some(line), None) => format!("Line {line}: {}", self.message),
            _ => self.message.clone(),
        }
    }

    /// The text for the audit log: no value from the file or the database can be in it.
    fn audit(&self) -> String {
        match self.line {
            Some(line) => format!("{}, line {line}", self.code),
            None => self.code.to_owned(),
        }
    }

    fn into_error(self) -> CommandError {
        CommandError::new(self.error, self.text())
    }
}

// ---- Types and the cheap check --------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Class {
    Int,
    Number,
    /// Text, with its length limit in characters when the type has one
    Text(Option<usize>),
    Other,
}

/// What the cheap check knows about a column's type. Only what is certain: a date's many
/// spellings are left to the database.
fn classify(type_name: &str) -> Class {
    let lower = type_name.trim().to_ascii_lowercase();
    let word = lower
        .split(|c: char| c == '(' || c.is_whitespace())
        .next()
        .unwrap_or("");
    let limit = || {
        let inner = lower.split_once('(')?.1.split_once(')')?.0;
        inner.trim().parse::<usize>().ok()
    };
    match word {
        "int" | "integer" | "bigint" | "smallint" | "tinyint" | "mediumint" | "serial"
        | "bigserial" | "smallserial" | "int2" | "int4" | "int8" => Class::Int,
        "decimal" | "numeric" | "float" | "double" | "real" | "money" | "smallmoney" | "float4"
        | "float8" | "number" => Class::Number,
        "char" | "varchar" | "nchar" | "nvarchar" | "bpchar" | "character" => Class::Text(limit()),
        "text" | "tinytext" | "mediumtext" | "longtext" | "ntext" | "citext" | "string" => {
            Class::Text(None)
        }
        _ => Class::Other,
    }
}

fn parses_as_float(text: &str) -> bool {
    // Rust reads "nan" and "inf" in any case as numbers; a table won't take them from a file
    text.trim().parse::<f64>().is_ok_and(f64::is_finite)
}

fn is_whole(text: &str) -> bool {
    let digits = text.trim().trim_start_matches(['+', '-']);
    !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
}

// ---- The plan: which file column feeds which table column -----------------------------------

#[derive(Debug)]
struct Col {
    name: String,
    quoted: String,
    class: Class,
    not_null: bool,
}

/// What will be written, built from the table and the mapping.
#[derive(Debug)]
pub(crate) struct Plan {
    /// The table, qualified and quoted
    table: String,
    /// Its schema (MySQL: the database) and name as the catalog has them
    schema: String,
    name: String,
    /// The columns that get a value, in file order
    cols: Vec<Col>,
    /// The file column each one comes from
    source: Vec<usize>,
    /// How many columns the file has, as the mapping was made
    width: usize,
    /// The cheap check is skipped on SQLite, which keeps whatever a column is given
    check: bool,
}

fn needs_value(c: &DetailColumn) -> bool {
    !c.nullable && c.default.is_none() && c.generated.is_none()
}

fn make_plan(
    engine: Dialect,
    target: &ImportTarget,
    table: &TableDetails,
    mapping: &[Option<String>],
) -> Result<Plan, Failure> {
    let name = &target.table;
    if table.view {
        return Err(Failure::invalid(format!(
            "{name} is a view. Import into a table."
        )));
    }
    if !table.can_insert {
        return Err(Failure::invalid(format!(
            "This login can’t add rows to {name}."
        )));
    }
    let mut cols = Vec::new();
    let mut source = Vec::new();
    for (index, mapped) in mapping.iter().enumerate() {
        let Some(mapped) = mapped else { continue };
        let column = table
            .columns
            .iter()
            .find(|c| &c.name == mapped)
            .ok_or_else(|| Failure::invalid(format!("{name} has no column {mapped}.")))?;
        if cols.iter().any(|c: &Col| c.name == column.name) {
            return Err(Failure::invalid(format!(
                "Two file columns go to {}. Each table column takes one.",
                column.name
            )));
        }
        if column.generated.is_some() {
            return Err(Failure::invalid(format!(
                "{} is filled in by the database, so it can’t be imported into. Skip that file column.",
                column.name
            )));
        }
        cols.push(Col {
            quoted: engine.name(&column.name),
            class: classify(&column.type_name),
            not_null: !column.nullable,
            name: column.name.clone(),
        });
        source.push(index);
    }
    if cols.is_empty() {
        return Err(Failure::invalid("Match at least one column."));
    }
    let missing: Vec<&str> = table
        .columns
        .iter()
        .filter(|c| needs_value(c) && !cols.iter().any(|m| m.name == c.name))
        .map(|c| c.name.as_str())
        .collect();
    if !missing.is_empty() {
        return Err(Failure::invalid(format!(
            "{} needs a value in every row. Match a file column to {}.",
            missing.join(", "),
            if missing.len() == 1 { "it" } else { "each" }
        )));
    }
    Ok(Plan {
        table: format!("{}.{}", engine.name(&target.schema), engine.name(name)),
        schema: target.schema.clone(),
        name: name.clone(),
        cols,
        source,
        width: mapping.len(),
        check: engine != Dialect::Sqlite,
    })
}

// ---- Reading rows as they would be sent -----------------------------------------------------

struct Row {
    line: u64,
    cells: Vec<Option<String>>,
    problems: Vec<ImportProblem>,
}

/// The file's records, mapped, with the NULL rule applied and each cell checked.
struct Rows {
    reader: parse::FileReader,
    record: Record,
    plan: Arc<Plan>,
    null: NullRule,
    header: bool,
    started: bool,
    width: usize,
    /// Bytes of the file read so far
    bytes: Arc<AtomicU64>,
    encoding: &'static str,
}

impl Rows {
    fn open(path: &Path, format: &ImportFormat, plan: Arc<Plan>) -> Result<Self, Failure> {
        let syntax = format.syntax().map_err(Failure::from)?;
        let encoding = format.encoding().map_err(Failure::from)?;
        let (reader, bytes) = parse::open(path, encoding, syntax).map_err(|e| {
            Failure::new(
                "file_unreadable",
                ErrorCode::InvalidInput,
                format!("Couldn’t open the file: {e}."),
            )
        })?;
        Ok(Self {
            reader,
            record: Record::default(),
            plan,
            null: format.null.clone(),
            header: format.header,
            started: false,
            width: 0,
            bytes,
            encoding: encoding.name(),
        })
    }

    fn file_failure(&self, e: &parse::ParseError) -> Failure {
        let mut failure = Failure::new(
            "file_unreadable",
            ErrorCode::InvalidInput,
            e.message(self.encoding),
        );
        failure.line = e.line();
        failure
    }

    fn next(&mut self) -> Result<Option<Row>, Failure> {
        loop {
            if !self
                .reader
                .read_record(&mut self.record)
                .map_err(|e| self.file_failure(&e))?
            {
                return Ok(None);
            }
            if !self.started {
                self.started = true;
                self.width = self.record.len();
                if self.width != self.plan.width {
                    return Err(Failure::invalid(format!(
                        "The file has {} columns, but {} were matched. Match the columns again.",
                        self.width, self.plan.width
                    )));
                }
                if self.header {
                    continue;
                }
            }
            return Ok(Some(self.convert()));
        }
    }

    fn convert(&self) -> Row {
        let line = self.record.line;
        let mut row = Row {
            line,
            cells: Vec::with_capacity(self.plan.cols.len()),
            problems: Vec::new(),
        };
        if self.record.len() != self.width {
            row.problems.push(ImportProblem {
                line,
                column: None,
                message: format!(
                    "This row has {} cells; the first row has {}.",
                    self.record.len(),
                    self.width
                ),
                blocking: true,
            });
            return row;
        }
        for (col, &at) in self.plan.cols.iter().zip(&self.plan.source) {
            let (text, quoted) = self.record.get(at);
            let mut problem = |message: String, blocking: bool| {
                row.problems.push(ImportProblem {
                    line,
                    column: Some(col.name.clone()),
                    message,
                    blocking,
                });
            };
            if self.null.matches(text, quoted) {
                // An empty cell is an empty string where the column is text and can't be NULL
                if col.not_null && matches!(col.class, Class::Text(_)) {
                    row.cells.push(Some(String::new()));
                } else {
                    if col.not_null && self.plan.check {
                        problem("This column can’t be empty.".into(), true);
                    }
                    row.cells.push(None);
                }
                continue;
            }
            if self.plan.check {
                match col.class {
                    Class::Int if !is_whole(text) => {
                        if parses_as_float(text) {
                            problem("Not a whole number.".into(), false);
                        } else {
                            problem("Not a number.".into(), true);
                        }
                    }
                    Class::Number if !parses_as_float(text) => {
                        problem("Not a number.".into(), true)
                    }
                    Class::Text(Some(limit)) if text.chars().count() > limit => problem(
                        format!("Longer than the column’s {limit} characters."),
                        true,
                    ),
                    _ => {}
                }
            }
            row.cells.push(Some(text.to_owned()));
        }
        row
    }
}

fn row_cost(cells: &[Option<String>]) -> usize {
    cells
        .iter()
        .map(|c| c.as_ref().map_or(0, String::len) + 8)
        .sum()
}

// ---- Handing batches to the writer ----------------------------------------------------------

pub(crate) struct Batch {
    rows: Vec<Vec<Option<String>>>,
    /// The file line each row starts on
    lines: Vec<u64>,
    /// File bytes read once the batch was closed
    bytes: u64,
}

pub(crate) enum Item {
    Batch(Batch),
    /// Every row has been sent
    End,
    Failed(Failure),
}

/// How big a batch the engine takes.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    rows: usize,
    bytes: usize,
}

/// What a run reads, and how.
pub(crate) struct Job {
    plan: Arc<Plan>,
    path: PathBuf,
    format: ImportFormat,
    dry_run: bool,
}

impl Job {
    /// Starts reading the file; batches arrive on the channel, two at most ahead of the writer.
    fn spawn(&self, limits: Limits, token: &CancellationToken) -> mpsc::Receiver<Item> {
        let (tx, rx) = mpsc::channel(2);
        let (plan, path, format) = (self.plan.clone(), self.path.clone(), self.format.clone());
        let row_limit = self.dry_run.then_some(DRY_ROWS);
        let token = token.clone();
        tokio::task::spawn_blocking(move || {
            produce(&plan, &path, &format, limits, row_limit, &token, &tx);
        });
        rx
    }
}

fn produce(
    plan: &Arc<Plan>,
    path: &Path,
    format: &ImportFormat,
    limits: Limits,
    row_limit: Option<u64>,
    token: &CancellationToken,
    tx: &mpsc::Sender<Item>,
) {
    let mut rows = match Rows::open(path, format, plan.clone()) {
        Ok(rows) => rows,
        Err(failure) => {
            let _ = tx.blocking_send(Item::Failed(failure));
            return;
        }
    };
    let mut batch = Batch {
        rows: Vec::new(),
        lines: Vec::new(),
        bytes: 0,
    };
    let mut size = 0;
    let mut sent = 0u64;
    let flush = |batch: &mut Batch, rows: &Rows| {
        batch.bytes = rows.bytes.load(Ordering::Relaxed);
        let full = std::mem::replace(
            batch,
            Batch {
                rows: Vec::new(),
                lines: Vec::new(),
                bytes: 0,
            },
        );
        tx.blocking_send(Item::Batch(full)).is_ok()
    };
    loop {
        if token.is_cancelled() {
            return;
        }
        let row = match rows.next() {
            Ok(Some(row)) => row,
            Ok(None) => break,
            Err(failure) => {
                let _ = tx.blocking_send(Item::Failed(failure));
                return;
            }
        };
        if let Some(problem) = row.problems.iter().find(|p| p.blocking) {
            let failure = Failure::new("bad_value", ErrorCode::InvalidInput, &problem.message)
                .at(problem.line, problem.column.clone());
            let _ = tx.blocking_send(Item::Failed(failure));
            return;
        }
        size += row_cost(&row.cells);
        batch.lines.push(row.line);
        batch.rows.push(row.cells);
        sent += 1;
        let done = row_limit == Some(sent);
        if batch.rows.len() >= limits.rows || size >= limits.bytes || done {
            if !flush(&mut batch, &rows) {
                return;
            }
            size = 0;
        }
        if done {
            let _ = tx.blocking_send(Item::End);
            return;
        }
    }
    if !batch.rows.is_empty() && !flush(&mut batch, &rows) {
        return;
    }
    let _ = tx.blocking_send(Item::End);
}

// ---- Commands -------------------------------------------------------------------------------

fn normalise(name: &str) -> String {
    name.chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '_' | '-'))
        .flat_map(char::to_lowercase)
        .collect()
}

/// Which table column each file column most likely belongs to. A table column is used once; a
/// name that fits two table columns equally is left unmatched.
fn auto_match(file: &[String], named: bool, columns: &[ImportColumn]) -> Vec<Option<String>> {
    let usable: Vec<&ImportColumn> = columns.iter().filter(|c| c.generated.is_none()).collect();
    if !named {
        // No names to go by: the same order, when the counts agree
        return if usable.len() == file.len() {
            usable.iter().map(|c| Some(c.name.clone())).collect()
        } else {
            vec![None; file.len()]
        };
    }
    let mut taken: Vec<&str> = Vec::new();
    file.iter()
        .map(|name| {
            let trimmed = name.trim();
            let exact: Vec<_> = usable.iter().filter(|c| c.name == trimmed).collect();
            let loose: Vec<_> = usable
                .iter()
                .filter(|c| normalise(&c.name) == normalise(trimmed))
                .collect();
            let hit = match (exact.as_slice(), loose.as_slice()) {
                ([one], _) | ([], [one]) => Some(one.name.as_str()),
                _ => None,
            }?;
            if taken.contains(&hit) {
                return None;
            }
            taken.push(hit);
            Some(hit.to_owned())
        })
        .collect()
}

fn import_columns(table: &TableDetails) -> Vec<ImportColumn> {
    table
        .columns
        .iter()
        .map(|c| ImportColumn {
            name: c.name.clone(),
            type_name: c.type_name.clone(),
            nullable: c.nullable,
            has_default: c.default.is_some(),
            generated: c.generated.clone(),
        })
        .collect()
}

/// Looks at the file and the table: guesses the encoding, separator, quote and header, reads the
/// first rows as they would be sent, and proposes a column mapping. `hint` overrides a guess.
/// Reads nothing but the start of the file.
#[tauri::command]
#[specta::specta]
pub async fn import_inspect(
    request: ImportInspectRequest,
    app: AppHandle,
    connections: State<'_, Connections>,
) -> Result<ImportInspection, CommandError> {
    chosen_file(&app, &request.path, "Open", true)?;
    let target = request.target;
    let open = connections.get(&target.id)?;
    let pool = open
        .pool_for(non_empty(target.database.clone()).as_deref())
        .await?;
    let table = details(pool, &target.schema, &target.table).await?;
    if table.view {
        return Err(invalid(format!(
            "{} is a view. Import into a table.",
            target.table
        )));
    }
    let columns = import_columns(&table);
    let path = PathBuf::from(&request.path);
    let hint = request.hint;
    let names: Vec<String> = columns.iter().map(|c| c.name.clone()).collect();
    let mut inspection = tokio::task::spawn_blocking(move || inspect_file(&path, hint, &names))
        .await
        .map_err(|_| invalid("Couldn’t read the file."))??;
    inspection.mapping = auto_match(&inspection.file_columns, inspection.format.header, &columns);
    inspection.columns = columns;
    Ok(inspection)
}

fn inspect_file(
    path: &Path,
    hint: ImportHint,
    table_columns: &[String],
) -> Result<ImportInspection, CommandError> {
    use std::io::Read;
    let file_error = |e: std::io::Error| invalid(format!("Couldn’t read the file: {e}."));
    let mut sample = Vec::new();
    let file = std::fs::File::open(path).map_err(file_error)?;
    let file_bytes = file.metadata().map_err(file_error)?.len();
    file.take(SAMPLE as u64)
        .read_to_end(&mut sample)
        .map_err(file_error)?;
    let (guessed, certain) = parse::sniff_encoding(&sample);
    let (encoding, encoding_certain) = match &hint.encoding {
        Some(label) => (
            Encoding::for_label(label.as_bytes())
                .ok_or_else(|| invalid(format!("Unknown encoding “{label}”.")))?,
            true,
        ),
        None => (guessed, certain),
    };
    // The start of the text, to guess the separator from
    let mut text = Vec::new();
    Decoded::new(std::io::Cursor::new(&sample), encoding)
        .take(64 * 1024)
        .read_to_end(&mut text)
        .map_err(|_| {
            invalid(format!(
                "The file isn’t valid {}. Choose another encoding.",
                encoding.name()
            ))
        })?;
    let quote = hint
        .quote
        .as_deref()
        .and_then(|q| q.bytes().next())
        .unwrap_or(b'"');
    let delimiter = match &hint.delimiter {
        Some(d) => d.clone(),
        None => (parse::sniff_delimiter(&text, quote) as char).to_string(),
    };
    let mut format = ImportFormat {
        delimiter,
        quote: (quote as char).to_string(),
        backslash_escape: hint.backslash_escape.unwrap_or(false),
        encoding: encoding.name().to_owned(),
        header: hint.header.unwrap_or(true),
        null: hint.null.unwrap_or(NullRule {
            kind: NullKind::Empty,
            text: String::new(),
        }),
    };
    let syntax = format.syntax()?;
    // From the sample already read, not the file again. A sample that stops short of the file
    // may end in the middle of a record: that last one, or an error in it, is left out
    let cut = file_bytes > sample.len() as u64;
    let mut reader = parse::Reader::new(
        Decoded::new(std::io::Cursor::new(&sample), encoding),
        syntax,
    );
    let mut records: Vec<(u64, Vec<(String, bool)>)> = Vec::new();
    let mut record = Record::default();
    while records.len() < PREVIEW_ROWS + 1 {
        match reader.read_record(&mut record) {
            Ok(true) => {}
            Ok(false) => {
                if cut && records.len() > 1 {
                    records.pop();
                }
                break;
            }
            // The record the sample cut never came back, so there is nothing to drop
            Err(_) if cut && !records.is_empty() => break,
            Err(e) => return Err(invalid(e.message(encoding.name()))),
        }
        records.push((
            record.line,
            (0..record.len())
                .map(|i| {
                    let (text, quoted) = record.get(i);
                    // Cut here: nothing past it is shown, and 21 records may be huge
                    (shorten(text, PREVIEW_CELL_CHARS + 1).0, quoted)
                })
                .collect(),
        ));
    }
    let width = records.first().map_or(0, |(_, cells)| cells.len());
    if hint.header.is_none() {
        format.header = looks_like_header(&records, table_columns);
    }
    let skip = usize::from(format.header);
    let file_columns: Vec<String> = match records.first() {
        Some((_, cells)) if format.header => {
            cells.iter().map(|(t, _)| t.trim().to_owned()).collect()
        }
        _ => (1..=width).map(|n| format!("Column {n}")).collect(),
    };
    let rows = records.iter().skip(skip);
    let ragged_rows =
        u32::try_from(rows.clone().filter(|(_, c)| c.len() != width).count()).unwrap_or(u32::MAX);
    let first_rows = rows
        .take(PREVIEW_ROWS)
        .map(|(line, cells)| ImportRow {
            line: *line,
            truncated: cells
                .iter()
                .any(|(text, _)| shorten(text, PREVIEW_CELL_CHARS).1),
            cells: cells
                .iter()
                .map(|(text, quoted)| {
                    (!format.null.matches(text, *quoted))
                        .then(|| shorten(text, PREVIEW_CELL_CHARS).0)
                })
                .collect(),
        })
        .collect();
    Ok(ImportInspection {
        file_name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        file_bytes,
        format,
        encoding_certain,
        file_columns,
        first_rows,
        ragged_rows,
        columns: Vec::new(),
        mapping: Vec::new(),
    })
}

/// A first row that names columns: it matches a table column, or it is all text above rows with
/// numbers in them.
fn looks_like_header(records: &[(u64, Vec<(String, bool)>)], table_columns: &[String]) -> bool {
    let Some((_, first)) = records.first() else {
        return true;
    };
    let names: Vec<String> = table_columns.iter().map(|n| normalise(n)).collect();
    if first
        .iter()
        .any(|(t, _)| names.contains(&normalise(t.trim())))
    {
        return true;
    }
    let numeric = |cells: &[(String, bool)]| cells.iter().any(|(t, _)| parses_as_float(t));
    match records.get(1) {
        Some((_, second)) => {
            !numeric(first) && numeric(second) || !numeric(first) && !numeric(second)
        }
        None => !numeric(first),
    }
}

/// Builds the plan and reads the table, for `import_check` and `import_run`.
async fn prepare(
    request: &ImportRequest,
    connections: &Connections,
) -> Result<(Pool, Arc<Plan>), Failure> {
    let target = &request.target;
    let open = connections.get(&target.id).map_err(Failure::from)?;
    let pool = open
        .pool_for(non_empty(target.database.clone()).as_deref())
        .await
        .map_err(Failure::from)?;
    let table = details(pool.clone(), &target.schema, &target.table)
        .await
        .map_err(Failure::from)?;
    let plan = make_plan(pool.dialect(), target, &table, &request.mapping)?;
    Ok((pool, Arc::new(plan)))
}

/// Reads the first rows of the file as they would be sent and lists what is wrong with them.
/// Local only: the database isn't asked. A value flagged here is certainly wrong; many that the
/// database would refuse pass (see `import_run` with `dryRun` for those).
#[tauri::command]
#[specta::specta]
pub async fn import_check(
    request: ImportRequest,
    app: AppHandle,
    connections: State<'_, Connections>,
) -> Result<ImportChecked, CommandError> {
    chosen_file(&app, &request.path, "Open", true)?;
    let (_, plan) = prepare(&request, &connections)
        .await
        .map_err(Failure::into_error)?;
    let path = PathBuf::from(&request.path);
    let format = request.format;
    tokio::task::spawn_blocking(move || check_file(&path, &format, plan))
        .await
        .map_err(|_| invalid("Couldn’t read the file."))?
        .map_err(Failure::into_error)
}

fn check_file(
    path: &Path,
    format: &ImportFormat,
    plan: Arc<Plan>,
) -> Result<ImportChecked, Failure> {
    let mut rows = Rows::open(path, format, plan)?;
    let mut checked = ImportChecked {
        rows: 0,
        problems: Vec::new(),
        problems_total: 0,
        blocking_total: 0,
    };
    while checked.rows < CHECK_ROWS as u64 {
        let Some(row) = rows.next()? else { break };
        checked.rows += 1;
        for problem in row.problems {
            checked.problems_total += 1;
            checked.blocking_total += u64::from(problem.blocking);
            if checked.problems.len() < MAX_PROBLEMS {
                checked.problems.push(problem);
            }
        }
    }
    Ok(checked)
}

/// Imports the whole file into the table: all of it, or none. With `dry_run` it writes the first
/// 10,000 rows and rolls them back, so the database itself judges them. `cancel_query(run_id)`
/// stops it, and nothing is written; once the commit has started, Stop is too late. Progress
/// comes as `ImportProgress` events. An error names the file line and column.
#[tauri::command]
#[specta::specta]
pub async fn import_run(
    run_id: String,
    request: ImportRequest,
    dry_run: bool,
    app: AppHandle,
    connections: State<'_, Connections>,
    saved: State<'_, Saved>,
    audit: State<'_, Audit>,
) -> Result<ImportDone, CommandError> {
    chosen_file(&app, &request.path, "Open", true)?;
    let id = request.target.id.clone();
    let run = connections.runs.start(&id, &run_id);
    let started = Instant::now();
    let database = non_empty(request.target.database.clone());
    let base = audit_base(&saved, &id, database.as_deref());
    let file_name = Path::new(&request.path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let sql = format!(
        "{} {}.{} from {file_name} ({} columns)",
        if dry_run {
            "check import into"
        } else {
            "import into"
        },
        request.target.schema,
        request.target.table,
        request.mapping.iter().flatten().count(),
    );
    let progress = |rows, bytes| {
        let _ = ImportProgress {
            run_id: run_id.clone(),
            rows,
            bytes,
        }
        .emit(&app);
    };
    let result = import(request, dry_run, &connections, &run.token, &progress).await;
    // The audit log keeps our code and the file line, never the message
    let error = result.as_ref().err().map(Failure::audit);
    let outcome = match &error {
        Some(error) => Err(error.as_str()),
        None => Ok(result.as_ref().copied().unwrap_or_default()),
    };
    let details = run_details(base, sql, elapsed_ms(started), outcome);
    audit
        .record(EventKind::TableImported, Some(&id), details)
        .await;
    result
        .map(|rows| ImportDone {
            rows,
            elapsed_ms: elapsed_ms(started),
            dry_run,
        })
        .map_err(Failure::into_error)
}

pub(crate) type Progress<'a> = &'a (dyn Fn(u64, u64) + Send + Sync);

async fn import(
    request: ImportRequest,
    dry_run: bool,
    connections: &Connections,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64, Failure> {
    let (pool, plan) = prepare(&request, connections).await?;
    let job = Job {
        plan,
        path: PathBuf::from(&request.path),
        format: request.format,
        dry_run,
    };
    write::run(pool, &job, token, progress).await
}

#[cfg(test)]
mod tests;
