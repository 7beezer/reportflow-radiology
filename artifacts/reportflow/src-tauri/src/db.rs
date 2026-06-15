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
        // ── CT ────────────────────────────────────────────────────────────────
        (
            "CT Chest",
            "CT",
            "Routine CT chest examination",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "CT Abdomen & Pelvis",
            "CT",
            "CT abdomen and pelvis with/without contrast",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "CT Head",
            "CT",
            "Non-contrast CT head",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "CT General",
            "CT",
            "Generic CT report template",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── MRI ───────────────────────────────────────────────────────────────
        (
            "MRI Brain",
            "MRI",
            "MRI brain with and without contrast",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "MRI Spine",
            "MRI",
            "MRI lumbar / cervical / thoracic spine",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "MRI Knee",
            "MRI",
            "MRI knee without contrast",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "MRI General",
            "MRI",
            "Generic MRI report template",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── Ultrasound ────────────────────────────────────────────────────────
        (
            "US Abdomen",
            "Ultrasound",
            "Ultrasound abdomen",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "US Thyroid",
            "Ultrasound",
            "Ultrasound thyroid and neck",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "US OB First Trimester",
            "Ultrasound",
            "First trimester obstetric ultrasound",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "Ultrasound General",
            "Ultrasound",
            "Generic ultrasound report template",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── X-Ray ─────────────────────────────────────────────────────────────
        (
            "CXR",
            "X-Ray",
            "Chest X-Ray PA and lateral",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "X-Ray Extremity",
            "X-Ray",
            "X-Ray of extremity",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "X-Ray General",
            "X-Ray",
            "Generic X-Ray report template",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── Mammography ───────────────────────────────────────────────────────
        (
            "Mammogram",
            "Mammography",
            "Digital mammogram screening/diagnostic",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("BI-RADS Assessment", true),
                ("Impression", true),
            ]),
        ),
        // ── Nuclear Medicine ──────────────────────────────────────────────────
        (
            "Nuclear Medicine Bone Scan",
            "Nuclear Medicine",
            "Whole body bone scan",
            v2_blocks(&[
                ("Clinical History", true),
                ("Radiopharmaceutical", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "Nuclear Medicine General",
            "Nuclear Medicine",
            "Generic nuclear medicine report template",
            v2_blocks(&[
                ("Clinical History", true),
                ("Radiopharmaceutical", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── PET-CT ────────────────────────────────────────────────────────────
        (
            "PET-CT",
            "PET-CT",
            "FDG PET-CT for oncology",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── PET ───────────────────────────────────────────────────────────────
        (
            "PET Brain",
            "PET",
            "FDG PET brain perfusion/metabolism",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        (
            "PET General",
            "PET",
            "Generic PET report template",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── Fluoroscopy ───────────────────────────────────────────────────────
        (
            "Fluoroscopy Study",
            "Fluoroscopy",
            "Fluoroscopic examination",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
                ("Findings", true),
                ("Impression", true),
            ]),
        ),
        // ── General ───────────────────────────────────────────────────────────
        (
            "General Report",
            "General",
            "General radiology report",
            v2_blocks(&[
                ("Clinical History", true),
                ("Technique", false),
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
