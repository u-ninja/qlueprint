//! Reading a CSV file one record at a time, in flat memory (docs/plans/csv-import.md §1).
//!
//! Two layers. `Decoded` turns the file's bytes (UTF-8, UTF-16, a legacy code page) into UTF-8,
//! strictly: a byte that isn't valid is an error, never a silent U+FFFD. `Reader` splits that
//! into records and fields. It is written here rather than taken from the `csv` crate because
//! import needs two things that crate hides: whether a cell was quoted (`""` is an empty string,
//! an empty cell is NULL), and a cap on the size of one record.

use std::io::{self, Read};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use encoding_rs::{Decoder, DecoderResult, Encoding, UTF_8, WINDOWS_1252};

/// One record may be this large; a longer line is refused rather than held in memory.
pub(crate) const MAX_RECORD: usize = 16 * 1024 * 1024;
/// A record may have this many cells: a file of nothing but separators is refused too.
pub(crate) const MAX_CELLS: usize = 16_384;
const CHUNK: usize = 64 * 1024;
/// How much of the file is looked at to guess its encoding and separator.
pub(crate) const SAMPLE: usize = 1024 * 1024;

#[derive(Debug)]
pub(crate) enum ParseError {
    Io(io::Error),
    /// The bytes aren't valid in the file's encoding. `line` is where the reader had got to.
    Encoding {
        line: u64,
    },
    TooLong {
        line: u64,
    },
    Unterminated {
        line: u64,
    },
}

impl ParseError {
    pub(crate) fn line(&self) -> Option<u64> {
        match self {
            Self::Io(_) => None,
            Self::Encoding { line } | Self::TooLong { line } | Self::Unterminated { line } => {
                Some(*line)
            }
        }
    }

    pub(crate) fn message(&self, encoding: &str) -> String {
        match self {
            Self::Io(e) => format!("Couldn’t read the file: {e}."),
            Self::Encoding { .. } => format!(
                "The file isn’t valid {encoding}. Choose its encoding (Windows-1252 for most older Excel files)."
            ),
            Self::TooLong { .. } => format!(
                "A record is longer than {} MiB or has more than {} cells. Check the separator and quote settings.",
                MAX_RECORD / (1024 * 1024),
                MAX_CELLS
            ),
            Self::Unterminated { .. } => {
                "A quoted value is never closed. Check the quote setting.".to_owned()
            }
        }
    }
}

/// The encoding the first bytes point to, and whether that is certain (a byte order mark, or
/// text that is valid UTF-8). Anything else is guessed as Windows-1252, flagged uncertain.
pub(crate) fn sniff_encoding(sample: &[u8]) -> (&'static Encoding, bool) {
    if let Some((encoding, _)) = Encoding::for_bom(sample) {
        return (encoding, true);
    }
    match std::str::from_utf8(sample) {
        Ok(_) => (UTF_8, true),
        // The sample may stop in the middle of a character
        Err(e) if e.error_len().is_none() => (UTF_8, true),
        Err(_) => (WINDOWS_1252, false),
    }
}

/// The separator that splits the sample's lines into the same, non-zero number of cells most
/// often. Quoted text doesn't count. Comma wins ties, then semicolon, tab and bar.
pub(crate) fn sniff_delimiter(sample: &[u8], quote: u8) -> u8 {
    const CANDIDATES: &[u8; 4] = b",;\t|";
    let mut counts = [const { Vec::<u32>::new() }; 4];
    let mut current = [0u32; 4];
    let mut quoted = false;
    let mut lines = 0;
    let mut empty = true;
    for &b in sample {
        if b == quote {
            quoted = !quoted;
        }
        if quoted {
            empty = false;
            continue;
        }
        if b == b'\n' {
            if !empty {
                for (i, n) in current.iter().enumerate() {
                    counts[i].push(*n);
                }
                lines += 1;
            }
            current = [0; 4];
            empty = true;
            if lines == 200 {
                break;
            }
            continue;
        }
        empty = empty && b == b'\r';
        if let Some(i) = CANDIDATES.iter().position(|&c| c == b) {
            current[i] += 1;
        }
    }
    let mut best = (0usize, 0u32, b',');
    for (i, candidate) in CANDIDATES.iter().enumerate() {
        // The most common non-zero count, and how many lines have it
        let mut tally: Vec<(u32, usize)> = Vec::new();
        for &n in counts[i].iter().filter(|&&n| n > 0) {
            match tally.iter_mut().find(|(count, _)| *count == n) {
                Some(entry) => entry.1 += 1,
                None => tally.push((n, 1)),
            }
        }
        if let Some(&(per_line, lines)) = tally.iter().max_by_key(|&&(n, l)| (l, n))
            && (lines, per_line) > (best.0, best.1)
        {
            best = (lines, per_line, *candidate);
        }
    }
    best.2
}

/// Counts the bytes read from the file, so progress can say how far in it is.
pub(crate) struct Counting<R> {
    inner: R,
    pub(crate) count: Arc<AtomicU64>,
}

impl<R> Counting<R> {
    pub(crate) fn new(inner: R) -> Self {
        Self {
            inner,
            count: Arc::new(AtomicU64::new(0)),
        }
    }
}

impl<R: Read> Read for Counting<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.count.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// `src` as UTF-8. A byte order mark that matches the encoding is dropped.
pub(crate) struct Decoded<R> {
    src: R,
    decoder: Decoder,
    raw: Box<[u8]>,
    raw_pos: usize,
    raw_end: usize,
    out: Box<[u8]>,
    out_pos: usize,
    out_end: usize,
    eof: bool,
    finished: bool,
}

impl<R: Read> Decoded<R> {
    pub(crate) fn new(src: R, encoding: &'static Encoding) -> Self {
        Self {
            src,
            decoder: encoding.new_decoder_with_bom_removal(),
            raw: vec![0; CHUNK].into_boxed_slice(),
            raw_pos: 0,
            raw_end: 0,
            // Three bytes of UTF-8 at most come from each byte of a legacy code page
            out: vec![0; CHUNK * 3 + 16].into_boxed_slice(),
            out_pos: 0,
            out_end: 0,
            eof: false,
            finished: false,
        }
    }
}

impl<R: Read> Read for Decoded<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.out_pos < self.out_end {
                let n = buf.len().min(self.out_end - self.out_pos);
                buf[..n].copy_from_slice(&self.out[self.out_pos..self.out_pos + n]);
                self.out_pos += n;
                return Ok(n);
            }
            if self.finished {
                return Ok(0);
            }
            if self.raw_pos == self.raw_end && !self.eof {
                self.raw_end = self.src.read(&mut self.raw)?;
                self.raw_pos = 0;
                self.eof = self.raw_end == 0;
            }
            let (result, read, written) = self.decoder.decode_to_utf8_without_replacement(
                &self.raw[self.raw_pos..self.raw_end],
                &mut self.out,
                self.eof,
            );
            self.raw_pos += read;
            self.out_pos = 0;
            self.out_end = written;
            match result {
                DecoderResult::InputEmpty => self.finished = self.eof,
                DecoderResult::OutputFull => {}
                DecoderResult::Malformed(..) => {
                    return Err(io::Error::new(io::ErrorKind::InvalidData, "malformed"));
                }
            }
        }
    }
}

/// How a file is split into cells. Both marks are ASCII.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Syntax {
    pub(crate) delimiter: u8,
    pub(crate) quote: u8,
    /// A backslash before a quote inside quotes stands for the quote itself
    pub(crate) backslash: bool,
}

/// The cells of one record, reused from record to record.
#[derive(Default)]
pub(crate) struct Record {
    data: Vec<u8>,
    ends: Vec<usize>,
    quoted: Vec<bool>,
    /// The file line the record starts on, counted from 1
    pub(crate) line: u64,
}

impl Record {
    pub(crate) fn len(&self) -> usize {
        self.ends.len()
    }

    /// Cell `i`'s text, and whether it was quoted in the file.
    pub(crate) fn get(&self, i: usize) -> (&str, bool) {
        let start = if i == 0 { 0 } else { self.ends[i - 1] };
        // Cells split at ASCII marks in valid UTF-8, so each one is valid too
        let text = std::str::from_utf8(&self.data[start..self.ends[i]]).unwrap_or_default();
        (text, self.quoted[i])
    }

    fn clear(&mut self) {
        self.data.clear();
        self.ends.clear();
        self.quoted.clear();
    }

    fn end_field(&mut self, quoted: bool) {
        self.ends.push(self.data.len());
        self.quoted.push(quoted);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    FieldStart,
    Unquoted,
    Quoted,
    /// A quote seen inside quotes: the cell ends, or it was the first half of `""`
    QuoteInQuoted,
    /// A backslash seen inside quotes
    Escaped,
}

pub(crate) struct Reader<R> {
    src: R,
    syntax: Syntax,
    buf: Box<[u8]>,
    pos: usize,
    end: usize,
    eof: bool,
    /// The line of the next unread byte
    line: u64,
    /// The last record ended at a `\r`; a `\n` right after belongs to it
    skip_lf: bool,
}

impl<R: Read> Reader<R> {
    pub(crate) fn new(src: R, syntax: Syntax) -> Self {
        Self {
            src,
            syntax,
            buf: vec![0; CHUNK].into_boxed_slice(),
            pos: 0,
            end: 0,
            eof: false,
            line: 1,
            skip_lf: false,
        }
    }

    fn fail(&self, e: io::Error) -> ParseError {
        if e.kind() == io::ErrorKind::InvalidData {
            ParseError::Encoding { line: self.line }
        } else {
            ParseError::Io(e)
        }
    }

    fn next_byte(&mut self) -> Result<Option<u8>, ParseError> {
        if self.pos == self.end {
            if self.eof {
                return Ok(None);
            }
            self.end = loop {
                match self.src.read(&mut self.buf) {
                    Ok(n) => break n,
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                    Err(e) => return Err(self.fail(e)),
                }
            };
            self.pos = 0;
            if self.end == 0 {
                self.eof = true;
                return Ok(None);
            }
        }
        let b = self.buf[self.pos];
        self.pos += 1;
        Ok(Some(b))
    }

    /// Reads the next record into `rec`; false at the end of the file. Blank lines are skipped.
    pub(crate) fn read_record(&mut self, rec: &mut Record) -> Result<bool, ParseError> {
        rec.clear();
        rec.line = self.line;
        let Syntax {
            delimiter,
            quote,
            backslash,
        } = self.syntax;
        let mut state = State::FieldStart;
        let mut in_record = false;
        let mut quoted = false;
        loop {
            let Some(b) = self.next_byte()? else {
                if !in_record {
                    return Ok(false);
                }
                if state == State::Quoted || state == State::Escaped {
                    return Err(ParseError::Unterminated { line: rec.line });
                }
                rec.end_field(quoted);
                return Ok(true);
            };
            if self.skip_lf {
                self.skip_lf = false;
                if b == b'\n' {
                    // `rec.line` was set before this byte; the `\r` already counted the line
                    continue;
                }
            }
            let newline = b == b'\n' || b == b'\r';
            match state {
                State::FieldStart => {
                    if b == quote {
                        state = State::Quoted;
                        quoted = true;
                        in_record = true;
                    } else if b == delimiter {
                        rec.end_field(false);
                        in_record = true;
                    } else if newline {
                        self.line += 1;
                        self.skip_lf = b == b'\r';
                        if !in_record {
                            rec.line = self.line;
                            continue;
                        }
                        rec.end_field(false);
                        return Ok(true);
                    } else {
                        rec.data.push(b);
                        state = State::Unquoted;
                        in_record = true;
                    }
                }
                State::Unquoted => {
                    if b == delimiter {
                        rec.end_field(quoted);
                        state = State::FieldStart;
                        quoted = false;
                    } else if newline {
                        self.line += 1;
                        self.skip_lf = b == b'\r';
                        rec.end_field(quoted);
                        return Ok(true);
                    } else {
                        rec.data.push(b);
                    }
                }
                State::Quoted => {
                    if b == quote {
                        state = State::QuoteInQuoted;
                    } else if backslash && b == b'\\' {
                        state = State::Escaped;
                    } else {
                        if b == b'\n' {
                            self.line += 1;
                        }
                        rec.data.push(b);
                    }
                }
                State::Escaped => {
                    state = State::Quoted;
                    if b == quote {
                        rec.data.push(quote);
                    } else {
                        // Not an escape after all: the backslash is text, and `b` is read again
                        rec.data.push(b'\\');
                        self.pos -= 1;
                    }
                }
                State::QuoteInQuoted => {
                    if b == quote {
                        rec.data.push(quote);
                        state = State::Quoted;
                    } else if b == delimiter {
                        rec.end_field(true);
                        state = State::FieldStart;
                        quoted = false;
                    } else if newline {
                        self.line += 1;
                        self.skip_lf = b == b'\r';
                        rec.end_field(true);
                        return Ok(true);
                    } else {
                        // Text after the closing quote: kept, as most readers do
                        rec.data.push(b);
                        state = State::Unquoted;
                    }
                }
            }
            if rec.data.len() > MAX_RECORD || rec.ends.len() > MAX_CELLS {
                return Err(ParseError::TooLong { line: rec.line });
            }
        }
    }
}

/// Everything the reader needs for one file: the file's bytes, counted, then decoded.
pub(crate) type FileReader = Reader<Decoded<Counting<std::fs::File>>>;

/// Opens `path`; the counter says how many of the file's bytes have been read so far.
pub(crate) fn open(
    path: &std::path::Path,
    encoding: &'static Encoding,
    syntax: Syntax,
) -> io::Result<(FileReader, Arc<AtomicU64>)> {
    let counting = Counting::new(std::fs::File::open(path)?);
    let count = counting.count.clone();
    Ok((Reader::new(Decoded::new(counting, encoding), syntax), count))
}
