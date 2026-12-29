//! Writing the batches into the table, one transaction for the whole file (plan §4 and §5).
//!
//! Every engine follows the same steps: a connection that Stop can reach (`cancel.rs`), BEGIN,
//! the batches, then COMMIT. The batches run under `supervise`, which kills the statement when
//! Stop is pressed. The COMMIT does not: once it is sent, Stop is too late and is ignored.
//! Any failure closes the connection instead of pooling it, so the server rolls back and nothing
//! of the import stays on a session someone else may get.

use std::fmt::Write as _;

use sqlx::AssertSqlSafe;
use sqlx::mysql::{MySqlDatabaseError, MySqlPool};
use sqlx::pool::PoolConnection;
use sqlx::postgres::{PgDatabaseError, PgPool};
use sqlx::sqlite::SqlitePool;

use super::*;
use crate::cancel::{self, release, supervise, unless_stopped};
use crate::db::query_failed;
use crate::mssql::MssqlPool;
use crate::query::Throttle;

pub(super) async fn run(
    pool: Pool,
    job: &Job,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64, Failure> {
    match pool {
        Pool::Postgres(pool) => postgres(&pool, job, token, progress).await,
        Pool::Mysql(pool) => mysql(&pool, job, token, progress).await,
        Pool::Sqlite(pool) => sqlite(&pool, job, token, progress).await,
        Pool::Mssql(pool) => mssql(&pool, job, token, progress).await,
    }
}

/// What a writer's supervised work leaves behind: how far it got, and why it stopped, since the
/// work itself can only return a `CommandError`.
#[derive(Default)]
struct Outcome {
    rows: u64,
    /// File bytes read as of the last batch
    bytes: u64,
    failure: Option<Failure>,
    /// Postgres COPY names the failing row by its position in what was sent
    copy_line: Option<u64>,
}

/// Reports progress through the shared throttle.
struct Ticker<'a> {
    report: Progress<'a>,
    throttle: Throttle,
}

impl<'a> Ticker<'a> {
    fn new(report: Progress<'a>) -> Self {
        Self {
            report,
            throttle: Throttle::new(),
        }
    }

    fn tick(&mut self, rows: u64, bytes: u64) {
        if self.throttle.due() {
            (self.report)(rows, bytes);
        }
    }
}

/// The error the work returns once `Outcome::failure` says why.
fn halted() -> CommandError {
    CommandError::new(ErrorCode::QueryFailed, "The import stopped.")
}

/// The next batch from the file reader; None when it has sent them all.
async fn next(
    rx: &mut mpsc::Receiver<Item>,
    out: &mut Outcome,
    token: &CancellationToken,
) -> Result<Option<Batch>, CommandError> {
    if token.is_cancelled() {
        return Err(cancel::stopped());
    }
    match rx.recv().await {
        Some(Item::Batch(batch)) => Ok(Some(batch)),
        Some(Item::End) => Ok(None),
        Some(Item::Failed(failure)) => {
            out.failure = Some(failure);
            Err(halted())
        }
        None => {
            out.failure = Some(Failure::new(
                "file_unreadable",
                ErrorCode::InvalidInput,
                "Reading the file stopped unexpectedly.",
            ));
            Err(halted())
        }
    }
}

/// The name in a database message like `null value in column "qty"` or `for column 'qty' at row 1`.
pub(super) fn column_in(message: &str) -> Option<String> {
    let rest = &message[message.find("column ")? + 7..];
    let mark = rest
        .chars()
        .next()
        .filter(|c| matches!(c, '\'' | '"' | '`'))?;
    let inner = &rest[1..];
    Some(inner[..inner.find(mark)?].to_owned())
}

/// The line and column in Postgres' `COPY orders, line 3, column qty: "abc"`.
pub(super) fn copy_context(context: &str) -> (Option<u64>, Option<String>) {
    let line = context
        .split_once("line ")
        .map(|(_, rest)| {
            rest.chars()
                .take_while(char::is_ascii_digit)
                .collect::<String>()
        })
        .and_then(|digits| digits.parse().ok());
    let column = context
        .split_once(", column ")
        .map(|(_, rest)| rest.split(':').next().unwrap_or("").trim().to_owned())
        .filter(|name| !name.is_empty());
    (line, column)
}

fn is_lost(e: &sqlx::Error) -> bool {
    !matches!(e, sqlx::Error::Database(_))
}

/// An error that took the whole transaction with it (a deadlock, a lock wait that timed out), so
/// the batch can't be replayed to find its row.
fn is_fatal(e: &sqlx::Error) -> bool {
    match e {
        sqlx::Error::Database(db) => db
            .try_downcast_ref::<MySqlDatabaseError>()
            .is_some_and(|m| matches!(m.number(), 1205 | 1213)),
        _ => true,
    }
}

fn lost_connection() -> Failure {
    Failure::new(
        "connection_lost",
        ErrorCode::QueryFailed,
        "The connection to the database was lost. Nothing was imported.",
    )
}

impl Failure {
    /// A database error's message, at `line` of the file when the row is known. `lost`: the
    /// connection went away, so nothing the message says is about the data.
    fn rejected(message: String, lost: bool, line: Option<u64>) -> Self {
        if lost {
            return lost_connection();
        }
        let column = column_in(&message);
        let mut failure = Self::new(
            if line.is_some() {
                "database_rejected"
            } else {
                "failed"
            },
            ErrorCode::QueryFailed,
            message,
        );
        failure.line = line;
        failure.column = column;
        failure
    }

    fn database(e: sqlx::Error, line: Option<u64>) -> Self {
        let lost = is_lost(&e);
        Self::rejected(query_failed(e).message().to_owned(), lost, line)
    }

    fn tds(e: tiberius::error::Error, line: Option<u64>) -> Self {
        let lost = matches!(e, tiberius::error::Error::Io { .. });
        Self::rejected(
            crate::mssql::query_failed(e).message().to_owned(),
            lost,
            line,
        )
    }
}

/// COMMIT or ROLLBACK failed. A database error means it was rolled back; anything else means the
/// answer never came, and the outcome is unknown.
fn end_failure(database: bool, dry_run: bool, message: String) -> Failure {
    if database {
        Failure::new("database_rejected", ErrorCode::QueryFailed, message)
    } else if dry_run {
        lost_connection()
    } else {
        Failure::new(
            "unknown_outcome",
            ErrorCode::QueryFailed,
            "The connection dropped while saving. The import may or may not have gone through. Check the table before trying again.",
        )
    }
}

fn sqlx_end_failure(e: sqlx::Error, dry_run: bool) -> Failure {
    let database = !is_lost(&e);
    end_failure(database, dry_run, query_failed(e).message().to_owned())
}

/// Why the supervised work ended in `error`, with the file line of a COPY failure looked up.
async fn failure_of(error: CommandError, mut out: Outcome, job: &Job) -> Failure {
    if error.code() == ErrorCode::Cancelled {
        return Failure::stopped();
    }
    let mut failure = out.failure.take().unwrap_or_else(|| error.into());
    if let Some(n) = out.copy_line
        && let Some(line) = locate(job, n).await
    {
        failure.line = Some(line);
        failure.code = "database_rejected";
    }
    failure
}

/// The file line of the `n`th data record: a second read of the file, only after a failure.
async fn locate(job: &Job, n: u64) -> Option<u64> {
    let (path, format, plan) = (job.path.clone(), job.format.clone(), job.plan.clone());
    tokio::task::spawn_blocking(move || {
        let mut rows = Rows::open(&path, &format, plan).ok()?;
        let mut line = None;
        for _ in 0..n {
            line = Some(rows.next().ok()??.line);
        }
        line
    })
    .await
    .ok()?
}

pub(super) fn insert_sql(plan: &Plan, rows: usize, numbered: bool) -> String {
    let cols: Vec<&str> = plan.cols.iter().map(|c| c.quoted.as_str()).collect();
    let width = cols.len();
    let mut sql = format!("INSERT INTO {} ({}) VALUES ", plan.table, cols.join(", "));
    for row in 0..rows {
        sql.push_str(if row == 0 { "(" } else { ",(" });
        for col in 0..width {
            if col > 0 {
                sql.push(',');
            }
            if numbered {
                let _ = write!(sql, "@P{}", row * width + col + 1);
            } else {
                sql.push('?');
            }
        }
        sql.push(')');
    }
    sql
}

/// The INSERT for a full batch and for one row, each built once per import; a batch cut short
/// (by size, or the file's last) builds its own.
struct Inserts<'a> {
    plan: &'a Plan,
    numbered: bool,
    full_rows: usize,
    full: Arc<String>,
    one: Arc<String>,
}

impl<'a> Inserts<'a> {
    fn new(plan: &'a Plan, full_rows: usize, numbered: bool) -> Self {
        Self {
            plan,
            numbered,
            full_rows,
            full: Arc::new(insert_sql(plan, full_rows, numbered)),
            one: Arc::new(insert_sql(plan, 1, numbered)),
        }
    }

    fn sql(&self, rows: usize) -> Arc<String> {
        if rows == self.full_rows {
            self.full.clone()
        } else if rows == 1 {
            self.one.clone()
        } else {
            Arc::new(insert_sql(self.plan, rows, self.numbered))
        }
    }
}

/// The batches as MySQL's and SQLite's multi-row INSERTs, each in a savepoint: a batch the
/// database refuses is rolled back to it and tried again row by row, which finds the line.
/// Expands inside a supervised async block that returns `Result<(), CommandError>`.
macro_rules! insert_batches {
    ($conn:ident, $inserts:ident, $rx:ident, $out:ident, $tick:ident, $token:ident) => {{
        let mut first = true;
        while let Some(batch) = next(&mut $rx, &mut $out, $token).await? {
            let prepare = if first {
                "SAVEPOINT qp"
            } else {
                "RELEASE SAVEPOINT qp; SAVEPOINT qp"
            };
            first = false;
            sqlx::raw_sql(prepare)
                .execute(&mut *$conn)
                .await
                .map_err(query_failed)?;
            let mut query = sqlx::query(AssertSqlSafe($inserts.sql(batch.rows.len())));
            for cell in batch.rows.iter().flatten() {
                query = query.bind(cell.as_deref());
            }
            if let Err(e) = query.execute(&mut *$conn).await {
                let mut failure = None;
                if !is_fatal(&e)
                    && sqlx::raw_sql("ROLLBACK TO SAVEPOINT qp")
                        .execute(&mut *$conn)
                        .await
                        .is_ok()
                {
                    for (row, line) in batch.rows.iter().zip(&batch.lines) {
                        let mut single = sqlx::query(AssertSqlSafe($inserts.sql(1)));
                        for cell in row {
                            single = single.bind(cell.as_deref());
                        }
                        if let Err(e) = single.execute(&mut *$conn).await {
                            failure = Some(Failure::database(e, Some(*line)));
                            break;
                        }
                    }
                }
                $out.failure = Some(failure.unwrap_or_else(|| Failure::database(e, None)));
                return Err(halted());
            }
            $out.rows += batch.rows.len() as u64;
            $out.bytes = batch.bytes;
            $tick.tick($out.rows, batch.bytes);
        }
        Ok::<(), CommandError>(())
    }};
}

/// What the three sqlx writers do once their batches have run: Stop that came in time rolls back;
/// otherwise COMMIT (ROLLBACK for a dry run), which Stop can no longer reach; a failure closes
/// the connection. `before` readies the connection for the COMMIT, `after` puts back what the
/// import changed on the session; either returns false when it couldn't, and the connection is
/// closed instead of pooled.
async fn finish<DB>(
    settled: Result<(), CommandError>,
    mut conn: PoolConnection<DB>,
    (job, token, progress): (&Job, &CancellationToken, Progress<'_>),
    out: Outcome,
    before: impl AsyncFnOnce(&mut PoolConnection<DB>) -> bool,
    after: impl AsyncFnOnce(&mut PoolConnection<DB>) -> bool,
) -> Result<u64, Failure>
where
    DB: sqlx::Database,
    for<'c> &'c mut DB::Connection: sqlx::Executor<'c, Database = DB>,
{
    match settled {
        Ok(()) if token.is_cancelled() => {
            release(conn, true);
            Err(Failure::stopped())
        }
        Ok(()) => {
            if !before(&mut conn).await {
                release(conn, true);
                return Err(lost_connection());
            }
            let end = if job.dry_run { "ROLLBACK" } else { "COMMIT" };
            if let Err(e) = sqlx::raw_sql(end).execute(&mut *conn).await {
                release(conn, true);
                return Err(sqlx_end_failure(e, job.dry_run));
            }
            let kept = after(&mut conn).await;
            release(conn, !kept);
            progress(out.rows, out.bytes);
            Ok(out.rows)
        }
        Err(e) => {
            release(conn, true);
            Err(failure_of(e, out, job).await)
        }
    }
}

// ---- Postgres: COPY ---------------------------------------------------------------------------

/// Rows as CSV text for COPY: every cell quoted, so an empty string differs from NULL (nothing).
pub(super) fn encode_copy(rows: &[Vec<Option<String>>], out: &mut Vec<u8>) {
    for row in rows {
        for (i, cell) in row.iter().enumerate() {
            if i > 0 {
                out.push(b',');
            }
            if let Some(text) = cell {
                out.push(b'"');
                for b in text.bytes() {
                    if b == b'"' {
                        out.push(b'"');
                    }
                    out.push(b);
                }
                out.push(b'"');
            }
        }
        out.push(b'\n');
    }
}

fn copy_failure(e: sqlx::Error, out: &mut Outcome) -> CommandError {
    let context = match &e {
        sqlx::Error::Database(db) => db
            .try_downcast_ref::<PgDatabaseError>()
            .and_then(PgDatabaseError::r#where)
            .map(copy_context),
        _ => None,
    };
    let mut failure = Failure::database(e, None);
    if let Some((line, column)) = context {
        out.copy_line = line;
        if column.is_some() {
            failure.column = column;
        }
    }
    out.failure = Some(failure);
    halted()
}

async fn postgres(
    pool: &PgPool,
    job: &Job,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64, Failure> {
    let (mut conn, kill) = cancel::postgres(pool, token).await.map_err(Failure::from)?;
    let mut rx = job.spawn(
        Limits {
            rows: 5_000,
            bytes: 1024 * 1024,
        },
        token,
    );
    let cols: Vec<&str> = job.plan.cols.iter().map(|c| c.quoted.as_str()).collect();
    let statement = format!(
        "COPY {} ({}) FROM STDIN WITH (FORMAT csv)",
        job.plan.table,
        cols.join(", ")
    );
    let mut out = Outcome::default();
    let mut tick = Ticker::new(progress);
    let work = async {
        sqlx::raw_sql("BEGIN")
            .execute(&mut *conn)
            .await
            .map_err(query_failed)?;
        let mut copy = conn.copy_in_raw(&statement).await.map_err(query_failed)?;
        let mut data = Vec::new();
        // The copy must be finished or aborted on every path: a connection left in the middle of
        // one is useless. Each failure below drops it, and the caller closes the connection.
        while let Some(batch) = next(&mut rx, &mut out, token).await? {
            data.clear();
            encode_copy(&batch.rows, &mut data);
            if let Err(e) = copy.send(data.as_slice()).await {
                return Err(copy_failure(e, &mut out));
            }
            out.rows += batch.rows.len() as u64;
            out.bytes = batch.bytes;
            tick.tick(out.rows, batch.bytes);
        }
        match copy.finish().await {
            Ok(_) => Ok(()),
            Err(e) => Err(copy_failure(e, &mut out)),
        }
    };
    let settled = supervise(work, token, kill).await.settle();
    finish(
        settled,
        conn,
        (job, token, progress),
        out,
        async |_| true,
        async |_| true,
    )
    .await
}

// ---- MySQL and MariaDB ------------------------------------------------------------------------

/// Storage engines that can't undo what they were given.
const NOT_TRANSACTIONAL: [&str; 8] = [
    "MYISAM",
    "MEMORY",
    "HEAP",
    "ARCHIVE",
    "CSV",
    "BLACKHOLE",
    "ARIA",
    "MRG_MYISAM",
];

async fn mysql(
    pool: &MySqlPool,
    job: &Job,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64, Failure> {
    let (mut conn, kill) = cancel::mysql(pool, token).await?;
    // Before reading the file: the table must be able to roll back, and the packet size says how
    // big a statement may be. The session goes strict so a value that doesn't fit is an error
    // and not a silent cut; its old mode is put back afterwards.
    let prepare = async {
        let engine: Option<(Option<String>,)> = sqlx::query_as(
            "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
        )
        .bind(&job.plan.schema)
        .bind(&job.plan.name)
        .fetch_optional(&mut *conn)
        .await?;
        let packet: u64 = sqlx::query_scalar("SELECT CAST(@@max_allowed_packet AS UNSIGNED)")
            .fetch_one(&mut *conn)
            .await?;
        let mode: String = sqlx::query_scalar("SELECT @@sql_mode")
            .fetch_one(&mut *conn)
            .await?;
        sqlx::raw_sql(
            "SET SESSION sql_mode = IF(@@sql_mode = '', 'STRICT_ALL_TABLES', CONCAT(@@sql_mode, ',STRICT_ALL_TABLES'))",
        )
        .execute(&mut *conn)
        .await?;
        sqlx::raw_sql("START TRANSACTION")
            .execute(&mut *conn)
            .await?;
        Ok::<_, sqlx::Error>((engine.and_then(|e| e.0), packet, mode))
    };
    let (engine, packet, mode) = match unless_stopped(token, prepare).await {
        Ok(Ok(prepared)) => prepared,
        Ok(Err(e)) => {
            release(conn, true);
            return Err(Failure::database(e, None));
        }
        Err(e) => {
            release(conn, true);
            return Err(e.into());
        }
    };
    if let Some(engine) =
        engine.filter(|e| NOT_TRANSACTIONAL.contains(&e.to_ascii_uppercase().as_str()))
    {
        release(conn, true);
        return Err(Failure::new(
            "not_transactional",
            ErrorCode::InvalidInput,
            format!(
                "{} uses the {engine} storage engine, which can’t undo an import. Nothing was imported.",
                job.plan.name
            ),
        ));
    }
    // A statement must stay under the packet size, with a margin for the SQL around the values
    let bytes = usize::try_from(packet / 4 * 3)
        .unwrap_or(usize::MAX)
        .clamp(64 * 1024, BATCH_BYTES);
    let rows = (60_000 / job.plan.cols.len()).clamp(1, 1000);
    let inserts = Inserts::new(&job.plan, rows, false);
    let mut rx = job.spawn(Limits { rows, bytes }, token);
    let mut out = Outcome::default();
    let mut tick = Ticker::new(progress);
    let work = async { insert_batches!(conn, inserts, rx, out, tick, token) };
    let settled = supervise(work, token, kill).await.settle();
    let restore = async |conn: &mut PoolConnection<sqlx::MySql>| {
        sqlx::query("SET SESSION sql_mode = ?")
            .bind(mode)
            .execute(&mut **conn)
            .await
            .is_ok()
    };
    finish(
        settled,
        conn,
        (job, token, progress),
        out,
        async |_| true,
        restore,
    )
    .await
}

// ---- SQLite -----------------------------------------------------------------------------------

async fn sqlite(
    pool: &SqlitePool,
    job: &Job,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64, Failure> {
    let (mut conn, kill) = cancel::sqlite(pool, token).await.map_err(Failure::from)?;
    // Well under SQLite's limit of 32,766 values in a statement
    let rows = (30_000 / job.plan.cols.len()).clamp(1, 500);
    let inserts = Inserts::new(&job.plan, rows, false);
    let mut rx = job.spawn(
        Limits {
            rows,
            bytes: BATCH_BYTES,
        },
        token,
    );
    let mut out = Outcome::default();
    let mut tick = Ticker::new(progress);
    let work = async {
        // IMMEDIATE: another writer shows up now, not at the first batch
        sqlx::raw_sql("BEGIN IMMEDIATE")
            .execute(&mut *conn)
            .await
            .map_err(query_failed)?;
        insert_batches!(conn, inserts, rx, out, tick, token)
    };
    let settled = supervise(work, token, kill).await.settle();
    // The interrupt that serves Stop must not hit the commit
    let clear = async |conn: &mut PoolConnection<sqlx::Sqlite>| match conn.lock_handle().await {
        Ok(mut handle) => {
            handle.remove_progress_handler();
            true
        }
        Err(_) => false,
    };
    finish(
        settled,
        conn,
        (job, token, progress),
        out,
        clear,
        async |_| true,
    )
    .await
}

// ---- SQL Server -------------------------------------------------------------------------------

/// `rows` as one INSERT, or the database's error.
async fn insert_mssql(
    conn: &mut crate::mssql::Pooled,
    sql: &str,
    rows: &[Vec<Option<String>>],
) -> Result<(), tiberius::error::Error> {
    let params: Vec<&dyn tiberius::ToSql> = rows
        .iter()
        .flatten()
        .map(|cell| cell as &dyn tiberius::ToSql)
        .collect();
    conn.execute(sql, &params).await
}

async fn mssql(
    pool: &MssqlPool,
    job: &Job,
    token: &CancellationToken,
    progress: Progress<'_>,
) -> Result<u64, Failure> {
    let mut conn = unless_stopped(token, pool.get()).await??;
    conn.mark_dirty();
    // 2,100 parameters at most, and 1,000 rows in one VALUES list
    let rows = (2_000 / job.plan.cols.len()).clamp(1, 1000);
    let inserts = Inserts::new(&job.plan, rows, true);
    let mut rx = job.spawn(
        Limits {
            rows,
            bytes: BATCH_BYTES,
        },
        token,
    );
    let mut out = Outcome::default();
    let mut tick = Ticker::new(progress);
    let work = async {
        // XACT_ABORT off: a failed statement leaves the transaction open, so it can be rolled
        // back to the savepoint and its rows found
        if let Err(e) = conn.exec("SET XACT_ABORT OFF; BEGIN TRANSACTION").await {
            out.failure = Some(Failure::tds(e, None));
            return Err(halted());
        }
        while let Some(batch) = next(&mut rx, &mut out, token).await? {
            if let Err(e) = conn.exec("SAVE TRANSACTION qp").await {
                out.failure = Some(Failure::tds(e, None));
                return Err(halted());
            }
            if let Err(e) =
                insert_mssql(&mut conn, &inserts.sql(batch.rows.len()), &batch.rows).await
            {
                let mut failure = None;
                // Some errors end the transaction anyway; then there is nothing to replay
                if conn.xact_state().await == Some(1)
                    && conn.exec("ROLLBACK TRANSACTION qp").await.is_ok()
                {
                    for (row, line) in batch.rows.iter().zip(&batch.lines) {
                        if let Err(e) =
                            insert_mssql(&mut conn, &inserts.sql(1), std::slice::from_ref(row))
                                .await
                        {
                            failure = Some(Failure::tds(e, Some(*line)));
                            break;
                        }
                    }
                }
                out.failure = Some(failure.unwrap_or_else(|| Failure::tds(e, None)));
                return Err(halted());
            }
            out.rows += batch.rows.len() as u64;
            out.bytes = batch.bytes;
            tick.tick(out.rows, batch.bytes);
        }
        Ok::<(), CommandError>(())
    };
    // Closing the connection is what stops a statement here: the server rolls the transaction back
    let done = unless_stopped(token, work).await;
    match done {
        Err(_) => {
            conn.discard();
            Err(Failure::stopped())
        }
        Ok(Err(e)) => {
            conn.discard();
            Err(failure_of(e, out, job).await)
        }
        Ok(Ok(())) if token.is_cancelled() => {
            conn.discard();
            Err(Failure::stopped())
        }
        Ok(Ok(())) => {
            // Stop is too late from here on: it would close the connection and leave the outcome
            // unknown. The connection is closed afterwards either way: the session had XACT_ABORT
            // set off, which the next user of it may not expect, and closing is simpler than
            // putting it back
            let end = if job.dry_run {
                "ROLLBACK TRANSACTION"
            } else {
                "COMMIT TRANSACTION"
            };
            let ended = conn.exec(end).await;
            conn.discard();
            match ended {
                Ok(()) => {
                    progress(out.rows, out.bytes);
                    Ok(out.rows)
                }
                Err(e) => {
                    let database = matches!(e, tiberius::error::Error::Server(_));
                    let message = crate::mssql::query_failed(e).message().to_owned();
                    Err(end_failure(database, job.dry_run, message))
                }
            }
        }
    }
}
