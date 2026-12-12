use super::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

pub(super) fn list<T: serde::de::DeserializeOwned>(db: &Connection, table: &str) -> Result<Vec<T>> {
    // Table names are internal constants, never IPC data.
    let mut stmt = db
        .prepare(&format!("SELECT data FROM {table} ORDER BY rowid"))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.map(|row| {
        serde_json::from_str(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string())
    })
    .collect()
}
/// Inserts or replaces the JSON row `id` of `table`.
pub(super) fn put<T: Serialize>(db: &Connection, table: &str, id: &str, value: &T) -> Result<()> {
    // Table names are internal constants, never IPC data.
    db.execute(
        &format!("INSERT INTO {table}(id,data) VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data"),
        params![id, serde_json::to_string(value).map_err(|e| e.to_string())?],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
pub(super) fn get<T: serde::de::DeserializeOwned>(
    db: &Connection,
    table: &str,
    id: &str,
) -> Result<Option<T>> {
    let data: Option<String> = db
        .query_row(
            &format!("SELECT data FROM {table} WHERE id=?1"),
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    data.map(|data| serde_json::from_str(&data).map_err(|e| e.to_string()))
        .transpose()
}
pub(super) fn capacity(db: &Connection, table: &str, limit: i64) -> Result<()> {
    let count: i64 = db
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count >= limit {
        return Err(format!("[Session/entryLimit] {limit}"));
    }
    Ok(())
}
