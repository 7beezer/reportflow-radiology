use anyhow::Result;
use rusqlite::{Connection, params};
use std::path::PathBuf;

pub fn open(data_dir: &str) -> Result<Connection> {
    let dir = PathBuf::from(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("reportflow.db");
    let conn = Connection::open(&path)?;
    // WAL mode for better concurrency; no FK enforcement (app handles integrity)
    conn.execute_batch("PRAGMA journal_mode=WAL;")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<()> {
    // Create tables — templates first so FK reference in reports is valid if ever re-enabled
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS templates (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL,
            modality    TEXT NOT NULL,
            description TEXT,
            blocks      TEXT NOT NULL DEFAULT '[]',
            is_system   INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS reports (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_name      TEXT NOT NULL,
            patient_id        TEXT NOT NULL,
            modality          TEXT NOT NULL,
            study_type        TEXT NOT NULL,
            study_date        TEXT NOT NULL,
            status            TEXT NOT NULL DEFAULT 'draft',
            template_id       INTEGER,
            raw_dictation     TEXT,
            clinical_history  TEXT,
            findings          TEXT,
            impression        TEXT,
            structured_content TEXT,
            created_at        TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS settings (
            id                      INTEGER PRIMARY KEY CHECK (id = 1),
            clinic_name             TEXT,
            radiologist_name        TEXT,
            radiologist_credentials TEXT,
            openrouter_api_key      TEXT,
            default_model           TEXT DEFAULT 'meta-llama/llama-3.3-70b-instruct:free'
        );
        "#,
    )?;

    // Additive migrations for existing databases — silently ignored if column exists
    let _ = conn.execute_batch("ALTER TABLE reports ADD COLUMN template_id INTEGER;");
    let _ = conn.execute_batch("ALTER TABLE settings ADD COLUMN default_model TEXT DEFAULT 'meta-llama/llama-3.3-70b-instruct:free';");
    let _ = conn.execute_batch("ALTER TABLE settings ADD COLUMN preferred_input_device TEXT;");

    // Always ensure the settings row exists (UPSERT-style)
    conn.execute(
        "INSERT OR IGNORE INTO settings (id, default_model) VALUES (1, 'meta-llama/llama-3.3-70b-instruct:free')",
        [],
    )?;

    // Seed system templates if none exist yet
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM templates WHERE is_system = 1",
        [],
        |row| row.get(0),
    )?;

    if count == 0 {
        seed_templates(conn)?;
    }

    Ok(())
}

// V2 blocks JSON builder — no subsections, includes bodyStyle/sectionDivider/impressionBox
fn v2_blocks(sections: &[(&str, bool)]) -> String {
    let section_style = r##"{"bold":true,"underline":false,"italic":false,"allCaps":false,"color":"#111827","fontFamily":""}"##;
    let sub_style = r##"{"bold":false,"underline":false,"italic":false,"allCaps":false,"color":"#374151","fontFamily":""}"##;
    let body_style = r#"{"fontFamily":"","color":""}"#;

    let sections_json: Vec<String> = sections
        .iter()
        .enumerate()
        .map(|(i, (label, required))| {
            format!(
                r#"{{"id":"s{}","label":"{}","required":{}}}"#,
                i, label, required
            )
        })
        .collect();

    format!(
        r#"{{"version":2,"sectionStyle":{},"subsectionStyle":{},"bodyStyle":{},"sectionDivider":true,"impressionBox":true,"sections":[{}]}}"#,
        section_style,
        sub_style,
        body_style,
        sections_json.join(",")
    )
}

fn seed_templates(conn: &Connection) -> Result<()> {
    let templates: Vec<(&str, &str, &str, String)> = vec![
        // ── Standard radiology (covers CT, MRI, US, X-Ray, PET, Fluoroscopy) ──
        (
            "Radiology",
            "General",
            "Standard radiology report — Clinical History, Technique, Findings, Impression",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── Mammography (unique BI-RADS section) ──────────────────────────────
        (
            "Mammography",
            "Mammography",
            "Mammography report with BI-RADS Assessment",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("BI-RADS Assessment", true),
                ("Impression", true),
            ]),
        ),
        // ── Nuclear Medicine (Radiopharmaceutical instead of Technique) ────────
        (
            "Nuclear Medicine",
            "Nuclear Medicine",
            "Nuclear medicine report — Clinical History, Radiopharmaceutical, Findings, Impression",
            v2_blocks(&[
                ("Clinical History", true),
                ("Radiopharmaceutical", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── Minimal (no Technique/Radiopharmaceutical) ────────────────────────
        (
            "Minimal",
            "General",
            "Minimal report — Clinical History, Findings, Impression",
            v2_blocks(&[
                ("Clinical History", true),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
    ];

    for (name, modality, description, blocks) in &templates {
        conn.execute(
            "INSERT OR IGNORE INTO templates (name, modality, description, blocks, is_system) VALUES (?1, ?2, ?3, ?4, 1)",
            params![name, modality, description, blocks],
        )?;
    }

    Ok(())
}
