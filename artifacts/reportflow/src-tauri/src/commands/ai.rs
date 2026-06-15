use crate::commands::settings::get_settings;
use crate::commands::templates::get_template;
use crate::models::*;
use crate::AppState;
use rusqlite::params;
use tauri::State;

const FALLBACK_MODELS: &[&str] = &[
    "google/gemma-4-31b-it:free",
    "meta-llama/llama-3.2-3b-instruct:free",
];

#[tauri::command]
pub async fn structure_report(
    report_id: i64,
    input: StructureReportInput,
    state: State<'_, AppState>,
) -> Result<StructuredReport, String> {
    // Read settings (cloning what we need before async)
    let (api_key, model) = {
        let settings = get_settings(state.clone())?;
        let key = settings
            .openrouter_api_key
            .filter(|k| !k.trim().is_empty())
            .or_else(|| std::env::var("OPENROUTER_API_KEY").ok());
        let m = settings
            .default_model
            .unwrap_or_else(|| "meta-llama/llama-3.3-70b-instruct:free".to_string());
        (key, m)
    };

    // Build report context
    let (modality, study_type) = {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.query_row(
            "SELECT modality, study_type FROM reports WHERE id = ?1",
            params![report_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(|e| e.to_string())?
    };

    // Template context
    let template_context = if let Some(tid) = input.template_id {
        get_template(tid, state.clone())
            .ok()
            .map(|t| build_template_context(&t.name, &t.modality, &t.blocks))
            .unwrap_or_default()
    } else {
        String::new()
    };

    // Check if the template requires a Technique section and build a hint if so
    let technique_hint = if template_context.contains("echnique") {
        let example = modality_technique_example(&modality, &study_type);
        format!(
            "\n- The template requires a Technique section. If the dictation does not describe the acquisition technique, auto-generate a concise standard technique sentence appropriate for {} {}. Example: \"{}\"",
            modality, study_type, example
        )
    } else {
        String::new()
    };

    let system_prompt = format!(
        r#"You are a medical report structuring AI for radiology reports. You will be given a raw dictation transcript from a radiologist and must extract and structure it into a professional radiology report.

The radiologist speaks in free-flowing dictation WITHOUT explicit section headings. You must intelligently infer which content belongs in which section based on the clinical context.

Return ONLY valid JSON with these exact fields:
{{
  "clinicalHistory": "string — clinical history / indication for study",
  "findings": "string — detailed imaging findings organized by system/organ",
  "impression": "string — clinical impression ranked by significance",
  "structuredContent": "string — full formatted report as HTML with proper h2/h3/p tags, suitable for a rich text editor"
}}

For structuredContent, use ONLY these tags: <h2> for section headings, <h3> for organ/system sub-headings, <p> for paragraphs, <ul><li> for lists. Do NOT use <strong>, <em>, <b>, <i>, or any inline formatting. Plain text only inside tags.
Rules:
- The radiologist does NOT dictate section headings ("Clinical History", "Findings", etc.). You must infer sections automatically from the content.
- clinicalHistory/findings/impression are plain text (no HTML, no bold, no italic).
- Do NOT use bold, italic, or any inline text formatting anywhere.
- Clean up speech artifacts: remove filler words (uh, um, uh-huh, you know, like), fix obvious misspellings, fix run-on sentences, but preserve all clinical content and the radiologist's own word choices.
- Be precise, professional, and use standard radiology terminology.
- Number impression items (1. 2. 3.).
- If a section is not mentioned in the dictation, write 'Not provided.' for that section — EXCEPT for Technique (see below).{}{}"#,
        technique_hint, template_context
    );

    let user_prompt = format!(
        "Raw dictation transcript:\n{}\n\nPatient modality: {}\nStudy type: {}",
        input.raw_dictation, modality, study_type
    );

    // If no API key, return fallback
    let Some(api_key) = api_key else {
        let fallback = fallback_structure(&input.raw_dictation, &modality, &study_type);
        persist_structured(report_id, &fallback, &state)?;
        return Ok(fallback);
    };

    let client = reqwest::Client::new();

    let result = try_openrouter(&client, &api_key, &model, &system_prompt, &user_prompt).await;

    let structured = match result {
        Ok(s) => s,
        Err(primary_err) => {
            // Try fallback models
            let mut fallback_result = None;
            let mut last_err = primary_err;
            for &fb_model in FALLBACK_MODELS {
                if fb_model == model {
                    continue;
                }
                match try_openrouter(&client, &api_key, fb_model, &system_prompt, &user_prompt).await {
                    Ok(s) => { fallback_result = Some(s); break; }
                    Err(e) => { last_err = e; }
                }
            }
            match fallback_result {
                Some(s) => s,
                None => return Err(format!("AI structuring failed — {}. Please try again.", last_err)),
            }
        }
    };

    persist_structured(report_id, &structured, &state)?;
    Ok(structured)
}

async fn try_openrouter(
    client: &reqwest::Client,
    api_key: &str,
    model: &str,
    system_prompt: &str,
    user_prompt: &str,
) -> Result<StructuredReport, String> {
    let body = serde_json::json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ],
        "max_tokens": 4000,
        "temperature": 0.15
    });

    let resp = client
        .post("https://openrouter.ai/api/v1/chat/completions")
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", "application/json")
        .header("HTTP-Referer", "https://reportflow.app")
        .header("X-Title", "ReportFlow Radiology")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    let status = resp.status();

    // --- Auto-retry on rate-limit (429 / 529) ---
    let resp = if status.as_u16() == 429 || status.as_u16() == 529 {
        // Try to read Retry-After from the response body metadata
        let wait_ms: u64 = {
            let mut ms = 12_000u64; // safe default
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if let Some(secs) = body
                    .pointer("/error/metadata/retry_after_seconds")
                    .and_then(|v| v.as_f64())
                {
                    ms = ((secs * 1_000.0).ceil() as u64 + 500).min(20_000);
                }
            }
            ms
        };
        tokio::time::sleep(tokio::time::Duration::from_millis(wait_ms)).await;

        // One retry after the wait
        let resp2 = client
            .post("https://openrouter.ai/api/v1/chat/completions")
            .header("Authorization", format!("Bearer {}", api_key))
            .header("Content-Type", "application/json")
            .header("HTTP-Referer", "https://reportflow.app")
            .header("X-Title", "ReportFlow Radiology")
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp2.status().is_success() {
            return Err(format!("OpenRouter HTTP {} (after retry)", resp2.status().as_u16()));
        }
        resp2
    } else {
        if !status.is_success() {
            return Err(format!("OpenRouter HTTP {}", status.as_u16()));
        }
        resp
    };

    let data: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let content = data["choices"][0]["message"]["content"]
        .as_str()
        .ok_or_else(|| "AI returned an empty response".to_string())?;

    // Strip markdown code fences (```json ... ```)
    let stripped = content
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    // If the model wrapped JSON in prose, extract the first {...} block
    let json_text: &str = if stripped.starts_with('{') {
        stripped
    } else {
        let start = stripped.find('{').ok_or_else(|| {
            format!("AI response is not JSON: {}…", &stripped[..stripped.len().min(120)])
        })?;
        let end = stripped.rfind('}').ok_or_else(|| {
            "AI response JSON is incomplete".to_string()
        })?;
        &stripped[start..=end]
    };

    let parsed: serde_json::Value = serde_json::from_str(json_text)
        .map_err(|e| format!("AI response JSON parse error: {}", e))?;

    let clinical_history = parsed["clinicalHistory"].as_str().unwrap_or("").to_string();
    let findings = parsed["findings"].as_str().unwrap_or("").to_string();
    let impression = parsed["impression"].as_str().unwrap_or("").to_string();

    // Reject responses where all content fields are empty
    if clinical_history.is_empty() && findings.is_empty() && impression.is_empty() {
        return Err("AI returned an incomplete response (all fields empty)".to_string());
    }

    // Rebuild structuredContent if it's missing or contains no HTML headings
    let mut structured_content = parsed["structuredContent"].as_str().unwrap_or("").to_string();
    if !structured_content.contains("<h") {
        structured_content = build_html(&clinical_history, &findings, &impression);
    }

    Ok(StructuredReport {
        clinical_history,
        findings,
        impression,
        structured_content,
    })
}

fn build_html(clinical_history: &str, findings: &str, impression: &str) -> String {
    let mut parts = Vec::new();
    if !clinical_history.is_empty() {
        parts.push(format!("<h2>Clinical History</h2><p>{}</p>", clinical_history));
    }
    if !findings.is_empty() {
        // Split multi-paragraph findings
        let paras: Vec<String> = findings
            .split("\n\n")
            .map(|p| p.trim())
            .filter(|p| !p.is_empty())
            .map(|p| format!("<p>{}</p>", p.replace('\n', "<br>")))
            .collect();
        parts.push(format!("<h2>Findings</h2>{}", paras.join("")));
    }
    if !impression.is_empty() {
        let lines: Vec<&str> = impression.split('\n').map(|l| l.trim()).filter(|l| !l.is_empty()).collect();
        let html = if lines.len() > 1 {
            let items: String = lines.iter()
                .map(|l| format!("<li>{}</li>", l.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ' ')))
                .collect();
            format!("<ul>{}</ul>", items)
        } else {
            format!("<p>{}</p>", impression)
        };
        parts.push(format!("<h2>Impression</h2>{}", html));
    }
    parts.join("")
}

fn fallback_structure(raw: &str, modality: &str, study_type: &str) -> StructuredReport {
    let ch = "Clinical history as per referral.".to_string();
    let findings = if raw.is_empty() {
        "No dictation provided.".to_string()
    } else {
        raw.to_string()
    };
    let impression = format!("{} {} reviewed. Please refer to findings above.", modality, study_type);
    let sc = format!(
        "<h2>Clinical History</h2><p>{}</p><h2>Findings</h2><p>{}</p><h2>Impression</h2><p>{}</p>",
        ch, findings, impression
    );
    StructuredReport {
        clinical_history: ch,
        findings,
        impression,
        structured_content: sc,
    }
}

fn modality_technique_example(modality: &str, study_type: &str) -> &'static str {
    let m = modality.to_lowercase();
    let s = study_type.to_lowercase();
    if m.contains("ct") {
        if s.contains("chest") || s.contains("thorax") || s.contains("pulmon") {
            return "Axial CT images were obtained through the chest with multiplanar reformations. Intravenous contrast was administered.";
        }
        if s.contains("brain") || s.contains("head") || s.contains("neuro") || s.contains("cranial") {
            return "Axial CT images were obtained through the brain without intravenous contrast with multiplanar reformations.";
        }
        if s.contains("spine") || s.contains("lumbar") || s.contains("cervical") || s.contains("thoracic") {
            return "Axial CT images were obtained through the spine with sagittal and coronal multiplanar reformations.";
        }
        return "Axial CT images were obtained following intravenous contrast administration with multiplanar reformations in portal venous phase.";
    }
    if m.contains("mri") {
        return "Multiplanar, multisequence MRI was performed using standard imaging protocols including T1, T2, and FLAIR sequences.";
    }
    if m.contains("x-ray") || m.contains("xray") || m.contains("radiograph") || m.contains("plain") {
        return "Standard projections were obtained.";
    }
    if m.contains("ultrasound") || m.contains("sono") {
        return "Real-time grayscale and colour Doppler ultrasound examination was performed.";
    }
    if m.contains("pet") {
        return "PET-CT was performed following intravenous injection of 185 MBq [18F]-FDG with attenuation correction. Images were reviewed in axial, coronal, and sagittal planes.";
    }
    if m.contains("fluoro") {
        return "Fluoroscopic examination was performed under real-time imaging guidance.";
    }
    if m.contains("nuclear") || m.contains("scintig") || m.contains("spect") {
        return "Nuclear medicine scintigraphy was performed following radiopharmaceutical administration with SPECT acquisition.";
    }
    "Standard imaging protocol was performed for this study."
}

fn build_template_context(name: &str, modality: &str, blocks: &str) -> String {
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(blocks) {
        if parsed.get("version").and_then(|v| v.as_u64()) == Some(2) {
            if let Some(sections) = parsed.get("sections").and_then(|s| s.as_array()) {
                let labels: Vec<String> = sections
                    .iter()
                    .filter_map(|s| s.get("label")?.as_str().map(String::from))
                    .collect();
                return format!(
                    "\n\nTemplate: \"{}\" ({})\nRequired sections in order: {}\nYou MUST produce exactly these sections. Do not add or remove sections.",
                    name, modality, labels.join("; ")
                );
            }
        }
        // Legacy format
        if let Some(arr) = parsed.as_array() {
            let labels: Vec<String> = arr.iter()
                .filter_map(|b| b.get("label")?.as_str().map(String::from))
                .collect();
            if !labels.is_empty() {
                return format!("\n\nTemplate: \"{}\" ({})\nExpected sections: {}", name, modality, labels.join(", "));
            }
        }
    }
    format!("\n\nTemplate: \"{}\" ({})", name, modality)
}

fn persist_structured(
    report_id: i64,
    structured: &StructuredReport,
    state: &AppState,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
    db.execute(
        "UPDATE reports SET clinical_history = ?1, findings = ?2, impression = ?3,
         structured_content = ?4, updated_at = ?5 WHERE id = ?6",
        params![
            structured.clinical_history,
            structured.findings,
            structured.impression,
            structured.structured_content,
            now,
            report_id,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
