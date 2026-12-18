use super::{
    claim_images, comment_row, issue_team, new_id, sql, touch, trimmed, KanbanComment, Result,
    EMPTY_COMMENT_MESSAGE,
};
use rusqlite::Connection;

pub(crate) fn create_comment(db: &Connection, issue_id: &str, body: &str) -> Result<KanbanComment> {
    let body = trimmed(Some(body)).ok_or(EMPTY_COMMENT_MESSAGE)?;
    issue_team(db, issue_id)?;
    let comment_id = new_id(db)?;
    db.execute(
        "INSERT INTO kanban_comments(id, issue_id, body, created_at) VALUES (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
        [&comment_id, issue_id, body],
    )
    .map_err(sql)?;
    touch(db, issue_id)?;
    claim_images(db, issue_id, body)?;
    comment(db, &comment_id)
}

/// Deleting a comment already gone succeeds: the user wanted it removed. `false`: nothing deleted.
pub(crate) fn delete_comment(db: &Connection, issue_id: &str, comment_id: &str) -> Result<bool> {
    issue_team(db, issue_id)?;
    let deleted = db
        .execute(
            "DELETE FROM kanban_comments WHERE id=?1 AND issue_id=?2",
            [comment_id, issue_id],
        )
        .map_err(sql)?;
    if deleted > 0 {
        touch(db, issue_id)?;
    }
    Ok(deleted > 0)
}

fn comment(db: &Connection, comment_id: &str) -> Result<KanbanComment> {
    db.query_row(
        "SELECT id, body, created_at FROM kanban_comments WHERE id=?1",
        [comment_id],
        comment_row,
    )
    .map_err(sql)
}
