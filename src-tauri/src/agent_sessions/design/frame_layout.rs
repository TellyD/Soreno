use super::{validate_geometry, Result, FRAME_GAP, FRAME_NOT_FOUND};
use rusqlite::{params, Connection};

/// `frames` row by row, top to bottom then left to right, as `designReadingOrder` in the UI:
/// a frame starting above a row's first frame's middle joins that row.
fn reading_rows(mut frames: Vec<FrameSummary>) -> Vec<Vec<FrameSummary>> {
    frames.sort_by(|a, b| a.y.total_cmp(&b.y));
    let mut rows: Vec<Vec<FrameSummary>> = Vec::new();
    for frame in frames {
        match rows.last_mut() {
            Some(row) if frame.y < row[0].y + row[0].height / 2.0 => row.push(frame),
            _ => rows.push(vec![frame]),
        }
    }
    for row in &mut rows {
        row.sort_by(|a, b| a.x.total_cmp(&b.x));
    }
    rows
}

pub(crate) struct FrameSummary {
    pub id: String,
    pub title: String,
    pub updated_at: String,
    x: f64,
    y: f64,
    pub width: f64,
    pub height: f64,
}

pub(super) fn ordered_frames(db: &Connection, board_id: &str) -> Result<Vec<FrameSummary>> {
    Ok(slot_rows(db, board_id, None)?
        .into_iter()
        .flatten()
        .collect())
}

fn slot_rows(
    db: &Connection,
    board_id: &str,
    without: Option<&str>,
) -> Result<Vec<Vec<FrameSummary>>> {
    let mut statement = db
        .prepare("SELECT id, x, y, width, height, title, updated_at FROM design_frames WHERE board_id=?1 AND id IS NOT ?2 ORDER BY z, rowid")
        .map_err(|error| error.to_string())?;
    let slots = statement
        .query_map(params![board_id, without], |row| {
            Ok(FrameSummary {
                title: row.get(5)?,
                updated_at: row.get(6)?,
                id: row.get(0)?,
                x: row.get(1)?,
                y: row.get(2)?,
                width: row.get(3)?,
                height: row.get(4)?,
            })
        })
        .and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>())
        .map_err(|error| error.to_string())?;
    Ok(reading_rows(slots))
}

fn shift(db: &Connection, board_id: &str, slots: &[FrameSummary], dx: f64) -> Result<()> {
    for slot in slots {
        validate_geometry(slot.x + dx, slot.y, slot.width, slot.height)?;
        db.execute(
            "UPDATE design_frames SET x=x+?3 WHERE board_id=?1 AND id=?2",
            params![board_id, slot.id, dx],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

// shortcut: rows regroup from current geometry, so frames whose tops differ by over half a height, or a height changed with `after` in one write, can end overlapping; keep the initial row membership if users hit it.
/// Moves the frame right after `anchor` in its row: the frames after it in its old row take its
/// place, those after the anchor move right when it does not fit. An unknown anchor keeps it.
pub(super) fn place_after(
    db: &Connection,
    board_id: &str,
    frame_id: &str,
    anchor: &str,
) -> Result<()> {
    let rows = slot_rows(db, board_id, None)?;
    let find = |rows: &[Vec<FrameSummary>], id: &str| {
        rows.iter()
            .enumerate()
            .find_map(|(row, slots)| Some((row, slots.iter().position(|slot| slot.id == id)?)))
    };
    if anchor == frame_id || find(&rows, anchor).is_none() {
        return Ok(());
    }
    let Some((row, index)) = find(&rows, frame_id) else {
        return Ok(());
    };
    let moved = &rows[row][index];
    let (x, width) = (moved.x, moved.width);
    if let Some(next) = rows[row].get(index + 1) {
        shift(db, board_id, &rows[row][index + 1..], x - next.x)?;
    }
    let rows = slot_rows(db, board_id, Some(frame_id))?;
    let (row, index) = find(&rows, anchor).ok_or(FRAME_NOT_FOUND)?;
    let anchor = &rows[row][index];
    let (x, y) = (anchor.x + anchor.width + FRAME_GAP, anchor.y);
    validate_geometry(x, y, width, moved.height)?;
    if let Some(next) = rows[row].get(index + 1) {
        let push = x + width + FRAME_GAP - next.x;
        if push > 0.0 {
            shift(db, board_id, &rows[row][index + 1..], push)?;
        }
    }
    db.execute(
        "UPDATE design_frames SET x=?3, y=?4 WHERE board_id=?1 AND id=?2",
        params![board_id, frame_id, x, y],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}
