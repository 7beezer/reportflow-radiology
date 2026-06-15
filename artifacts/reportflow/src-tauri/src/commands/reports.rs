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

#[tauri::command]
pub fn get_reports(state: State<'_, AppState>) -> Result<Vec<Report>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(
            "SELECT id, patient_name, patient_id, modality, study_type, study_date, status,
             template_id, raw_dictation, clinical_history, findings, impression, structured_content,
             created_at, updated_at FROM reports ORDER BY created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_report)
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

    // If template provided, pre-populate structured content from template blocks
    let structured = if let Some(tid) = input.template_id {
        let tmpl: Option<Template> = db
            .query_row(
                "SELECT id, name, modality, description, blocks, is_system, created_at FROM templates WHERE id = ?1",
                params![tid],
                |row| {
                    Ok(Template {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        modality: row.get(2)?,
                        description: row.get(3)?,
                        blocks: row.get(4)?,
                        is_system: row.get::<_, i64>(5)? != 0,
                        created_at: row.get(6)?,
                    })
                },
            )
            .ok();
        tmpl.map(|t| generate_template_content(&t))
    } else {
        None
    };

    db.execute(
        "INSERT INTO reports (patient_name, patient_id, modality, study_type, study_date,
         status, template_id, structured_content, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'draft', ?6, ?7, ?8, ?8)",
        params![
            input.patient_name,
            input.patient_id,
            input.modality,
            input.study_type,
            input.study_date,
            input.template_id,
            structured,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    let id = db.last_insert_rowid();
    drop(db);

    get_report(id, state)
}

fn generate_template_content(template: &Template) -> String {
    let parsed: serde_json::Value =
        serde_json::from_str(&template.blocks).unwrap_or(serde_json::Value::Null);

    let mut html = String::new();

    // V2 format: {version:2, sections:[{label, subsections:[{label}]}]}
    if parsed.get("version").and_then(|v| v.as_u64()) == Some(2) {
        if let Some(sections) = parsed.get("sections").and_then(|s| s.as_array()) {
            for section in sections {
                if let Some(label) = section.get("label").and_then(|v| v.as_str()) {
                    html.push_str(&format!("<h2>{}</h2><p></p>", label));
                    if let Some(subs) = section.get("subsections").and_then(|v| v.as_array()) {
                        for sub in subs {
                            if let Some(s) = sub.get("label").and_then(|v| v.as_str()) {
                                html.push_str(&format!("<h3>{}</h3><p></p>", s));
                            }
                        }
                    }
                }
            }
        }
    } else if let Some(blocks) = parsed.as_array() {
        // Legacy format: [{heading, subheadings:[str]}]
        for block in blocks {
            if let Some(heading) = block.get("heading").and_then(|v| v.as_str()) {
                html.push_str(&format!("<h2>{}</h2><p></p>", heading));
                if let Some(subs) = block.get("subheadings").and_then(|v| v.as_array()) {
                    for sub in subs {
                        if let Some(s) = sub.as_str() {
                            html.push_str(&format!("<h3>{}</h3><p></p>", s));
                        }
                    }
                }
            }
        }
    }

    if html.is_empty() {
        html = "<h2>Clinical History</h2><p></p><h2>Findings</h2><p></p><h2>Impression</h2><p></p>"
            .to_string();
    }
    html
}

#[tauri::command]
pub fn update_report(
    id: i64,
    input: UpdateReportInput,
    state: State<'_, AppState>,
) -> Result<Report, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();

    if let Some(v) = &input.raw_dictation {
        db.execute(
            "UPDATE reports SET raw_dictation = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(v) = &input.clinical_history {
        db.execute(
            "UPDATE reports SET clinical_history = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(v) = &input.findings {
        db.execute(
            "UPDATE reports SET findings = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(v) = &input.impression {
        db.execute(
            "UPDATE reports SET impression = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(v) = &input.structured_content {
        db.execute(
            "UPDATE reports SET structured_content = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(v) = &input.status {
        db.execute(
            "UPDATE reports SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(v) = &input.template_id {
        db.execute(
            "UPDATE reports SET template_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![v, now, id],
        )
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
