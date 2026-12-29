//! Stopping a running statement, so the server really stops working on it.
//!
//! A run registers under the id the UI gave it; `cancel_query` (or closing the connection)
//! trips its token. Each engine then stops in its own way: Postgres `pg_cancel_backend` and MySQL
//! `KILL QUERY` from a fresh connection (never the pool, which may be full of the very queries
//! being stopped), SQLite's progress handler, and on SQL Server dropping the connection. The
//! statement is still awaited: one that finished anyway reports success, so "Stopped" is never
//! claimed for a write that committed. A connection a kill was aimed at is closed, not pooled, so
//! a late kill can't hit anyone's next statement.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use futures_util::stream::{self, BoxStream, Stream, StreamExt as _};

use sqlx::mysql::{MySql, MySqlConnection, MySqlPool};
use sqlx::pool::PoolConnection;
use sqlx::postgres::{PgConnection, PgPool, Postgres};
use sqlx::sqlite::{Sqlite, SqlitePool};
use sqlx::{AssertSqlSafe, Connection as _};
use tauri::State;
use tokio_util::sync::CancellationToken;

use crate::db::{CommandError, Connections, ErrorCode, query_failed};

/// How long the server gets to answer a cancel before the connection is dropped.
const GRACE: Duration = Duration::from_secs(5);
/// A kill that reaches the server between two statements does nothing, so it's sent again.
const AGAIN: Duration = Duration::from_millis(500);
/// Cancelled run ids remembered, for calls of that run that haven't registered yet
const REMEMBERED: usize = 256;

#[derive(Default)]
pub(crate) struct Runs(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    live: Vec<Live>,
    stopped: VecDeque<String>,
    next: u64,
}

struct Live {
    key: u64,
    run: String,
    connection: String,
    token: CancellationToken,
}

/// One registered call; dropping it forgets it.
pub(crate) struct Run<'a> {
    runs: &'a Runs,
    key: u64,
    pub(crate) token: CancellationToken,
}

impl Runs {
    fn state(&self) -> MutexGuard<'_, Registry> {
        self.0.lock().expect("runs lock poisoned")
    }

    /// Several calls may share `run` (a script's statements side by side); all stop together.
    /// One that was cancelled before it got here starts cancelled.
    pub(crate) fn start(&self, connection: &str, run: &str) -> Run<'_> {
        let token = CancellationToken::new();
        let mut state = self.state();
        if state.stopped.iter().any(|id| id == run) {
            token.cancel();
        }
        state.next += 1;
        let key = state.next;
        state.live.push(Live {
            key,
            run: run.to_owned(),
            connection: connection.to_owned(),
            token: token.clone(),
        });
        Run {
            runs: self,
            key,
            token,
        }
    }

    pub(crate) fn cancel(&self, run: &str) {
        let mut state = self.state();
        state
            .live
            .iter()
            .filter(|live| live.run == run)
            .for_each(|live| live.token.cancel());
        if state.stopped.len() == REMEMBERED {
            state.stopped.pop_front();
        }
        state.stopped.push_back(run.to_owned());
    }

    /// Everything running on a connection that's closing, which would otherwise be waited for.
    pub(crate) fn cancel_connection(&self, connection: &str) {
        self.state()
            .live
            .iter()
            .filter(|live| live.connection == connection)
            .for_each(|live| live.token.cancel());
    }
}

impl Drop for Run<'_> {
    fn drop(&mut self) {
        self.runs.state().live.retain(|live| live.key != self.key);
    }
}

/// Stops the run `run_id`: its query, explain or export. Fine to call when it already finished.
#[tauri::command]
#[specta::specta]
pub fn cancel_query(run_id: String, connections: State<'_, Connections>) {
    connections.runs.cancel(&run_id);
}

pub(crate) fn stopped() -> CommandError {
    CommandError::new(ErrorCode::Cancelled, "Stopped by the user.")
}

fn unconfirmed() -> CommandError {
    CommandError::new(
        ErrorCode::Cancelled,
        "Stopped, but the server didn’t confirm it in time, so the connection was dropped. The statement may still be running there.",
    )
}

/// `future`'s output, unless the run is cancelled first. For the steps before the statement starts.
pub(crate) async fn unless_stopped<F: Future>(
    token: &CancellationToken,
    future: F,
) -> Result<F::Output, CommandError> {
    tokio::select! {
        biased;
        () = token.cancelled() => Err(stopped()),
        output = future => Ok(output),
    }
}

/// What stops a statement on the server, run beside it once the token trips. It never ends.
pub(crate) type Kill = Pin<Box<dyn Future<Output = Infallible> + Send>>;

/// A statement as it ended: its result (`None`: no answer within `GRACE` of the cancel), and
/// whether its connection must be closed instead of pooled.
pub(crate) struct Ran<T> {
    result: Option<Result<T, CommandError>>,
    /// A kill may have been sent, or rows are left unread on it
    pub(crate) discard: bool,
    cancelled: bool,
}

impl<T> Ran<T> {
    pub(crate) fn answered(&self) -> bool {
        self.result.is_some()
    }

    /// A failure after a cancel is the stop itself
    pub(crate) fn settle(self) -> Result<T, CommandError> {
        match self.result {
            Some(Ok(value)) => Ok(value),
            Some(Err(_)) if self.cancelled => Err(stopped()),
            Some(Err(error)) => Err(error),
            None => Err(unconfirmed()),
        }
    }
}

/// Runs `work`, stopping it with `kill` when the token trips. `work` is polled all along: a server
/// blocked on sending rows only notices a cancel once they're read.
pub(crate) async fn supervise<T>(
    work: impl Future<Output = Result<T, CommandError>>,
    token: &CancellationToken,
    kill: Kill,
) -> Ran<T> {
    let mut work = std::pin::pin!(work);
    tokio::select! {
        biased;
        // SQLite's interrupt can end the work before the cancel is seen here. Work that gave up
        // on the cancel (`watched`) leaves rows on the wire: its connection is closed
        result = &mut work => return Ran {
            discard: result.is_err() && token.is_cancelled(),
            result: Some(result),
            cancelled: token.is_cancelled(),
        },
        () = token.cancelled() => {}
    }
    let stopping = async {
        tokio::select! {
            biased;
            result = &mut work => result,
            never = kill => match never {},
        }
    };
    Ran {
        result: tokio::time::timeout(GRACE, stopping).await.ok(),
        discard: true,
        cancelled: true,
    }
}

/// `rows`, ending in an error as soon as the token trips. Rows the driver already buffered never
/// make a read wait, so `supervise` alone would not see a stop until they were all consumed; this
/// looks at the token before every row, and gives the runtime a turn every 1,024. Whoever drives
/// it must `release` the connection with `discard` (`Ran` does that for a failure after a cancel),
/// since the rest of the rows are still on its wire.
pub(crate) fn watched<'a, T: Send + 'a>(
    rows: impl Stream<Item = Result<T, sqlx::Error>> + Send + Unpin + 'a,
    token: &'a CancellationToken,
) -> BoxStream<'a, Result<T, sqlx::Error>> {
    stream::unfold(
        (rows, 0u32, false),
        move |(mut rows, pulled, over)| async move {
            if over {
                return None;
            }
            if token.is_cancelled() {
                let stop = sqlx::Error::Protocol(stopped().message().to_owned());
                return Some((Err(stop), (rows, pulled, true)));
            }
            if pulled % 1024 == 1023 {
                tokio::task::yield_now().await;
            }
            let item = rows.next().await?;
            Some((item, (rows, pulled.wrapping_add(1), false)))
        },
    )
    .boxed()
}

/// One pooled connection for the statement, and how to stop what runs on it.
pub(crate) async fn postgres(
    pool: &PgPool,
    token: &CancellationToken,
) -> Result<(PoolConnection<Postgres>, Kill), CommandError> {
    let mut conn = unless_stopped(token, pool.acquire())
        .await?
        .map_err(query_failed)?;
    let pid: i32 = unless_stopped(
        token,
        sqlx::query_scalar("SELECT pg_backend_pid()").fetch_one(&mut *conn),
    )
    .await?
    .map_err(query_failed)?;
    // shortcut: behind a transaction-mode pooler the statement may run on another backend than
    // this pid; send a protocol CancelRequest instead once sqlx exposes the backend key
    let options = pool.connect_options();
    let kill = Box::pin(async move {
        if let Ok(mut other) = PgConnection::connect_with(&options).await {
            loop {
                let _ = sqlx::query("SELECT pg_cancel_backend($1)")
                    .bind(pid)
                    .execute(&mut other)
                    .await;
                tokio::time::sleep(AGAIN).await;
            }
        }
        std::future::pending().await
    });
    Ok((conn, kill))
}

/// Like `postgres`, for MySQL and MariaDB.
pub(crate) async fn mysql(
    pool: &MySqlPool,
    token: &CancellationToken,
) -> Result<(PoolConnection<MySql>, Kill), CommandError> {
    let mut conn = unless_stopped(token, pool.acquire())
        .await?
        .map_err(query_failed)?;
    // CAST: MariaDB and MySQL disagree on the type's signedness
    let thread: u64 = unless_stopped(
        token,
        sqlx::query_scalar("SELECT CAST(CONNECTION_ID() AS UNSIGNED)").fetch_one(&mut *conn),
    )
    .await?
    .map_err(query_failed)?;
    let options = pool.connect_options();
    let kill = Box::pin(async move {
        if let Ok(mut other) = MySqlConnection::connect_with(&options).await {
            loop {
                let _ = sqlx::raw_sql(AssertSqlSafe(format!("KILL QUERY {thread}")))
                    .execute(&mut other)
                    .await;
                tokio::time::sleep(AGAIN).await;
            }
        }
        std::future::pending().await
    });
    Ok((conn, kill))
}

/// SQLite runs in this process: the progress handler interrupts it once the token trips, so
/// there is nothing to send. Give the connection back with `release_sqlite`.
pub(crate) async fn sqlite(
    pool: &SqlitePool,
    token: &CancellationToken,
) -> Result<(PoolConnection<Sqlite>, Kill), CommandError> {
    let mut conn = unless_stopped(token, pool.acquire())
        .await?
        .map_err(query_failed)?;
    let watched = token.clone();
    conn.lock_handle()
        .await
        .map_err(query_failed)?
        .set_progress_handler(1000, move || !watched.is_cancelled());
    Ok((conn, Box::pin(std::future::pending())))
}

/// Back to the pool, or closed when a kill was aimed at it.
pub(crate) fn release<DB: sqlx::Database>(conn: PoolConnection<DB>, discard: bool) {
    if discard {
        drop(conn.detach());
    }
}

/// An interrupted SQLite connection is still good once its handler is gone; one that never
/// answered is still busy, so it's closed.
pub(crate) async fn release_sqlite(mut conn: PoolConnection<Sqlite>, answered: bool) {
    let cleared = answered
        && conn
            .lock_handle()
            .await
            .map(|mut handle| handle.remove_progress_handler())
            .is_ok();
    release(conn, !cleared);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cancel_reaches_every_call_of_its_run_and_late_ones() {
        let runs = Runs::default();
        let first = runs.start("c", "a");
        let second = runs.start("c", "a");
        let other = runs.start("d", "b");
        runs.cancel("a");
        assert!(first.token.is_cancelled() && second.token.is_cancelled());
        assert!(!other.token.is_cancelled());
        // Cancelled before it registered
        runs.cancel("early");
        assert!(runs.start("c", "early").token.is_cancelled());
        runs.cancel_connection("d");
        assert!(other.token.is_cancelled());
        drop((first, second, other));
        assert!(runs.state().live.is_empty());
    }

    #[tokio::test]
    async fn gives_up_on_a_server_that_never_answers() {
        let token = CancellationToken::new();
        token.cancel();
        let ran = supervise(
            std::future::pending::<Result<(), CommandError>>(),
            &token,
            Box::pin(std::future::pending()),
        )
        .await;
        assert!(!ran.answered());
        assert_eq!(ran.settle().unwrap_err().message(), unconfirmed().message());
    }
}
