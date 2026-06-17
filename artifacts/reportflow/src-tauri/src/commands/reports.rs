use crate::models::*;
use crate::AppState;
use chrono::Utc;
use rusqlite::params;
use tauri::State;

fn row_to_report(row: &rusqlite::Row) -> rusqlite::Result<Report> {
    Ok(Report {
        id: row.get(0)?,
        patient_name: row.get(1)?,
        patient_id: row.get(2)?,
        modality: row.get(3)?,
        study_type: row.get(4)?,
        study_date: row.get(5)?,
        status: row.get(6)?,
        template_id: row.get(7)?,
        raw_dictation: row.get(8)?,
        clinical_history: row.get(9)?,
        findings: row.get(10)?,
        impression: row.get(11)?,
        structured_content: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn row_to_report_summary(row: &rusqlite::Row) -> rusqlite::Result<ReportSummary> {
    Ok(ReportSummary {
        id: row.get(0)?,
        patient_name: row.get(1)?,
        patient_id: row.get(2)?,
        modality: row.get(3)?,
        study_type: row.get(4)?,
        study_date: row.get(5)?,
        status: row.get(6)?,
        template_id: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

#[tauri::command]
pub fn get_reports(state: State<'_, AppState>) -> Result<Vec<ReportSummary>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "SELECT id, patient_name, patient_id, modality, study_type, study_date, status,
             template_id, created_at, updated_at FROM reports ORDER BY created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_report_summary)
        .map_err(|e| e.to_string())?;
    rows.map(|r| r.map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()
}

#[tauri::command]
pub fn get_report(id: i64, state: State<'_, AppState>) -> Result<Report, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.query_row(
        "SELECT id, patient_name, patient_id, modality, study_type, study_date, status,
         template_id, raw_dictation, clinical_history, findings, impression, structured_content,
         created_at, updated_at FROM reports WHERE id = ?1",
        params![id],
        row_to_report,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_report(
    input: CreateReportInput,
    state: State<'_, AppState>,
) -> Result<Report, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    // Template skeleton is NOT stored in structured_content — it is only applied
    // visually in the workspace editor. This prevents the workspace from thinking
    // the report is already structured (which would allow finalizing without AI).
    db.execute(
        "INSERT INTO reports (patient_name, patient_id, modality, study_type, study_date,
         status, template_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?7, ?7)",
        params![
            input.patient_name,
            input.patient_id,
            input.modality,
            input.study_type,
            input.study_date,
            input.template_id,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    let id = db.last_insert_rowid();
    drop(db);

    get_report(id, state)
}

#[tauri::command]
pub fn update_report(
    id: i64,
    input: UpdateReportInput,
    state: State<'_, AppState>,
) -> Result<Report, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    // Build a single dynamic UPDATE with only the fields that changed
    let mut sets: Vec<String> = Vec::new();
    let mut param_values: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if let Some(v) = &input.raw_dictation {
        sets.push("raw_dictation = ?".to_string());
        param_values.push(Box::new(v.clone()));
    }
    if let Some(v) = &input.clinical_history {
        sets.push("clinical_history = ?".to_string());
        param_values.push(Box::new(v.clone()));
    }
    if let Some(v) = &input.findings {
        sets.push("findings = ?".to_string());
        param_values.push(Box::new(v.clone()));
    }
    if let Some(v) = &input.impression {
        sets.push("impression = ?".to_string());
        param_values.push(Box::new(v.clone()));
    }
    if let Some(v) = &input.structured_content {
        sets.push("structured_content = ?".to_string());
        param_values.push(Box::new(v.clone()));
    }
    if let Some(v) = &input.status {
        sets.push("status = ?".to_string());
        param_values.push(Box::new(v.clone()));
    }
    if let Some(v) = &input.template_id {
        sets.push("template_id = ?".to_string());
        param_values.push(Box::new(*v));
    }

    if !sets.is_empty() {
        sets.push("updated_at = ?".to_string());
        param_values.push(Box::new(now));

        let sql = format!(
            "UPDATE reports SET {} WHERE id = ?",
            sets.join(", ")
        );
        param_values.push(Box::new(id));

        let params_refs: Vec<&dyn rusqlite::types::ToSql> =
            param_values.iter().map(|p| p.as_ref()).collect();

        db.execute(&sql, params_refs.as_slice())
            .map_err(|e| e.to_string())?;
    }

    drop(db);
    get_report(id, state)
}

#[tauri::command]
pub fn delete_report(id: i64, state: State<'_, AppState>) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.execute("DELETE FROM reports WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn finalize_report(id: i64, state: State<'_, AppState>) -> Result<Report, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    db.execute(
        "UPDATE reports SET status = 'finalized', updated_at = ?1 WHERE id = ?2",
        params![now, id],
    )
    .map_err(|e| e.to_string())?;
    drop(db);
    get_report(id, state)
}

#[tauri::command]
pub fn get_report_stats(state: State<'_, AppState>) -> Result<ReportStats, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let total: i64 = db
        .query_row("SELECT COUNT(*) FROM reports", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let finalized: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM reports WHERE status = 'finalized'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(ReportStats {
        total,
        finalized,
        draft: total - finalized,
    })
}
