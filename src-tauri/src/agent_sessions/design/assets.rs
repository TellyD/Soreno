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

/// Refuses a new write where `soreno-asset:` is not followed by a hash, then the end or a delimiter.
// shortcut: a frame stored earlier with a malformed mention in its text fails its next put until the agent fixes it; tolerate text mentions if agents trip on it.
fn check_urls(html: &str) -> Result<()> {
    for (start, _) in html.match_indices(PREFIX) {
        let rest = &html[start + PREFIX.len()..];
        let ended = hash_at(rest).is_some_and(|_| {
            rest.as_bytes()
                .get(64)
                .is_none_or(|byte| byte.is_ascii_whitespace() || b"\"'`),><#&".contains(byte))
        });
        if !ended {
            let shown: String = rest.chars().take(72).collect();
            return Err(format!("Invalid design asset reference: {PREFIX}{shown}"));
        }
    }
    Ok(())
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

/// Grants `destination` the distinct `hashes` it lacks from `source`, all or none.
pub(super) fn copy<'a>(
    db: &Connection,
    source: &str,
    destination: &str,
    hashes: impl IntoIterator<Item = &'a str>,
) -> Result<()> {
    copy_within(db, source, destination, hashes, BOARD_LIMIT)
}

fn copy_within<'a>(
    db: &Connection,
    source: &str,
    destination: &str,
    hashes: impl IntoIterator<Item = &'a str>,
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
    for hash in hashes {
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
