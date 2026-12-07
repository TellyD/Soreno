use super::{Result, FRAME_GAP, FRAME_NOT_FOUND};
use rusqlite::{params, Connection};

/// `frames` row by row, top to bottom then left to right, as `designReadingOrder` in the UI:
/// a frame starting above a row's first frame's middle joins that row. `rect`: x, y, height.
pub(super) fn reading_rows<T>(
    mut frames: Vec<T>,
    rect: impl Fn(&T) -> (f64, f64, f64),
) -> Vec<Vec<T>> {
    frames.sort_by(|a, b| rect(a).1.total_cmp(&rect(b).1));
    let mut rows: Vec<Vec<T>> = Vec::new();
    for frame in frames {
        match rows.last_mut() {
            Some(row) if rect(&frame).1 < rect(&row[0]).1 + rect(&row[0]).2 / 2.0 => {
                row.push(frame)
            }
            _ => rows.push(vec![frame]),
        }
    }
    for row in &mut rows {
        row.sort_by(|a, b| rect(a).0.total_cmp(&rect(b).0));
    }
    rows
}

struct Slot {
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn slot_rows(db: &Connection, board_id: &str, without: Option<&str>) -> Result<Vec<Vec<Slot>>> {
    let mut statement = db
        .prepare("SELECT id, x, y, width, height FROM design_frames WHERE board_id=?1 AND id IS NOT ?2 ORDER BY z, rowid")
        .map_err(|error| error.to_string())?;
    let slots = statement
        .query_map(params![board_id, without], |row| {
            Ok(Slot {
                id: row.get(0)?,
                x: row.get(1)?,
                y: row.get(2)?,
                width: row.get(3)?,
                height: row.get(4)?,
            })
        })
        .and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>())
        .map_err(|error| error.to_string())?;
    Ok(reading_rows(slots, |slot| (slot.x, slot.y, slot.height)))
}

fn shift(db: &Connection, board_id: &str, slots: &[Slot], dx: f64) -> Result<()> {
    for slot in slots {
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
    let find = |rows: &[Vec<Slot>], id: &str| {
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
