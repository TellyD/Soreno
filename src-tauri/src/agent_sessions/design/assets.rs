use crate::agent_sessions::Result;
use crate::project_files::media::valid_image_signature;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use soreno_cli::message::DESIGN_ASSET_LIMIT;
use std::collections::BTreeSet;

const PREFIX: &str = "soreno-asset:";

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS design_assets (hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS design_board_assets (board_id TEXT NOT NULL REFERENCES design_boards(id) ON DELETE CASCADE, hash TEXT NOT NULL REFERENCES design_assets(hash), PRIMARY KEY (board_id, hash));
        CREATE INDEX IF NOT EXISTS design_board_assets_hash ON design_board_assets(hash);
        CREATE TRIGGER IF NOT EXISTS design_board_assets_release AFTER DELETE ON design_board_assets
        WHEN NOT EXISTS (SELECT 1 FROM design_board_assets WHERE hash = OLD.hash)
        BEGIN DELETE FROM design_assets WHERE hash = OLD.hash; END;",
    )
    .map_err(|error| error.to_string())
}

fn svg_root(text: &str) -> bool {
    let mut rest = text.trim_start_matches('\u{feff}').trim_start();
    loop {
        let end = if rest
            .strip_prefix("<?xml")
            .is_some_and(|tail| tail.starts_with(char::is_whitespace))
        {
            "?>"
        } else if rest.starts_with("<!--") {
            "-->"
        } else if rest.starts_with("<!DOCTYPE svg") {
            ">"
        } else {
            return rest.strip_prefix("<svg").is_some_and(|tail| {
                tail.starts_with(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
                    && tail.contains('>')
            });
        };
        let Some((_, tail)) = rest.split_once(end) else {
            return false;
        };
        rest = tail.trim_start();
    }
}

fn mime_type(extension: &str, bytes: &[u8]) -> Option<&'static str> {
    let mime = match extension {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => return None,
    };
    let valid = match mime {
        "image/svg+xml" => std::str::from_utf8(bytes).is_ok_and(svg_root),
        "font/woff2" => bytes.starts_with(b"wOF2"),
        "font/woff" => bytes.starts_with(b"wOFF"),
        "font/ttf" => bytes.starts_with(b"\0\x01\0\0") || bytes.starts_with(b"true"),
        "font/otf" => bytes.starts_with(b"OTTO"),
        _ => valid_image_signature(mime, bytes),
    };
    valid.then_some(mime)
}

/// Distinct bytes one board may hold, so unused imports cannot grow without end.
const BOARD_LIMIT: i64 = 1 << 30;
/// How an attribute value or CSS `url()` delimits a URL, raw or escaped.
const QUOTES: [&str; 5] = ["\"", "'", "&quot;", "&#39;", "&apos;"];
/// How a script string delimits a URL: script text decodes no entity.
const SCRIPT_QUOTES: [&str; 3] = ["\"", "'", "`"];
/// The elements whose content is code, not shown text.
const RAW: [&str; 2] = ["script", "style"];

#[derive(Clone, Copy, Default)]
struct Position {
    tag: bool,
    raw: Option<&'static str>,
    lex: Lex,
    sink: bool,
}

#[derive(Clone, Copy, Default)]
enum Lex {
    #[default]
    Code,
    Str {
        quote: u8,
        escaped: bool,
        src_start: bool,
    },
    Line,
    Block {
        star: bool,
    },
}

/// A URL the page loads, which the media endpoint must serve.
#[derive(Clone, Copy)]
enum Url {
    /// An attribute value or a script string, closed by its raw quote or, unquoted, by a blank
    /// or `>`; a `srcset` list also ends a candidate at a blank or a comma.
    Value {
        quote: Option<&'static str>,
        list: bool,
    },
    /// A CSS `url()`, closed by its quote, raw or escaped, or, unquoted, by `)`.
    Css(Option<&'static str>),
}

/// An asset checked and hashed outside the database lock.
pub(super) struct Asset<'a> {
    mime: &'static str,
    hash: String,
    bytes: &'a [u8],
}

pub(super) fn prepare<'a>(extension: Option<&str>, bytes: &'a [u8]) -> Result<Asset<'a>> {
    if bytes.len() > DESIGN_ASSET_LIMIT {
        return Err(format!(
            "Design asset exceeds {} MiB",
            DESIGN_ASSET_LIMIT / 1024 / 1024
        ));
    }
    let mime = match extension {
        Some(extension) => mime_type(&extension.to_ascii_lowercase(), bytes).ok_or_else(|| {
            format!("Unsupported design asset: expected png, jpg, jpeg, gif, webp, avif, svg, woff2, woff, ttf or otf matching its contents (got .{extension})")
        })?,
        // Image CDNs negotiate formats independently of the URL and its suffix.
        // Web SVG is refused: exports return asset bytes outside the CSP and an SVG can carry scripts.
        // shortcut: a corrupt file with a valid signature can still fail to render; add bounded decoding if seen on real boards.
        None => ["png", "jpg", "gif", "webp", "avif"]
            .into_iter()
            .find_map(|ext| mime_type(ext, bytes))
            .ok_or("Expected a direct image URL (PNG, JPEG, GIF, WebP or AVIF; SVG only with --file).")?,
    };
    Ok(Asset {
        mime,
        hash: format!("{:x}", Sha256::digest(bytes)),
        bytes,
    })
}

pub(super) fn import(db: &Connection, board_id: &str, asset: &Asset) -> Result<String> {
    import_within(db, board_id, asset, BOARD_LIMIT)
}

fn import_within(db: &Connection, board_id: &str, asset: &Asset, limit: i64) -> Result<String> {
    if !linked(db, board_id, &asset.hash)? {
        ensure_room(db, board_id, asset.bytes.len() as i64, limit)?;
        db.execute(
            "INSERT OR IGNORE INTO design_assets (hash, mime, bytes) VALUES (?1, ?2, ?3)",
            params![asset.hash, asset.mime, asset.bytes],
        )
        .and_then(|_| {
            db.execute(
                "INSERT INTO design_board_assets (board_id, hash) VALUES (?1, ?2)",
                params![board_id, asset.hash],
            )
        })
        .map_err(|error| error.to_string())?;
    }
    Ok(format!("{PREFIX}{}", asset.hash))
}

fn linked(db: &Connection, board_id: &str, hash: &str) -> Result<bool> {
    db.prepare_cached("SELECT 1 FROM design_board_assets WHERE board_id = ?1 AND hash = ?2")
        .and_then(|mut statement| statement.exists(params![board_id, hash]))
        .map_err(|error| error.to_string())
}

/// Refuses `added` bytes past the board's limit; a board already over it keeps its assets.
fn ensure_room(db: &Connection, board_id: &str, added: i64, limit: i64) -> Result<()> {
    // `length()` of a BLOB column reads the record header, not the BLOB.
    let held: i64 = db
        .query_row(
            "SELECT COALESCE(SUM(length(a.bytes)), 0) FROM design_board_assets b
            JOIN design_assets a ON a.hash = b.hash WHERE b.board_id = ?1",
            [board_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if held + added > limit {
        return Err(format!(
            "This board's design assets would exceed {} MiB: reuse the assets already imported",
            limit >> 20
        ));
    }
    Ok(())
}

fn hash_at(rest: &str) -> Option<&str> {
    rest.get(..64).filter(|hash| {
        hash.bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// The hashes the renderer rewrites in `html`: every `soreno-asset:` followed by a hash, even in
/// shown text. Restoring, copying and exporting rely on these alone, so a stored frame stays
/// usable whatever the syntax rules of new writes become.
pub(super) fn hashes(html: &str) -> BTreeSet<&str> {
    html.match_indices(PREFIX)
        .filter_map(|(start, _)| hash_at(&html[start + PREFIX.len()..]))
        .collect()
}

/// Refuses a new write whose loaded URL the renderer would miss; a placeholder in text or shown
/// code is a mere mention.
fn check_urls(html: &str) -> Result<()> {
    // Each prefix only looks at the text since the previous one, so the pass stays linear.
    let (mut cursor, mut position, mut list) = (0, Position::default(), None);
    for (start, _) in html.match_indices(PREFIX) {
        let segment = &html[cursor..start];
        cursor = start + PREFIX.len();
        position = advance(segment, position);
        // shortcut: mixed srcsets starting with a non-asset can hide a malformed later candidate; track the full attribute if mixed sources become common.
        let list_quote = list.filter(|quote| !segment.contains(quote));
        let rest = &html[cursor..];
        let hash = hash_at(rest);
        let url = url(segment, position, list_quote);
        list = match url {
            Some(Url::Value { quote, list: true }) => quote,
            _ => None,
        };
        if url.is_some_and(|url| hash.is_none() || !url_end(&rest[64..], url)) {
            let shown: String = rest.chars().take(72).collect();
            return Err(format!("Invalid design asset reference: {PREFIX}{shown}"));
        }
    }
    Ok(())
}

fn is_blank(c: char) -> bool {
    c.is_ascii_whitespace()
}

fn ends_with_ignore_case(text: &str, suffix: &str) -> bool {
    text.len() >= suffix.len()
        && text.as_bytes()[text.len() - suffix.len()..].eq_ignore_ascii_case(suffix.as_bytes())
}

// shortcut: a quoted `>` can end a tag early; handle quoted delimiters if malformed URLs get missed in practice.
fn advance(segment: &str, mut position: Position) -> Position {
    let bytes = segment.as_bytes();
    let named = |index: usize, name: &str| {
        bytes
            .get(index..index + name.len())
            .is_some_and(|word| word.eq_ignore_ascii_case(name.as_bytes()))
            && bytes
                .get(index + name.len())
                .is_some_and(|byte| byte.is_ascii_whitespace() || matches!(byte, b'>' | b'/'))
    };
    for (index, &byte) in bytes.iter().enumerate() {
        match (byte, position.raw) {
            // A closing tag ends raw text even inside a script string.
            (b'<', Some(name)) if bytes.get(index + 1) == Some(&b'/') && named(index + 2, name) => {
                position = Position {
                    tag: true,
                    ..Position::default()
                };
            }
            (_, Some("script")) if !position.tag => lex(&bytes[..index], byte, &mut position),
            (b'>', _) => position.tag = false,
            (b'<', None) if bytes.get(index + 1).is_some_and(u8::is_ascii_alphabetic) => {
                position = Position {
                    tag: true,
                    raw: RAW.into_iter().find(|name| named(index + 1, name)),
                    ..Position::default()
                };
            }
            _ => {}
        }
    }
    position
}

// shortcut: comments before a URL, comparisons, regex or nested templates can fool assignment detection; tokenize JS if common.
fn lex(code: &[u8], byte: u8, position: &mut Position) {
    position.lex = match (position.lex, byte) {
        (Lex::Code, b'"' | b'\'' | b'`') => Lex::Str {
            quote: byte,
            escaped: false,
            src_start: code
                .trim_ascii_end()
                .strip_suffix(b"=")
                .is_some_and(|lhs| lhs.trim_ascii_end().ends_with(b".src")),
        },
        (Lex::Code, b'=' | b'(') => {
            let lhs = code.trim_ascii_end();
            let target = lhs.strip_suffix(b"+").unwrap_or(lhs).trim_ascii_end();
            position.sink |= target.ends_with(b".innerHTML")
                || target.ends_with(b".outerHTML")
                || target.ends_with(b".insertAdjacentHTML");
            Lex::Code
        }
        (Lex::Code, b';') => {
            position.sink = false;
            Lex::Code
        }
        (Lex::Code, b'/') if code.ends_with(b"/") => Lex::Line,
        (Lex::Code, b'*') if code.ends_with(b"/") => Lex::Block { star: false },
        (
            Lex::Str {
                quote,
                escaped: false,
                ..
            },
            _,
        ) if byte == quote => Lex::Code,
        (
            Lex::Str {
                quote,
                escaped,
                src_start,
            },
            _,
        ) => Lex::Str {
            quote,
            escaped: !escaped && byte == b'\\',
            src_start: src_start && byte.is_ascii_whitespace(),
        },
        (Lex::Line, b'\n' | b'\r') => Lex::Code,
        (Lex::Block { star: true }, b'/') => Lex::Code,
        (Lex::Block { .. }, _) => Lex::Block { star: byte == b'*' },
        (lex, _) => lex,
    };
}

/// The URL a prefix starts, if the page loads it: an attribute naming a source, a `srcset`
/// candidate, a CSS `url()` in a tag or a `style` element, or a script string. `before` is the
/// text since the previous prefix only, so each prefix costs its own segment.
fn url(before: &str, position: Position, list: Option<&'static str>) -> Option<Url> {
    let script = !position.tag && position.raw == Some("script");
    // Script code and comments only mention a reference; strings may load it.
    if !position.tag && position.raw.is_none() || script && !matches!(position.lex, Lex::Str { .. })
    {
        return None;
    }
    let open = before.trim_end_matches(is_blank);
    if list.is_some() && open.ends_with(',') {
        return Some(Url::Value {
            quote: list,
            list: true,
        });
    }
    let quotes: &[&'static str] = if script { &SCRIPT_QUOTES } else { &QUOTES };
    let quote = quotes.iter().copied().find(|quote| open.ends_with(quote));
    let open = quote.map_or(open, |quote| {
        open[..open.len() - quote.len()].trim_end_matches(is_blank)
    });
    // shortcut: a `url()` in any attribute counts as CSS; tell the `style` attribute apart if a text attribute shows CSS.
    if ends_with_ignore_case(open, "url(") {
        Some(Url::Css(quote))
    } else if script {
        if matches!(
            position.lex,
            Lex::Str {
                src_start: true,
                ..
            }
        ) {
            Some(Url::Value { quote, list: false })
        } else if position.sink {
            // shortcut: source-like text in HTML strings counts as markup until `;`; parse tags if prototypes display code.
            attribute(open, quote)
        } else {
            None
        }
    } else if position.tag && quote.is_none_or(|quote| quote.len() == 1) {
        // An escaped quote after `=` is shown markup, not an attribute value.
        attribute(open, quote)
    } else {
        None
    }
}

fn attribute(open: &str, quote: Option<&'static str>) -> Option<Url> {
    let name = open.strip_suffix('=')?.trim_end_matches(is_blank);
    let name = name.split_ascii_whitespace().next_back()?;
    let list = ends_with_ignore_case(name, "srcset");
    // Text attributes like `alt` or `title` only mention a reference.
    let source = list
        || ends_with_ignore_case(name, "src")
        || ends_with_ignore_case(name, "href")
        || ["poster", "data", "background", "action", "formaction"]
            .iter()
            .any(|source| name.eq_ignore_ascii_case(source));
    source.then_some(Url::Value { quote, list })
}

// The media endpoint serves a bare hash: a path suffix or query would miss it, a fragment does not.
fn url_end(tail: &str, url: Url) -> bool {
    if tail.is_empty() || tail.starts_with('#') {
        return true;
    }
    let closed = |end: &str| tail.trim_start_matches(is_blank).starts_with(end);
    match url {
        Url::Value { quote: None, .. } => tail.starts_with(|c: char| is_blank(c) || c == '>'),
        Url::Value {
            quote: Some(quote),
            list: false,
        } => closed(quote),
        Url::Value {
            quote: Some(quote),
            list: true,
        } => {
            tail.starts_with(is_blank)
                || tail.starts_with(quote)
                || tail
                    .strip_prefix(',')
                    .is_some_and(|rest| rest.starts_with(is_blank) || rest.starts_with(quote))
        }
        Url::Css(quote) => closed(quote.unwrap_or(")")),
    }
}

/// Checks a new write: well-formed URLs, all owned by the board.
pub(super) fn validate(db: &Connection, board_id: &str, html: &str) -> Result<()> {
    check_urls(html)?;
    owned(db, board_id, html)
}

/// Refuses a hash the board does not hold, without judging the syntax of a stored frame.
pub(super) fn owned(db: &Connection, board_id: &str, html: &str) -> Result<()> {
    for hash in hashes(html) {
        if !linked(db, board_id, hash)? {
            return Err(format!(
                "Unknown design asset {PREFIX}{hash}: import it with `soreno design frame asset --file <file>`"
            ));
        }
    }
    Ok(())
}

pub(super) fn copy(db: &Connection, source: &str, destination: &str, html: &str) -> Result<()> {
    copy_within(db, source, destination, html, BOARD_LIMIT)
}

fn copy_within(
    db: &Connection,
    source: &str,
    destination: &str,
    html: &str,
    limit: i64,
) -> Result<()> {
    let mut size = db
        .prepare_cached(
            "SELECT length(a.bytes) FROM design_board_assets b JOIN design_assets a ON a.hash = b.hash
            WHERE b.board_id = ?1 AND b.hash = ?2",
        )
        .map_err(|error| error.to_string())?;
    let mut added = 0;
    let mut missing = Vec::new();
    for hash in hashes(html) {
        if linked(db, destination, hash)? {
            continue;
        }
        added += size
            .query_row(params![source, hash], |row| row.get::<_, i64>(0))
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("Missing asset in the source board: {PREFIX}{hash}"))?;
        missing.push(hash);
    }
    if missing.is_empty() {
        return Ok(());
    }
    ensure_room(db, destination, added, limit)?;
    let mut insert = db
        .prepare_cached("INSERT INTO design_board_assets (board_id, hash) VALUES (?1, ?2)")
        .map_err(|error| error.to_string())?;
    for hash in missing {
        insert
            .execute(params![destination, hash])
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub(super) fn load(db: &Connection, board_id: &str, hash: &str) -> Result<(String, Vec<u8>)> {
    db.query_row(
        "SELECT a.mime, a.bytes FROM design_board_assets b JOIN design_assets a ON a.hash = b.hash
        WHERE b.board_id = ?1 AND b.hash = ?2",
        params![board_id, hash],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|error| error.to_string())?
    .ok_or_else(|| format!("Design asset not found: {hash}"))
}

#[cfg(test)]
#[path = "assets_tests.rs"]
mod tests;
