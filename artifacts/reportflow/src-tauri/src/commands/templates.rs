use crate::models::*;
use crate::AppState;
use chrono::Utc;
use rusqlite::params;
use tauri::State;

fn row_to_template(row: &rusqlite::Row) -> rusqlite::Result<Template> {
    Ok(Template {
        id: row.get(0)?,
        name: row.get(1)?,
        modality: row.get(2)?,
        description: row.get(3)?,
        blocks: row.get(4)?,
        is_system: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
    })
}

#[tauri::command]
pub fn get_templates(state: State<'_, AppState>) -> Result<Vec<Template>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "SELECT id, name, modality, description, blocks, is_system, created_at
             FROM templates ORDER BY is_system DESC, name ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_template)
        .map_err(|e| e.to_string())?;
    rows.map(|r| r.map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()
}

#[tauri::command]
pub fn get_template(id: i64, state: State<'_, AppState>) -> Result<Template, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.query_row(
        "SELECT id, name, modality, description, blocks, is_system, created_at
         FROM templates WHERE id = ?1",
        params![id],
        row_to_template,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_template(
    input: CreateTemplateInput,
    state: State<'_, AppState>,
) -> Result<Template, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    db.execute(
        "INSERT INTO templates (name, modality, description, blocks, is_system, created_at)
         VALUES (?1, ?2, ?3, ?4, 0, ?5)",
        params![
            input.name,
            input.modality,
            input.description,
            input.blocks,
            now
        ],
    )
    .map_err(|e| e.to_string())?;
    let id = db.last_insert_rowid();
    drop(db);
    get_template(id, state)
}

#[tauri::command]
pub fn update_template(
    id: i64,
    input: UpdateTemplateInput,
    state: State<'_, AppState>,
) -> Result<Template, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    // Prevent editing system templates
    let is_system: i64 = db
        .query_row(
            "SELECT is_system FROM templates WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if is_system != 0 {
        return Err("Cannot edit system templates".to_string());
    }
    db.execute(
        "UPDATE templates SET
            name        = COALESCE(?1, name),
            modality    = COALESCE(?2, modality),
            description = COALESCE(?3, description),
            blocks      = COALESCE(?4, blocks)
         WHERE id = ?5",
        params![input.name, input.modality, input.description, input.blocks, id],
    )
    .map_err(|e| e.to_string())?;
    drop(db);
    get_template(id, state)
}

#[tauri::command]
pub fn delete_template(id: i64, state: State<'_, AppState>) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let is_system: i64 = db
        .query_row(
            "SELECT is_system FROM templates WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if is_system != 0 {
        return Err("Cannot delete system templates".to_string());
    }
    db.execute("DELETE FROM templates WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}
