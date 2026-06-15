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

    // Re-seed if system templates are missing or still in the old {"heading":...} format
    let needs_seed: bool = {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM templates WHERE is_system = 1",
            [],
            |row| row.get(0),
        )?;
        if count == 0 {
            true
        } else {
            let old_fmt: i64 = conn.query_row(
                "SELECT COUNT(*) FROM templates WHERE is_system = 1 AND blocks NOT LIKE '%\"version\":2%'",
                [],
                |row| row.get(0),
            )?;
            old_fmt > 0
        }
    };

    if needs_seed {
        // Remove stale system templates (old format or missing) and re-seed
        conn.execute("DELETE FROM templates WHERE is_system = 1", [])?;
        seed_templates(conn)?;
    }

    Ok(())
}

// V2 blocks JSON builder helpers
fn v2_blocks(sections: &[(&str, bool, &[&str])]) -> String {
    let section_style = r#"{"bold":true,"underline":false,"italic":false,"allCaps":false,"color":"#111827","fontFamily":""}"#;
    let sub_style = r#"{"bold":false,"underline":false,"italic":false,"allCaps":false,"color":"#374151","fontFamily":""}"#;

    let sections_json: Vec<String> = sections
        .iter()
        .enumerate()
        .map(|(i, (label, required, subs))| {
            let subsections_json: Vec<String> = subs
                .iter()
                .enumerate()
                .map(|(j, sub)| {
                    format!(r#"{{"id":"ss{}_{}","label":"{}"}}"#, i, j, sub)
                })
                .collect();
            format!(
                r#"{{"id":"s{}","label":"{}","required":{},"subsections":[{}]}}"#,
                i,
                label,
                required,
                subsections_json.join(",")
            )
        })
        .collect();

    format!(
        r#"{{"version":2,"sectionStyle":{},"subsectionStyle":{},"sections":[{}]}}"#,
        section_style,
        sub_style,
        sections_json.join(",")
    )
}

fn seed_templates(conn: &Connection) -> Result<()> {
    let templates: Vec<(&str, &str, &str, String)> = vec![
        (
            "CT Chest",
            "CT",
            "Routine CT chest examination",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Lungs and Airways", "Pleura", "Mediastinum", "Heart and Great Vessels", "Chest Wall and Soft Tissues"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "CT Abdomen & Pelvis",
            "CT",
            "CT abdomen and pelvis with/without contrast",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Liver", "Gallbladder and Bile Ducts", "Pancreas", "Spleen", "Adrenal Glands", "Kidneys", "Bowel", "Mesentery and Lymph Nodes", "Pelvis", "Vasculature"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "CT Head",
            "CT",
            "Non-contrast CT head",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Brain Parenchyma", "Ventricles", "Extra-axial Spaces", "Posterior Fossa", "Bony Structures"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "MRI Brain",
            "MRI",
            "MRI brain with and without contrast",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Brain Parenchyma", "White Matter", "Cerebellum and Brainstem", "Ventricles", "Extra-axial Spaces", "Vascular Structures", "Post-Contrast Enhancement"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "MRI Spine",
            "MRI",
            "MRI lumbar / cervical / thoracic spine",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Vertebral Bodies", "Disc Spaces", "Spinal Canal", "Neural Foramina", "Paraspinal Soft Tissues", "Conus and Cauda Equina"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "MRI Knee",
            "MRI",
            "MRI knee without contrast",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Medial Meniscus", "Lateral Meniscus", "Cruciate Ligaments", "Collateral Ligaments", "Articular Cartilage", "Osseous Structures", "Baker's Cyst / Fluid"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "US Abdomen",
            "Ultrasound",
            "Ultrasound abdomen",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Liver", "Gallbladder", "Common Bile Duct", "Pancreas", "Spleen", "Kidneys", "Aorta", "Other"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "US Thyroid",
            "Ultrasound",
            "Ultrasound thyroid and neck",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Right Lobe", "Left Lobe", "Isthmus", "Cervical Lymph Nodes"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "US OB First Trimester",
            "Ultrasound",
            "First trimester obstetric ultrasound",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Gestational Sac", "Embryo / Fetus", "Fetal Heart Rate", "Yolk Sac", "Uterus", "Adnexa"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "CXR",
            "X-Ray",
            "Chest X-Ray PA and lateral",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Lungs", "Pleura", "Cardiac Silhouette", "Mediastinum", "Bones", "Soft Tissues", "Tubes and Lines"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "X-Ray Extremity",
            "X-Ray",
            "X-Ray of extremity",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Bones", "Joints", "Soft Tissues", "Alignment"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "Mammogram",
            "Mammography",
            "Digital mammogram screening/diagnostic",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Breast Composition", "Right Breast", "Left Breast", "Lymph Nodes"]),
                ("BI-RADS Assessment", true, &[]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "Nuclear Medicine Bone Scan",
            "Nuclear Medicine",
            "Whole body bone scan",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Radiopharmaceutical", false, &[]),
                ("Findings", true, &["Axial Skeleton", "Appendicular Skeleton", "Extraosseous Activity"]),
                ("Impression", true, &[]),
            ]),
        ),
        (
            "PET-CT",
            "PET-CT",
            "FDG PET-CT for oncology",
            v2_blocks(&[
                ("Clinical History", true, &[]),
                ("Technique", false, &[]),
                ("Findings", true, &["Brain", "Neck", "Chest", "Abdomen", "Pelvis", "Extremities", "Lymph Nodes", "Bones"]),
                ("Impression", true, &[]),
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
