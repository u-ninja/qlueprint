use std::fs;
use std::io::Cursor;
use std::sync::atomic::AtomicUsize;
use std::time::Duration;

use proptest::prelude::*;
use sqlx::AssertSqlSafe;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};

use super::parse::{Decoded, Reader, sniff_delimiter, sniff_encoding};
use super::write::{column_in, copy_context, encode_copy, insert_sql};
use super::*;

const COMMA: Syntax = Syntax {
    delimiter: b',',
    quote: b'"',
    backslash: false,
};

type Records = Vec<(u64, Vec<(String, bool)>)>;

/// Every record of `bytes` read as `encoding`: (line, cells with whether each was quoted).
fn records(
    bytes: &[u8],
    encoding: &'static Encoding,
    syntax: Syntax,
) -> Result<Records, parse::ParseError> {
    let mut reader = Reader::new(Decoded::new(Cursor::new(bytes.to_vec()), encoding), syntax);
    let mut record = Record::default();
    let mut all = Vec::new();
    while reader.read_record(&mut record)? {
        let cells = (0..record.len())
            .map(|i| {
                let (text, quoted) = record.get(i);
                (text.to_owned(), quoted)
            })
            .collect();
        all.push((record.line, cells));
    }
    Ok(all)
}

fn utf8(text: &str) -> Records {
    records(text.as_bytes(), encoding_rs::UTF_8, COMMA).unwrap()
}

fn cells(row: &[(String, bool)]) -> Vec<&str> {
    row.iter().map(|(t, _)| t.as_str()).collect()
}

#[test]
fn splits_quotes_newlines_and_both_line_endings() {
    let got = utf8("a,\"b,\"\"c\"\"\",\"line\nbreak\"\r\n1,2,3\r4,5,6\n\n7,,\n");
    assert_eq!(cells(&got[0].1), ["a", "b,\"c\"", "line\nbreak"]);
    assert_eq!(cells(&got[1].1), ["1", "2", "3"]);
    assert_eq!(cells(&got[2].1), ["4", "5", "6"]);
    // The blank line is skipped; the last row's empty cells are cells
    assert_eq!(cells(&got[3].1), ["7", "", ""]);
    // A record's line is where it starts: the quoted newline counts
    let lines: Vec<u64> = got.iter().map(|(l, _)| *l).collect();
    assert_eq!(lines, [1, 3, 4, 6]);
}

#[test]
fn tells_an_empty_cell_from_an_empty_string() {
    let got = utf8("a,\"\",,\"x\"\n");
    let quoted: Vec<bool> = got[0].1.iter().map(|(_, q)| *q).collect();
    assert_eq!(quoted, [false, true, false, true]);
    assert_eq!(cells(&got[0].1), ["a", "", "", "x"]);
}

#[test]
fn keeps_odd_quoting_as_text() {
    // A quote in the middle of a bare cell, and text after a closing quote, are kept
    let got = utf8("ab\"c,\"d\"e\n");
    assert_eq!(cells(&got[0].1), ["ab\"c", "de"]);
    // Backslash escapes only when asked for
    let escaping = Syntax {
        backslash: true,
        ..COMMA
    };
    let got = records(b"\"a\\\"b\",\"c\\d\"\n", encoding_rs::UTF_8, escaping).unwrap();
    assert_eq!(cells(&got[0].1), ["a\"b", "c\\d"]);
}

#[test]
fn reads_other_separators() {
    let tab = Syntax {
        delimiter: b'\t',
        ..COMMA
    };
    let got = records(b"a\tb,c\t\"d\te\"\n", encoding_rs::UTF_8, tab).unwrap();
    assert_eq!(cells(&got[0].1), ["a", "b,c", "d\te"]);
}

#[test]
fn refuses_an_open_quote_and_a_huge_record() {
    let err = records(b"a,\"b\n", encoding_rs::UTF_8, COMMA).unwrap_err();
    assert!(matches!(err, parse::ParseError::Unterminated { line: 1 }));
    let mut huge = b"a,\"".to_vec();
    huge.resize(parse::MAX_RECORD + 1024, b'x');
    huge.extend_from_slice(b"\"\n");
    let err = records(&huge, encoding_rs::UTF_8, COMMA).unwrap_err();
    assert!(matches!(err, parse::ParseError::TooLong { line: 1 }));
}

#[test]
fn refuses_a_record_of_nothing_but_separators() {
    let mut bytes = vec![b','; parse::MAX_CELLS + 10];
    bytes.push(b'\n');
    let err = records(&bytes, encoding_rs::UTF_8, COMMA).unwrap_err();
    assert!(matches!(err, parse::ParseError::TooLong { line: 1 }));
    // Right at the limit is fine
    let mut bytes = vec![b','; parse::MAX_CELLS - 1];
    bytes.push(b'\n');
    assert_eq!(
        records(&bytes, encoding_rs::UTF_8, COMMA).unwrap()[0]
            .1
            .len(),
        parse::MAX_CELLS
    );
}

#[test]
fn cuts_a_huge_cell_in_the_preview() {
    let folder = folder("cut");
    let path = folder.join("in.csv");
    let big = "é".repeat(5000);
    fs::write(&path, format!("a,b\n{big},short\nx,y\n")).unwrap();
    let got = inspect_file(&path, ImportHint::default(), &[]).unwrap();
    assert!(got.first_rows[0].truncated);
    assert_eq!(
        got.first_rows[0].cells[0].as_ref().unwrap().chars().count(),
        1024
    );
    assert!(!got.first_rows[1].truncated);
    // Exactly 1,024 characters isn't cut
    fs::write(&path, format!("a\n{}\n", "z".repeat(1024))).unwrap();
    let got = inspect_file(&path, ImportHint::default(), &[]).unwrap();
    assert!(!got.first_rows[0].truncated);
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn previews_from_a_sample_that_stops_inside_a_record() {
    let folder = folder("sample");
    let path = folder.join("in.csv");
    let cell = "é".repeat(300_000);
    let mut text = String::from("a,b\n");
    for i in 0..10 {
        text.push_str(&format!("{i},\"{cell}\"\n"));
    }
    fs::write(&path, text).unwrap();
    let got = inspect_file(&path, ImportHint::default(), &[]).unwrap();
    // The 1 MiB sample holds a few whole rows; the one it cuts is left out, with no error
    assert!(
        (1..=4).contains(&got.first_rows.len()),
        "{}",
        got.first_rows.len()
    );
    assert!(
        got.first_rows
            .iter()
            .all(|r| r.truncated && r.cells.len() == 2)
    );
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn decodes_utf16_latin1_and_a_byte_order_mark() {
    // UTF-8 BOM
    let got = records(
        b"\xEF\xBB\xBFid,name\n1,Zo\xC3\xAB\n",
        encoding_rs::UTF_8,
        COMMA,
    )
    .unwrap();
    assert_eq!(cells(&got[0].1), ["id", "name"]);
    assert_eq!(cells(&got[1].1), ["1", "Zoë"]);
    // UTF-16 with a BOM, as Excel writes "Unicode text"
    let mut wide = vec![0xFF, 0xFE];
    for unit in "id;name\r\n1;Zoë\r\n".encode_utf16() {
        wide.extend_from_slice(&unit.to_le_bytes());
    }
    let (encoding, certain) = sniff_encoding(&wide);
    assert!(certain);
    let semi = Syntax {
        delimiter: b';',
        ..COMMA
    };
    let got = records(&wide, encoding, semi).unwrap();
    assert_eq!(cells(&got[1].1), ["1", "Zoë"]);
    // Windows-1252: not valid UTF-8, guessed and flagged
    let latin = b"name\nZo\xEB \x80\n";
    let (encoding, certain) = sniff_encoding(latin);
    assert!(!certain);
    assert_eq!(encoding, encoding_rs::WINDOWS_1252);
    let got = records(latin, encoding, COMMA).unwrap();
    assert_eq!(cells(&got[1].1), ["Zoë €"]);
    // Read as UTF-8 it's an error, never a replacement character
    let err = records(latin, encoding_rs::UTF_8, COMMA).unwrap_err();
    assert!(matches!(err, parse::ParseError::Encoding { .. }));
    // A sample cut inside a character is still UTF-8
    assert_eq!(sniff_encoding(&"é".as_bytes()[..1]).0, encoding_rs::UTF_8);
}

#[test]
fn guesses_the_separator() {
    let guess = |text: &str| sniff_delimiter(text.as_bytes(), b'"') as char;
    assert_eq!(guess("a,b,c\n1,2,3\n"), ',');
    assert_eq!(guess("a;b;c\n1;2,5;3\n4;5,5;6\n"), ';');
    assert_eq!(guess("a\tb\n1\t2\n"), '\t');
    assert_eq!(guess("a|b|c\n1|2|3\n"), '|');
    // A comma inside quotes doesn't count
    assert_eq!(guess("a;b\n\"x,y,z\";2\n\"p,q\";3\n"), ';');
    // Nothing to go by
    assert_eq!(guess("single\ncolumn\n"), ',');
    assert_eq!(guess(""), ',');
}

#[test]
fn reads_types_the_cheap_check_knows() {
    assert_eq!(classify("integer"), Class::Int);
    assert_eq!(classify("bigint unsigned"), Class::Int);
    assert_eq!(classify("int(11)"), Class::Int);
    assert_eq!(classify("numeric(12,2)"), Class::Number);
    assert_eq!(classify("double precision"), Class::Number);
    assert_eq!(classify("character varying(20)"), Class::Text(Some(20)));
    assert_eq!(classify("varchar(20)"), Class::Text(Some(20)));
    assert_eq!(classify("nvarchar(max)"), Class::Text(None));
    assert_eq!(classify("text"), Class::Text(None));
    assert_eq!(classify("timestamp with time zone"), Class::Other);
    assert!(is_whole("-12") && is_whole(" 7 ") && !is_whole("1.5") && !is_whole(""));
    assert!(
        parses_as_float("1e5")
            && parses_as_float("-0.5")
            && !parses_as_float("1,5")
            && !parses_as_float("NaN")
    );
}

#[test]
fn matches_columns_by_name_without_guessing_twice() {
    let columns: Vec<ImportColumn> = [
        ("id", None),
        ("First Name", None),
        ("first_name2", None),
        ("created", Some("computed")),
    ]
    .iter()
    .map(|(name, generated)| ImportColumn {
        name: (*name).to_owned(),
        type_name: "text".into(),
        nullable: true,
        has_default: false,
        generated: generated.map(str::to_owned),
    })
    .collect();
    let file = |names: &[&str]| names.iter().map(|n| (*n).to_owned()).collect::<Vec<_>>();
    let got = auto_match(
        &file(&["ID", " first name ", "created", "other"]),
        true,
        &columns,
    );
    assert_eq!(
        got,
        [
            Some("id".to_owned()),
            Some("First Name".to_owned()),
            None,
            None
        ]
    );
    // The same table column is given to one file column only
    let got = auto_match(&file(&["id", "ID"]), true, &columns);
    assert_eq!(got, [Some("id".to_owned()), None]);
    // No header: by position, when the counts agree (the computed column is never offered)
    let got = auto_match(
        &file(&["Column 1", "Column 2", "Column 3"]),
        false,
        &columns,
    );
    assert_eq!(got.len(), 3);
    assert_eq!(got[2].as_deref(), Some("first_name2"));
    assert_eq!(auto_match(&file(&["a"]), false, &columns), [None]);
}

#[test]
fn encodes_copy_rows_with_null_and_empty_apart() {
    let mut out = Vec::new();
    let rows = vec![
        vec![Some("a\"b".to_owned()), None, Some(String::new())],
        vec![Some("x,\ny".to_owned()), Some("é".to_owned()), None],
    ];
    encode_copy(&rows, &mut out);
    assert_eq!(
        String::from_utf8(out).unwrap(),
        "\"a\"\"b\",,\"\"\n\"x,\ny\",\"é\",\n"
    );
}

#[test]
fn builds_inserts_with_each_engines_placeholders() {
    let plan = Plan {
        table: "\"s\".\"t\"".into(),
        schema: "s".into(),
        name: "t".into(),
        cols: ["a", "b"]
            .iter()
            .map(|n| Col {
                name: (*n).to_owned(),
                quoted: format!("\"{n}\""),
                class: Class::Other,
                not_null: false,
            })
            .collect(),
        source: vec![0, 1],
        width: 2,
        check: true,
    };
    assert_eq!(
        insert_sql(&plan, 2, false),
        "INSERT INTO \"s\".\"t\" (\"a\", \"b\") VALUES (?,?),(?,?)"
    );
    assert_eq!(
        insert_sql(&plan, 2, true),
        "INSERT INTO \"s\".\"t\" (\"a\", \"b\") VALUES (@P1,@P2),(@P3,@P4)"
    );
}

#[test]
fn reads_where_a_database_error_points() {
    assert_eq!(
        copy_context("COPY t, line 3, column qty: \"abc\""),
        (Some(3), Some("qty".to_owned()))
    );
    assert_eq!(copy_context("COPY t, line 12"), (Some(12), None));
    assert_eq!(
        column_in("null value in column \"qty\" violates"),
        Some("qty".to_owned())
    );
    assert_eq!(
        column_in("Data too long for column 'name' at row 1"),
        Some("name".to_owned())
    );
    assert_eq!(column_in("duplicate key"), None);
}

#[test]
fn the_audit_text_never_holds_a_value() {
    let failure = Failure::new(
        "database_rejected",
        ErrorCode::QueryFailed,
        "Key (email)=(a@b.c) exists",
    )
    .at(4021, Some("email".into()));
    assert_eq!(failure.audit(), "database_rejected, line 4021");
    assert!(failure.text().starts_with("Line 4021, column “email”"));
    assert_eq!(Failure::stopped().audit(), "stopped");
}

// ---- Parser properties ------------------------------------------------------------------------

fn cell_text() -> impl Strategy<Value = String> {
    // Marks, quotes, line breaks, spaces and a few non-ASCII characters
    proptest::string::string_regex("[a-z0-9 ,;\"\\n\\r\\t|é€😀]{0,12}").unwrap()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(300))]

    /// What the `csv` crate writes, this reads back unchanged, whatever the separator.
    #[test]
    fn reads_what_csv_writes(
        table in proptest::collection::vec(proptest::collection::vec(cell_text(), 1..5), 1..8),
        delimiter in prop::sample::select(vec![b',', b';', b'\t', b'|']),
        crlf in any::<bool>(),
    ) {
        // csv writes a blank-looking row (one empty cell) as `""`; make rows full-width
        let width = table.iter().map(Vec::len).max().unwrap();
        let table: Vec<Vec<String>> = table
            .into_iter()
            .map(|mut row| { row.resize(width, String::new()); row })
            .collect();
        let mut writer = csv::WriterBuilder::new()
            .delimiter(delimiter)
            .terminator(if crlf { csv::Terminator::CRLF } else { csv::Terminator::Any(b'\n') })
            .from_writer(Vec::new());
        for row in &table {
            writer.write_record(row).unwrap();
        }
        let bytes = writer.into_inner().unwrap();
        let syntax = Syntax { delimiter, ..COMMA };
        let got = records(&bytes, encoding_rs::UTF_8, syntax).unwrap();
        let read: Vec<Vec<String>> = got
            .iter()
            .map(|(_, row)| row.iter().map(|(t, _)| t.clone()).collect())
            .collect();
        prop_assert_eq!(read, table);
    }

    /// Any bytes at all: an error or records, never a panic, and the lines only go up.
    #[test]
    fn never_panics_on_anything(bytes in proptest::collection::vec(any::<u8>(), 0..400)) {
        for encoding in [encoding_rs::UTF_8, encoding_rs::WINDOWS_1252, encoding_rs::UTF_16LE] {
            if let Ok(got) = records(&bytes, encoding, COMMA) {
                prop_assert!(got.windows(2).all(|w| w[0].0 < w[1].0));
            }
        }
    }

    /// The cheap check agrees with Rust's own idea of a whole number.
    #[test]
    fn whole_numbers_are_whole(n in any::<i64>(), pad in "[ ]{0,2}") {
        let text = format!("{pad}{n}{pad}");
        prop_assert!(is_whole(&text));
    }
}

// ---- A real database: SQLite ------------------------------------------------------------------

static COUNTER: AtomicUsize = AtomicUsize::new(0);

fn folder(name: &str) -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let folder = std::env::temp_dir().join(format!(
        "qlueprint-import-{name}-{}-{n}",
        std::process::id()
    ));
    fs::create_dir_all(&folder).unwrap();
    folder
}

async fn sqlite(folder: &Path) -> SqlitePool {
    let pool = SqlitePoolOptions::new()
        .max_connections(2)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(folder.join("db.sqlite"))
                .create_if_missing(true),
        )
        .await
        .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE items (
            id INTEGER NOT NULL PRIMARY KEY,
            name TEXT NOT NULL,
            note TEXT,
            amount DECIMAL(12,2),
            doubled INTEGER GENERATED ALWAYS AS (id * 2) VIRTUAL
         )",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool
}

fn format(header: bool) -> ImportFormat {
    ImportFormat {
        delimiter: ",".into(),
        quote: "\"".into(),
        backslash_escape: false,
        encoding: "utf-8".into(),
        header,
        null: NullRule {
            kind: NullKind::Empty,
            text: String::new(),
        },
    }
}

fn target(schema: &str, table: &str) -> ImportTarget {
    ImportTarget {
        id: String::new(),
        database: None,
        schema: schema.into(),
        table: table.into(),
    }
}

fn mapping(names: &[&str]) -> Vec<Option<String>> {
    names
        .iter()
        .map(|n| (!n.is_empty()).then(|| (*n).to_owned()))
        .collect()
}

/// Imports `csv` into the SQLite table `items`, as `import_run` would.
async fn import_items(
    pool: &SqlitePool,
    folder: &Path,
    csv: &str,
    format: ImportFormat,
    names: &[&str],
    dry_run: bool,
    token: &CancellationToken,
) -> Result<u64, Failure> {
    let path = folder.join("in.csv");
    fs::write(&path, csv).unwrap();
    let pool = Pool::Sqlite(pool.clone());
    let table = details(pool.clone(), "main", "items").await.unwrap();
    let plan = Arc::new(make_plan(
        Dialect::Sqlite,
        &target("main", "items"),
        &table,
        &mapping(names),
    )?);
    let job = Job {
        plan,
        path,
        format,
        dry_run,
    };
    write::run(pool, &job, token, &|_, _| {}).await
}

async fn count(pool: &SqlitePool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM items")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn imports_quotes_nulls_and_big_numbers() {
    let folder = folder("ok");
    let pool = sqlite(&folder).await;
    let csv = "id,name,note,amount\r\n9007199254740993,\"Ann \"\"A\"\"\",,12345678901.25\r\n2,Bob,\"\",\r\n3,\"multi\nline\",NULL,0.10\r\n";
    let rows = import_items(
        &pool,
        &folder,
        csv,
        format(true),
        &["id", "name", "note", "amount"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(rows, 3);
    let got: Vec<(i64, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT id, name, note, CAST(amount AS TEXT) FROM items ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(got[0], (2, "Bob".into(), Some(String::new()), None));
    assert_eq!(
        got[1],
        (
            3,
            "multi\nline".into(),
            Some("NULL".into()),
            Some("0.1".into())
        )
    );
    assert_eq!(got[2].0, 9_007_199_254_740_993);
    assert_eq!(got[2].1, "Ann \"A\"");
    assert_eq!(got[2].2, None);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn the_word_null_can_be_null() {
    let folder = folder("nullword");
    let pool = sqlite(&folder).await;
    let mut f = format(false);
    f.null = NullRule {
        kind: NullKind::Word,
        text: String::new(),
    };
    import_items(
        &pool,
        &folder,
        "1,a,null,\n2,b,\"NULL\",\n",
        f,
        &["id", "name", "note", "amount"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let notes: Vec<Option<String>> = sqlx::query_scalar("SELECT note FROM items ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    // Unquoted null is NULL; a quoted "NULL" is the text; an empty cell is now an empty string
    assert_eq!(notes, [None, Some("NULL".to_owned())]);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn skips_columns_and_leaves_the_rest_to_the_database() {
    let folder = folder("skip");
    let pool = sqlite(&folder).await;
    // The middle file column is skipped; note and amount take their defaults (NULL)
    import_items(
        &pool,
        &folder,
        "id,junk,name\n1,x,a\n2,y,b\n",
        format(true),
        &["id", "", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(count(&pool).await, 2);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn refuses_a_mapping_that_cant_work() {
    let folder = folder("plan");
    let pool = sqlite(&folder).await;
    let token = CancellationToken::new();
    let run = |names: &'static [&'static str]| {
        let (pool, folder, token) = (pool.clone(), folder.clone(), token.clone());
        async move { import_items(&pool, &folder, "1,2\n", format(false), names, false, &token).await }
    };
    // NOT NULL name without a default left unmapped
    let err = run(&["id", ""]).await.unwrap_err();
    assert!(
        err.message.contains("name needs a value"),
        "{}",
        err.message
    );
    // The generated column is flagged, so it can't be matched
    let err = run(&["id", "doubled"]).await.unwrap_err();
    assert!(
        err.message.contains("filled in by the database"),
        "{}",
        err.message
    );
    // The same column twice, one that isn't there, nothing at all
    assert!(
        run(&["id", "id"])
            .await
            .unwrap_err()
            .message
            .contains("Two file columns")
    );
    assert!(
        run(&["id", "nope"])
            .await
            .unwrap_err()
            .message
            .contains("no column nope")
    );
    assert!(
        run(&["", ""])
            .await
            .unwrap_err()
            .message
            .contains("at least one")
    );
    assert_eq!(count(&pool).await, 0);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn one_bad_row_leaves_the_table_as_it_was() {
    let folder = folder("rollback");
    let pool = sqlite(&folder).await;
    // A thousand good rows (several batches' worth) and a duplicate key on line 701
    let mut csv = String::from("id,name\n");
    for i in 1..=1000 {
        csv.push_str(&format!("{},n{i}\n", if i == 700 { 5 } else { i }));
    }
    let err = import_items(
        &pool,
        &folder,
        &csv,
        format(true),
        &["id", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, "database_rejected");
    assert_eq!(err.line, Some(701), "{}", err.text());
    assert_eq!(count(&pool).await, 0, "rolled back");
    // The connection still works for the next import
    let rows = import_items(
        &pool,
        &folder,
        "id,name\n1,a\n",
        format(true),
        &["id", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(rows, 1);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn names_the_line_and_column_of_a_bad_cell_and_a_ragged_row() {
    let folder = folder("bad");
    let pool = sqlite(&folder).await;
    // NOT NULL name left empty: an empty string for a text column, so this one is fine
    import_items(
        &pool,
        &folder,
        "id,name\n1,\n",
        format(true),
        &["id", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(count(&pool).await, 1);
    let err = import_items(
        &pool,
        &folder,
        "id,name\n2,a\n3\n",
        format(true),
        &["id", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!((err.code, err.line), ("bad_value", Some(3)));
    assert!(err.message.contains("1 cells"), "{}", err.message);
    assert_eq!(count(&pool).await, 1);
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn a_dry_run_writes_then_rolls_back() {
    let folder = folder("dry");
    let pool = sqlite(&folder).await;
    let rows = import_items(
        &pool,
        &folder,
        "id,name\n1,a\n2,b\n",
        format(true),
        &["id", "name"],
        true,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(rows, 2);
    assert_eq!(count(&pool).await, 0);
    // The database's verdict: a bad row is found without writing anything
    let err = import_items(
        &pool,
        &folder,
        "id,name\n1,a\n1,b\n",
        format(true),
        &["id", "name"],
        true,
        &CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(err.line, Some(3));
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn stopping_before_the_commit_writes_nothing() {
    let folder = folder("stop");
    let pool = sqlite(&folder).await;
    let token = CancellationToken::new();
    token.cancel();
    let err = import_items(
        &pool,
        &folder,
        "id,name\n1,a\n",
        format(true),
        &["id", "name"],
        false,
        &token,
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, "stopped");
    assert_eq!(count(&pool).await, 0);
    // Stopped halfway through a big file
    let mut csv = String::from("id,name\n");
    for i in 1..=200_000 {
        csv.push_str(&format!("{i},name {i}\n"));
    }
    let token = CancellationToken::new();
    let stopper = token.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        stopper.cancel();
    });
    let result = import_items(
        &pool,
        &folder,
        &csv,
        format(true),
        &["id", "name"],
        false,
        &token,
    )
    .await;
    match result {
        Err(err) => {
            assert_eq!(err.code, "stopped");
            assert_eq!(count(&pool).await, 0);
        }
        // A fast machine finished before the stop: all of it, then
        Ok(rows) => assert_eq!(count(&pool).await, i64::try_from(rows).unwrap()),
    }
    fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn previews_a_file_and_guesses_the_header() {
    let folder = folder("inspect");
    let path = folder.join("in.csv");
    let names = vec!["id".to_owned(), "name".to_owned()];
    fs::write(&path, "\u{feff}ID;Name\r\n1;\"A;b\"\r\n2;\r\n3\r\n").unwrap();
    let got = inspect_file(&path, ImportHint::default(), &names).unwrap();
    assert_eq!(got.format.delimiter, ";");
    assert_eq!(got.format.encoding, "UTF-8");
    assert!(got.format.header && got.encoding_certain);
    assert_eq!(got.file_columns, ["ID", "Name"]);
    assert_eq!(got.first_rows.len(), 3);
    assert_eq!(
        got.first_rows[0].cells,
        [Some("1".to_owned()), Some("A;b".to_owned())]
    );
    // An empty cell is NULL in the preview, as it would be sent
    assert_eq!(got.first_rows[1].cells, [Some("2".to_owned()), None]);
    assert_eq!(got.ragged_rows, 1);
    assert_eq!(got.first_rows[1].line, 3);
    // Without matching names, numbers under text still read as a header; all numbers don't
    fs::write(&path, "1,2\n3,4\n").unwrap();
    assert!(
        !inspect_file(&path, ImportHint::default(), &names)
            .unwrap()
            .format
            .header
    );
    fs::write(&path, "x,y\n3,4\n").unwrap();
    let got = inspect_file(&path, ImportHint::default(), &names).unwrap();
    assert!(got.format.header);
    // The user's word wins
    let hint = ImportHint {
        header: Some(false),
        delimiter: Some(";".into()),
        ..ImportHint::default()
    };
    let got = inspect_file(&path, hint, &names).unwrap();
    assert_eq!(got.file_columns, ["Column 1"]);
    // An encoding that doesn't fit is said so
    fs::write(&path, b"a\n\xFF\n").unwrap();
    let hint = ImportHint {
        encoding: Some("utf-8".into()),
        ..ImportHint::default()
    };
    assert!(inspect_file(&path, hint, &names).is_err());
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn flags_certain_problems_only() {
    let folder = folder("check");
    let path = folder.join("in.csv");
    fs::write(&path, "1,a,x,1.5\n2.5,b,,abc\nq,c,y,2\n").unwrap();
    let col = |name: &str, class: Class, not_null: bool| Col {
        name: name.to_owned(),
        quoted: name.to_owned(),
        class,
        not_null,
    };
    let plan = Arc::new(Plan {
        table: "t".into(),
        schema: "s".into(),
        name: "t".into(),
        cols: vec![
            col("id", Class::Int, true),
            col("name", Class::Text(Some(1)), true),
            col("note", Class::Other, true),
            col("amount", Class::Number, false),
        ],
        source: vec![0, 1, 2, 3],
        width: 4,
        check: true,
    });
    let checked = check_file(&path, &format(false), plan).unwrap();
    assert_eq!(checked.rows, 3);
    let got: Vec<(u64, &str, bool)> = checked
        .problems
        .iter()
        .map(|p| (p.line, p.column.as_deref().unwrap_or(""), p.blocking))
        .collect();
    // 2.5 in an integer column only warns; the empty NOT NULL non-text cell, abc and q block
    assert_eq!(
        got,
        [
            (2, "id", false),
            (2, "note", true),
            (2, "amount", true),
            (3, "id", true)
        ]
    );
    assert_eq!(checked.blocking_total, 3);
    fs::remove_dir_all(folder).unwrap();
}

// ---- Containers: `QLUEPRINT_EXPORT_ENGINE` is `pg`, `mysql`, `mariadb` or `mssql` -------------------
//
// QLUEPRINT_PG_URL=postgres://postgres:pw@localhost:55432/postgres
// QLUEPRINT_MYSQL_URL=mysql://root:pw@localhost:53306/mysql
// QLUEPRINT_MSSQL_PORT=51433 QLUEPRINT_MSSQL_PASSWORD=pw
// QLUEPRINT_EXPORT_ENGINE=pg cargo test import -- --ignored --test-threads=1

async fn engine() -> (Pool, Dialect, &'static str) {
    match std::env::var("QLUEPRINT_EXPORT_ENGINE")
        .unwrap_or_default()
        .as_str()
    {
        "pg" => {
            let url = std::env::var("QLUEPRINT_PG_URL").expect("QLUEPRINT_PG_URL");
            (
                Pool::Postgres(sqlx::PgPool::connect(&url).await.unwrap()),
                Dialect::Postgres,
                "public",
            )
        }
        "mysql" | "mariadb" => {
            let url = std::env::var("QLUEPRINT_MYSQL_URL").expect("QLUEPRINT_MYSQL_URL");
            let pool = sqlx::MySqlPool::connect(&url).await.unwrap();
            let schema: String = sqlx::query_scalar("SELECT DATABASE()")
                .fetch_one(&pool)
                .await
                .unwrap();
            (
                Pool::Mysql(pool),
                Dialect::Mysql,
                Box::leak(schema.into_boxed_str()),
            )
        }
        "mssql" => {
            let (server, secret) = crate::mssql::test_server();
            let (pool, _) = crate::mssql::MssqlPool::open(&server, secret, None)
                .await
                .unwrap();
            (Pool::Mssql(pool), Dialect::Mssql, "dbo")
        }
        other => panic!("QLUEPRINT_EXPORT_ENGINE is pg, mysql, mariadb or mssql, not {other:?}"),
    }
}

/// Runs a statement the way the user would: on a fresh connection of the pool.
async fn sql(pool: &Pool, statement: &str) {
    match pool {
        Pool::Postgres(p) => drop(
            sqlx::raw_sql(AssertSqlSafe(statement.to_owned()))
                .execute(p)
                .await
                .unwrap(),
        ),
        Pool::Mysql(p) => drop(
            sqlx::raw_sql(AssertSqlSafe(statement.to_owned()))
                .execute(p)
                .await
                .unwrap(),
        ),
        Pool::Mssql(p) => {
            crate::mssql::catalog(p, statement, &[]).await.unwrap();
        }
        Pool::Sqlite(_) => unreachable!(),
    }
}

async fn rows_in(pool: &Pool, table: &str) -> i64 {
    let statement = format!("SELECT COUNT(*) FROM {table}");
    match pool {
        Pool::Postgres(p) => sqlx::query_scalar(AssertSqlSafe(statement))
            .fetch_one(p)
            .await
            .unwrap(),
        Pool::Mysql(p) => sqlx::query_scalar(AssertSqlSafe(statement))
            .fetch_one(p)
            .await
            .unwrap(),
        Pool::Mssql(p) => crate::mssql::catalog_rows(p, &statement, &[])
            .await
            .unwrap()[0][0]
            .clone()
            .unwrap()
            .parse()
            .unwrap(),
        Pool::Sqlite(_) => unreachable!(),
    }
}

async fn import_into(
    pool: &Pool,
    engine: Dialect,
    schema: &str,
    table: &str,
    csv_path: &Path,
    format: ImportFormat,
    names: &[&str],
    dry_run: bool,
    token: &CancellationToken,
) -> Result<u64, Failure> {
    let details = details(pool.clone(), schema, table).await.unwrap();
    let plan = Arc::new(make_plan(
        engine,
        &target(schema, table),
        &details,
        &mapping(names),
    )?);
    let job = Job {
        plan,
        path: csv_path.to_owned(),
        format,
        dry_run,
    };
    write::run(pool.clone(), &job, token, &|_, _| {}).await
}

#[tokio::test]
#[ignore]
async fn imports_into_the_engine() {
    let (pool, engine, schema) = engine().await;
    let folder = folder("engine");
    let table = format!("qp_import_{}", std::process::id());
    let full = match engine {
        Dialect::Postgres | Dialect::Sqlite => format!("\"{schema}\".\"{table}\""),
        Dialect::Mysql => format!("`{schema}`.`{table}`"),
        Dialect::Mssql => format!("[{schema}].[{table}]"),
    };
    sql(&pool, &format!("DROP TABLE IF EXISTS {full}")).await;
    sql(
        &pool,
        &format!(
            "CREATE TABLE {full} (id INT NOT NULL PRIMARY KEY, name VARCHAR(20) NOT NULL, note VARCHAR(100) NULL, amount DECIMAL(12,2) NULL, big BIGINT NULL)"
        ),
    )
    .await;
    let names = ["id", "name", "note", "amount", "big"];
    let path = folder.join("in.csv");
    let run = |csv: &str, dry: bool| {
        fs::write(&path, csv).unwrap();
        let (pool, path) = (pool.clone(), path.clone());
        // As many names as the file has columns
        let width = csv.lines().next().unwrap().split(',').count();
        async move {
            import_into(
                &pool,
                engine,
                schema,
                &table_name(),
                &path,
                format(true),
                &names[..width],
                dry,
                &CancellationToken::new(),
            )
            .await
        }
    };
    fn table_name() -> String {
        format!("qp_import_{}", std::process::id())
    }
    // Quotes, an empty string, NULL, a newline in a cell, accents, a big integer, a decimal
    let good = "id,name,note,amount,big\r\n1,\"Ann \"\"A\"\"\",,12345.50,9007199254740993\r\n2,Zoë,\"\",0.10,\r\n3,\"two\nlines\",x,,-1\r\n";
    assert_eq!(run(good, false).await.unwrap(), 3);
    assert_eq!(rows_in(&pool, &full).await, 3);
    // A too-long value on line 4 rolls everything back and names its line and column
    let bad = "id,name,note,amount,big\n10,a,,,\n11,b,,,\n12,this name is far too long for it,,,\n13,d,,,\n";
    let err = run(bad, false).await.unwrap_err();
    assert!(
        err.line == Some(4) || err.line.is_none() && err.code == "bad_value",
        "{err:?}"
    );
    assert_eq!(rows_in(&pool, &full).await, 3, "rolled back");
    // A duplicate key on line 3 of a file the cheap check passes: the database finds the line
    let dup = "id,name,note,amount,big\n20,a,,,\n1,b,,,\n21,c,,,\n";
    let err = run(dup, false).await.unwrap_err();
    assert_eq!(err.line, Some(3), "{err:?}");
    assert_eq!(err.code, "database_rejected");
    assert_eq!(rows_in(&pool, &full).await, 3, "rolled back");
    // A dry run writes and undoes
    assert_eq!(run("id,name\n30,a\n31,b\n", true).await.unwrap(), 2);
    assert_eq!(rows_in(&pool, &full).await, 3);
    // The values came through exactly
    if let Pool::Postgres(p) = &pool {
        let big: Option<i64> = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT big FROM {full} WHERE id = 1"
        )))
        .fetch_one(p)
        .await
        .unwrap();
        assert_eq!(big, Some(9_007_199_254_740_993));
    }
    sql(&pool, &format!("DROP TABLE {full}")).await;
    fs::remove_dir_all(folder).unwrap();
}

/// `QLUEPRINT_IMPORT_ROWS` rows (default 1,000,000) into the engine, with the process's peak
/// memory sampled all along: it must stay flat whatever the file's size.
#[tokio::test]
#[ignore]
async fn imports_a_million_rows_in_flat_memory() {
    let rows: u64 = std::env::var("QLUEPRINT_IMPORT_ROWS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(1_000_000);
    let (pool, engine, schema) = engine().await;
    let folder = folder("million");
    let table = format!("qp_million_{}", std::process::id());
    let full = match engine {
        Dialect::Postgres | Dialect::Sqlite => format!("\"{schema}\".\"{table}\""),
        Dialect::Mysql => format!("`{schema}`.`{table}`"),
        Dialect::Mssql => format!("[{schema}].[{table}]"),
    };
    sql(&pool, &format!("DROP TABLE IF EXISTS {full}")).await;
    sql(&pool, &format!("CREATE TABLE {full} (id BIGINT NOT NULL PRIMARY KEY, t VARCHAR(100) NOT NULL, n DECIMAL(12,2) NULL)")).await;
    let path = folder.join("big.csv");
    {
        use std::io::Write;
        let mut file = std::io::BufWriter::new(fs::File::create(&path).unwrap());
        writeln!(file, "id,t,n").unwrap();
        for i in 1..=rows {
            writeln!(
                file,
                "{i},\"row text, to give it some width {i}\",{}.25",
                i % 1000
            )
            .unwrap();
        }
    }
    let baseline = rss_kb();
    let peak = Arc::new(AtomicU64::new(baseline));
    let sampler = {
        let peak = peak.clone();
        tokio::spawn(async move {
            loop {
                peak.fetch_max(rss_kb(), Ordering::Relaxed);
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
    };
    let started = Instant::now();
    let done = import_into(
        &pool,
        engine,
        schema,
        &table,
        &path,
        format(true),
        &["id", "t", "n"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    sampler.abort();
    let grew_mb = (peak.load(Ordering::Relaxed) - baseline) / 1024;
    println!(
        "{done} rows, {} MB file, {:?}, memory grew {grew_mb} MB",
        fs::metadata(&path).unwrap().len() / 1_000_000,
        started.elapsed()
    );
    assert_eq!(done, rows);
    assert_eq!(rows_in(&pool, &full).await, i64::try_from(rows).unwrap());
    assert!(grew_mb < 150, "memory grew {grew_mb} MB");
    sql(&pool, &format!("DROP TABLE {full}")).await;
    fs::remove_dir_all(folder).unwrap();
}

/// This process's resident memory in KiB, from `ps`.
fn rss_kb() -> u64 {
    let out = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse()
        .unwrap_or(0)
}

fn full_name(engine: Dialect, schema: &str, table: &str) -> String {
    match engine {
        Dialect::Postgres | Dialect::Sqlite => format!("\"{schema}\".\"{table}\""),
        Dialect::Mysql => format!("`{schema}`.`{table}`"),
        Dialect::Mssql => format!("[{schema}].[{table}]"),
    }
}

/// Identity and generated columns are flagged, and can't be mapped; MySQL refuses a table that
/// can't roll back.
#[tokio::test]
#[ignore]
async fn flags_generated_columns_and_refuses_what_cant_roll_back() {
    let (pool, engine, schema) = engine().await;
    let folder = folder("generated");
    let table = format!("qp_generated_{}", std::process::id());
    let full = full_name(engine, schema, &table);
    sql(&pool, &format!("DROP TABLE IF EXISTS {full}")).await;
    let ddl = match engine {
        Dialect::Postgres => {
            "id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name VARCHAR(20), calc INT GENERATED ALWAYS AS (id * 2) STORED"
        }
        Dialect::Mysql => {
            "id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20), calc INT AS (CHAR_LENGTH(name)) VIRTUAL"
        }
        Dialect::Mssql => {
            "id INT IDENTITY(1,1) PRIMARY KEY, name VARCHAR(20), calc AS (id * 2), stamp ROWVERSION"
        }
        Dialect::Sqlite => unreachable!(),
    };
    sql(&pool, &format!("CREATE TABLE {full} ({ddl})")).await;
    let got = details(pool.clone(), schema, &table).await.unwrap();
    let flags: Vec<(&str, Option<&str>)> = got
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c.generated.as_deref()))
        .collect();
    assert_eq!(flags[0], ("id", Some("identity")));
    assert_eq!(flags[1], ("name", None));
    assert_eq!(flags[2], ("calc", Some("computed")));
    let path = folder.join("in.csv");
    fs::write(&path, "id,name\n1,a\n").unwrap();
    let err = import_into(
        &pool,
        engine,
        schema,
        &table,
        &path,
        format(true),
        &["id", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert!(
        err.message.contains("filled in by the database"),
        "{}",
        err.message
    );
    // Skipping the generated columns works, and the database numbers the rows
    let rows = import_into(
        &pool,
        engine,
        schema,
        &table,
        &path,
        format(true),
        &["", "name"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(rows, 1);
    sql(&pool, &format!("DROP TABLE {full}")).await;
    if engine == Dialect::Mysql {
        sql(
            &pool,
            &format!("CREATE TABLE {full} (id INT, name VARCHAR(20)) ENGINE=MyISAM"),
        )
        .await;
        let err = import_into(
            &pool,
            engine,
            schema,
            &table,
            &path,
            format(true),
            &["id", "name"],
            false,
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "not_transactional");
        sql(&pool, &format!("DROP TABLE {full}")).await;
    }
    fs::remove_dir_all(folder).unwrap();
}

/// Stop in the middle of a big file: it ends soon, as stopped, and the table stays empty.
#[tokio::test]
#[ignore]
async fn stops_an_import_midway() {
    let (pool, engine, schema) = engine().await;
    let folder = folder("stopping");
    let table = format!("qp_stopping_{}", std::process::id());
    let full = full_name(engine, schema, &table);
    sql(&pool, &format!("DROP TABLE IF EXISTS {full}")).await;
    sql(
        &pool,
        &format!("CREATE TABLE {full} (id BIGINT NOT NULL PRIMARY KEY, t VARCHAR(100) NOT NULL)"),
    )
    .await;
    let path = folder.join("big.csv");
    {
        use std::io::Write;
        let mut file = std::io::BufWriter::new(fs::File::create(&path).unwrap());
        writeln!(file, "id,t").unwrap();
        for i in 1..=1_000_000u64 {
            writeln!(file, "{i},row text to give it some width {i}").unwrap();
        }
    }
    let token = CancellationToken::new();
    let stopper = token.clone();
    let started = Instant::now();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(700)).await;
        stopper.cancel();
    });
    let err = import_into(
        &pool,
        engine,
        schema,
        &table,
        &path,
        format(true),
        &["id", "t"],
        false,
        &token,
    )
    .await
    .unwrap_err();
    println!("stopped after {:?}", started.elapsed());
    assert_eq!(err.code, "stopped", "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(8));
    assert_eq!(rows_in(&pool, &full).await, 0);
    // And the pool still works
    fs::write(&path, "id,t\n1,a\n").unwrap();
    let rows = import_into(
        &pool,
        engine,
        schema,
        &table,
        &path,
        format(true),
        &["id", "t"],
        false,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(rows, 1);
    sql(&pool, &format!("DROP TABLE {full}")).await;
    fs::remove_dir_all(folder).unwrap();
}
