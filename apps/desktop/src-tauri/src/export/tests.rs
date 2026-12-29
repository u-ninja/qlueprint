use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use super::*;

fn folder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("qlueprint-{name}-{}", std::process::id()));
    fs::create_dir_all(&folder).unwrap();
    folder
}

fn files(folder: &Path) -> usize {
    fs::read_dir(folder).unwrap().count()
}

fn request(sql: &str, format: RowFormat, path: &Path, table: &str) -> ExportRequest {
    ExportRequest {
        id: String::new(),
        sql: sql.to_owned(),
        database: None,
        format,
        path: path.display().to_string(),
        table: Some(table.to_owned()),
    }
}

async fn memory() -> Pool {
    Pool::Sqlite(SqlitePool::connect("sqlite::memory:").await.unwrap())
}

async fn written(pool: Pool, sql: &str, format: RowFormat, table: &str) -> String {
    let folder = folder(&format!("layout-{format:?}-{}-{}", sql.len(), table.len()));
    let path = folder.join("out");
    let token = CancellationToken::new();
    export_from(pool, request(sql, format, &path, table), &token, &|_| {})
        .await
        .unwrap();
    assert_eq!(files(&folder), 1, "no temp file left");
    let text = fs::read_to_string(&path).unwrap();
    fs::remove_dir_all(folder).unwrap();
    text
}

const VALUES: &str = "SELECT 9007199254740993 AS big, 'a,\"b\"' AS t, '' AS e, NULL AS n, x'00ff' AS b \
    UNION ALL SELECT 2, 'it''s', 'x', 1, NULL";

#[tokio::test]
async fn writes_csv_json_and_inserts_like_the_grid_does() {
    let csv = written(memory().await, VALUES, RowFormat::Csv, "t").await;
    assert_eq!(
        csv,
        "big,t,e,n,b\r\n9007199254740993,\"a,\"\"b\"\"\",\"\",,\\x00ff\r\n2,it's,x,1,"
    );
    let json = written(memory().await, VALUES, RowFormat::Json, "t").await;
    assert_eq!(
        json,
        "[\n  {\n    \"big\": 9007199254740993,\n    \"t\": \"a,\\\"b\\\"\",\n    \"e\": \"\",\n    \"n\": null,\n    \"b\": \"\\\\x00ff\"\n  },\n  {\n    \"big\": 2,\n    \"t\": \"it's\",\n    \"e\": \"x\",\n    \"n\": \"1\",\n    \"b\": null\n  }\n]"
    );
    let sql = written(memory().await, VALUES, RowFormat::Sql, "\"t\"").await;
    assert_eq!(
        sql,
        "INSERT INTO \"t\" (\"big\", \"t\", \"e\", \"n\", \"b\") VALUES\n  (9007199254740993, 'a,\"b\"', '', NULL, X'00ff'),\n  (2, 'it''s', 'x', '1', NULL);"
    );
    let none = "SELECT 1 AS a, 2 AS b WHERE 0";
    assert_eq!(
        written(memory().await, none, RowFormat::Csv, "t").await,
        "a,b"
    );
    assert_eq!(
        written(memory().await, none, RowFormat::Json, "t").await,
        "[]"
    );
    assert_eq!(written(memory().await, none, RowFormat::Sql, "t").await, "");
}

#[tokio::test]
async fn batches_inserts() {
    let sql = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001) SELECT i FROM n";
    let text = written(memory().await, sql, RowFormat::Sql, "t").await;
    assert_eq!(text.matches("INSERT INTO t").count(), 3);
    assert!(text.ends_with("(1001);"));
}

#[tokio::test]
async fn a_stopped_or_failed_export_leaves_the_target_alone() {
    let folder = folder("stopped");
    let path = folder.join("out.csv");
    fs::write(&path, "old").unwrap();
    let token = CancellationToken::new();
    let endless = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT i FROM n";
    let reported = AtomicU64::new(0);
    let progress = |rows| reported.store(rows, Ordering::Relaxed);
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(600)).await;
        token.cancel();
    };
    // Its own thread: an in-process engine never leaves the cancel a turn otherwise
    let work = export_from(
        memory().await,
        request(endless, RowFormat::Csv, &path, "t"),
        &token,
        &progress,
    );
    let started = Instant::now();
    let (result, ()) = tokio::join!(work, cancel);
    assert_eq!(result.unwrap_err().message(), "Stopped by the user.");
    assert!(started.elapsed() < Duration::from_millis(2600));
    assert!(reported.load(Ordering::Relaxed) > 0);
    for sql in ["SELECT nope", "DELETE FROM t", "SELECT 1; DELETE FROM t"] {
        let token = CancellationToken::new();
        let request = request(sql, RowFormat::Csv, &path, "t");
        assert!(
            export_from(memory().await, request, &token, &|_| {})
                .await
                .is_err()
        );
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), "old");
    assert_eq!(files(&folder), 1);
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn words_inside_quotes_are_not_statements() {
    let check = |sql| read_only(&without_strings(sql));
    assert!(check(
        "SELECT \"update\" FROM t WHERE a = 'delete' AND b = 'it''s'"
    ));
    assert!(!check(
        "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"
    ));
    assert!(!check("SELECT 'a\\' , delete'"));
}

#[test]
fn quotes_values_per_engine() {
    let value = |dialect: Dialect, v, kind| {
        let mut out = String::new();
        sql_value(dialect, &mut out, Some(v), kind);
        out
    };
    assert_eq!(value(Dialect::Mysql, "a\\'", ColumnKind::Text), "'a\\\\'''");
    assert_eq!(value(Dialect::Mssql, "é", ColumnKind::Text), "N'é'");
    assert_eq!(value(Dialect::Mssql, "\\x0a", ColumnKind::Binary), "0x0a");
    assert_eq!(
        value(Dialect::Postgres, "\\x0a", ColumnKind::Binary),
        "'\\x0a'"
    );
    assert_eq!(value(Dialect::Postgres, "NaN", ColumnKind::Number), "'NaN'");
    assert_eq!(
        value(Dialect::Postgres, "-1.50e+3", ColumnKind::Number),
        "-1.50e+3"
    );
}

/// A pool for `QLUEPRINT_EXPORT_ENGINE` (`pg`, `mysql`, `mssql`; anything else is in-memory SQLite)
/// and a statement that produces `rows` rows of `(i, t)`.
async fn engine(rows: u64) -> (Pool, String) {
    let engine = std::env::var("QLUEPRINT_EXPORT_ENGINE").unwrap_or_default();
    let recursive = format!(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {rows}) SELECT i, 'row text to give it some width' AS t FROM n"
    );
    match engine.as_str() {
        "pg" => {
            let url = std::env::var("QLUEPRINT_PG_URL").expect("QLUEPRINT_PG_URL");
            (
                Pool::Postgres(PgPool::connect(&url).await.unwrap()),
                format!(
                    "SELECT i, 'row text to give it some width' AS t FROM generate_series(1, {rows}::bigint) AS i"
                ),
            )
        }
        "mysql" => {
            let url = std::env::var("QLUEPRINT_MYSQL_URL").expect("QLUEPRINT_MYSQL_URL");
            // The recursion limit defaults to 1000 (MariaDB's setting has another name)
            let pool = sqlx::mysql::MySqlPoolOptions::new()
                .after_connect(|conn, _| {
                    Box::pin(async move {
                        let _ = sqlx::raw_sql("SET cte_max_recursion_depth = 4294967295")
                            .execute(&mut *conn)
                            .await;
                        let _ = sqlx::raw_sql("SET max_recursive_iterations = 4294967295")
                            .execute(conn)
                            .await;
                        Ok(())
                    })
                })
                .connect(&url)
                .await
                .unwrap();
            (Pool::Mysql(pool), recursive)
        }
        "mssql" => {
            let (server, secret) = crate::mssql::test_server();
            let (pool, _) = crate::mssql::MssqlPool::open(&server, secret, None)
                .await
                .unwrap();
            (
                Pool::Mssql(pool),
                format!(
                    "WITH n AS (SELECT TOP ({rows}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i FROM sys.all_columns a, sys.all_columns b, sys.all_columns c) SELECT i, 'row text to give it some width' AS t FROM n"
                ),
            )
        }
        _ => (memory().await, recursive),
    }
}

/// Exports `QLUEPRINT_EXPORT_ROWS` generated rows (as `QLUEPRINT_EXPORT_FORMAT`: csv, json or sql)
/// from the engine `engine()` names, then counts them in the file. Run it at two sizes and
/// compare the process's peak memory.
#[tokio::test]
#[ignore]
async fn exports_generated_rows() {
    let rows: u64 = std::env::var("QLUEPRINT_EXPORT_ROWS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(1_000_000);
    let format = match std::env::var("QLUEPRINT_EXPORT_FORMAT").as_deref() {
        Ok("json") => RowFormat::Json,
        Ok("sql") => RowFormat::Sql,
        _ => RowFormat::Csv,
    };
    let (pool, sql) = engine(rows).await;
    let folder = folder("big");
    let path = folder.join("out.txt");
    let token = CancellationToken::new();
    let started = Instant::now();
    let done = export_from(pool, request(&sql, format, &path, "t"), &token, &|_| {})
        .await
        .unwrap();
    println!(
        "{done} rows, {} bytes, {:?}",
        fs::metadata(&path).unwrap().len(),
        started.elapsed()
    );
    assert_eq!(done, rows);
    assert_eq!(files(&folder), 1, "no temp file left");
    // Count what's in the file, a line at a time
    let prefix = match format {
        RowFormat::Csv => "",
        RowFormat::Json => "  {",
        RowFormat::Sql => "  (",
    };
    let mut counted = 0u64;
    let mut last = String::new();
    for line in std::io::BufRead::lines(io::BufReader::new(File::open(&path).unwrap())) {
        let line = line.unwrap();
        if line.starts_with(prefix) && !line.is_empty() {
            counted += 1;
            last = line;
        }
    }
    // CSV's header is a line too
    let expected = rows + u64::from(matches!(format, RowFormat::Csv));
    assert_eq!(counted, expected, "rows in the file");
    println!("last row line: {last}");
    fs::remove_dir_all(folder).unwrap();
}

/// Stops an export of far more rows than it will ever write: it must end soon, as stopped, and
/// leave the old file and no temp file. Same env as `exports_generated_rows`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore]
async fn stops_a_generated_export() {
    let (pool, sql) = engine(4_000_000_000).await;
    // FROM generate_series and a recursive CTE are built in full before the first row is sent;
    // these start sending at once (SQL Server's and SQLite's already do)
    let sql = match &pool {
        Pool::Postgres(_) => "SELECT generate_series(1, 4000000000::bigint) AS i, 'x' AS t".into(),
        Pool::Mysql(_) => "SELECT a.ordinal_position AS i, 'x' AS t FROM information_schema.columns a, information_schema.columns b, information_schema.columns c".into(),
        _ => sql,
    };
    let folder = folder("stop-live");
    let path = folder.join("out.csv");
    fs::write(&path, "old").unwrap();
    let token = CancellationToken::new();
    let reported = AtomicU64::new(0);
    let progress = |rows| reported.store(rows, Ordering::Relaxed);
    let cancel = async {
        tokio::time::sleep(Duration::from_secs(2)).await;
        token.cancel();
    };
    let work = export_from(
        pool,
        request(&sql, RowFormat::Csv, &path, "t"),
        &token,
        &progress,
    );
    let started = Instant::now();
    let (result, ()) = tokio::join!(work, cancel);
    let after = started.elapsed().saturating_sub(Duration::from_secs(2));
    println!(
        "stopped {} ms after the cancel, {} rows had been written",
        after.as_millis(),
        reported.load(Ordering::Relaxed)
    );
    assert_eq!(result.unwrap_err().message(), "Stopped by the user.");
    // `cancel::watched` ends the row stream as soon as the token trips (measured under 10 ms on
    // every engine, debug build), so the same 1 s bound as a query is generous
    assert!(after < Duration::from_secs(1), "{after:?}");
    assert_eq!(fs::read_to_string(&path).unwrap(), "old");
    assert_eq!(files(&folder), 1, "no temp file left");
    fs::remove_dir_all(folder).unwrap();
}
