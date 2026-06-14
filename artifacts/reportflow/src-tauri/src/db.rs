use anyhow::Result;
use rusqlite::{Connection, params};
use std::path::PathBuf;

pub fn open(data_dir: &str) -> Result<Connection> {
    let dir = PathBuf::from(data_dir);
    std::fs::create_dir_all(&dir)?;
    let path = dir.join("reportflow.db");
    let conn = Connection::open(&path)?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS reports (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            patient_name      TEXT NOT NULL,
            patient_id        TEXT NOT NULL,
            modality          TEXT NOT NULL,
            study_type        TEXT NOT NULL,
            study_date        TEXT NOT NULL,
            status            TEXT NOT NULL DEFAULT 'draft',
            template_id       INTEGER REFERENCES templates(id) ON DELETE SET NULL,
            raw_dictation     TEXT,
            clinical_history  TEXT,
            findings          TEXT,
            impression        TEXT,
            structured_content TEXT,
            created_at        TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS templates (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT NOT NULL,
            modality    TEXT NOT NULL,
            description TEXT,
            blocks      TEXT NOT NULL DEFAULT '[]',
            is_system   INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT NOT NULL DEFAULT (datetime('now'))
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

    // Additive migrations for existing databases (safe to run on any version)
    let _ = conn.execute_batch(
        "ALTER TABLE reports ADD COLUMN template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL;"
    );

    // Ensure settings row exists
    conn.execute(
        "INSERT OR IGNORE INTO settings (id, default_model) VALUES (1, 'meta-llama/llama-3.3-70b-instruct:free')",
        [],
    )?;

    // Seed system templates if none exist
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

fn seed_templates(conn: &Connection) -> Result<()> {
    let templates: &[(&str, &str, &str, &str)] = &[
        ("CT Chest", "CT", "Routine CT chest examination template", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Lungs and Airways","Pleura","Mediastinum","Heart and Great Vessels","Chest Wall and Soft Tissues"]},{"heading":"Impression"}]"#),
        ("CT Abdomen & Pelvis", "CT", "CT abdomen and pelvis with/without contrast", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Liver","Gallbladder and Bile Ducts","Pancreas","Spleen","Adrenal Glands","Kidneys","Bowel","Mesentery and Lymph Nodes","Pelvis","Vasculature"]},{"heading":"Impression"}]"#),
        ("CT Head", "CT", "Non-contrast CT head", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Brain Parenchyma","Ventricles","Extra-axial Spaces","Posterior Fossa","Bony Structures","Incidental Findings"]},{"heading":"Impression"}]"#),
        ("MRI Brain", "MRI", "MRI brain with and without contrast", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Brain Parenchyma","White Matter","Cerebellum and Brainstem","Ventricles","Extra-axial Spaces","Vascular Structures","Post-Contrast Enhancement"]},{"heading":"Impression"}]"#),
        ("MRI Spine", "MRI", "MRI lumbar/cervical/thoracic spine", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Vertebral Bodies","Disc Spaces","Spinal Canal","Neural Foramina","Paraspinal Soft Tissues","Conus and Cauda Equina"]},{"heading":"Impression"}]"#),
        ("MRI Knee", "MRI", "MRI knee without contrast", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Medial Meniscus","Lateral Meniscus","Cruciate Ligaments","Collateral Ligaments","Articular Cartilage","Osseous Structures","Baker's Cyst / Fluid"]},{"heading":"Impression"}]"#),
        ("US Abdomen", "Ultrasound", "Ultrasound abdomen", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Liver","Gallbladder","Common Bile Duct","Pancreas","Spleen","Kidneys","Aorta","Other"]},{"heading":"Impression"}]"#),
        ("US Thyroid", "Ultrasound", "Ultrasound thyroid and neck", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Right Lobe","Left Lobe","Isthmus","Cervical Lymph Nodes"]},{"heading":"Impression"}]"#),
        ("US OB First Trimester", "Ultrasound", "First trimester obstetric ultrasound", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Gestational Sac","Embryo / Fetus","Fetal Heart Rate","Yolk Sac","Uterus","Adnexa"]},{"heading":"Impression"}]"#),
        ("CXR", "X-Ray", "Chest X-Ray PA and lateral", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Lungs","Pleura","Cardiac Silhouette","Mediastinum","Bones","Soft Tissues","Tubes and Lines"]},{"heading":"Impression"}]"#),
        ("X-Ray Extremity", "X-Ray", "X-Ray of extremity (limb)", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Bones","Joints","Soft Tissues","Alignment"]},{"heading":"Impression"}]"#),
        ("Mammogram", "Mammography", "Digital mammogram screening/diagnostic", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Breast Composition","Right Breast","Left Breast","Lymph Nodes"]},{"heading":"BI-RADS Assessment"},{"heading":"Impression"}]"#),
        ("Nuclear Medicine Bone Scan", "Nuclear Medicine", "Whole body bone scan", r#"[{"heading":"Clinical History"},{"heading":"Radiopharmaceutical"},{"heading":"Findings","subheadings":["Axial Skeleton","Appendicular Skeleton","Extraosseous Activity"]},{"heading":"Impression"}]"#),
        ("PET-CT", "PET-CT", "FDG PET-CT for oncology", r#"[{"heading":"Clinical History"},{"heading":"Technique"},{"heading":"Findings","subheadings":["Brain","Neck","Chest","Abdomen","Pelvis","Extremities","Lymph Nodes","Bones"]},{"heading":"Impression"}]"#),
    ];

    for (name, modality, description, blocks) in templates {
        conn.execute(
            "INSERT INTO templates (name, modality, description, blocks, is_system) VALUES (?1, ?2, ?3, ?4, 1)",
            params![name, modality, description, blocks],
        )?;
    }

    Ok(())
}
