use crate::models::*;
use crate::AppState;
use rusqlite::params;
use tauri::State;

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<Settings, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    // Ensure the row exists so a fresh DB never returns "no rows"
    db.execute(
        "INSERT OR IGNORE INTO settings (id, default_model) VALUES (1, 'meta-llama/llama-3.3-70b-instruct:free')",
        [],
    )
    .map_err(|e| e.to_string())?;
    db.query_row(
        "SELECT id, clinic_name, radiologist_name, radiologist_credentials,
         openrouter_api_key, default_model FROM settings WHERE id = 1",
        [],
        |row| {
            Ok(Settings {
                id: row.get(0)?,
                clinic_name: row.get(1)?,
                radiologist_name: row.get(2)?,
                radiologist_credentials: row.get(3)?,
                openrouter_api_key: row.get(4)?,
                default_model: row.get(5)?,
            })
        },
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_settings(
    input: UpdateSettingsInput,
    state: State<'_, AppState>,
) -> Result<Settings, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    // Guarantee the settings row exists before updating
    db.execute(
        "INSERT OR IGNORE INTO settings (id, default_model) VALUES (1, 'meta-llama/llama-3.3-70b-instruct:free')",
        [],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "UPDATE settings SET
            clinic_name             = COALESCE(?1, clinic_name),
            radiologist_name        = COALESCE(?2, radiologist_name),
            radiologist_credentials = COALESCE(?3, radiologist_credentials),
            openrouter_api_key      = COALESCE(?4, openrouter_api_key),
            default_model           = COALESCE(?5, default_model)
         WHERE id = 1",
        params![
            input.clinic_name,
            input.radiologist_name,
            input.radiologist_credentials,
            input.openrouter_api_key,
            input.default_model,
        ],
    )
    .map_err(|e| e.to_string())?;
    drop(db);
    get_settings(state)
}
