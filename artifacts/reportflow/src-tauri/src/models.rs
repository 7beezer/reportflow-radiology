use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub id: i64,
    pub patient_name: String,
    pub patient_id: String,
    pub modality: String,
    pub study_type: String,
    pub study_date: String,
    pub status: String,
    pub template_id: Option<i64>,
    pub raw_dictation: Option<String>,
    pub clinical_history: Option<String>,
    pub findings: Option<String>,
    pub impression: Option<String>,
    pub structured_content: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Lightweight report struct for list views — omits heavy TEXT fields.
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReportSummary {
    pub id: i64,
    pub patient_name: String,
    pub patient_id: String,
    pub modality: String,
    pub study_type: String,
    pub study_date: String,
    pub status: String,
    pub template_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateReportInput {
    pub patient_name: String,
    pub patient_id: String,
    pub modality: String,
    pub study_type: String,
    pub study_date: String,
    pub template_id: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReportInput {
    pub raw_dictation: Option<String>,
    pub clinical_history: Option<String>,
    pub findings: Option<String>,
    pub impression: Option<String>,
    pub structured_content: Option<String>,
    pub status: Option<String>,
    pub template_id: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: i64,
    pub name: String,
    pub modality: String,
    pub description: Option<String>,
    pub blocks: String,
    pub is_system: bool,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTemplateInput {
    pub name: String,
    pub modality: String,
    pub description: Option<String>,
    pub blocks: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTemplateInput {
    pub name: Option<String>,
    pub modality: Option<String>,
    pub description: Option<String>,
    pub blocks: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub id: i64,
    pub clinic_name: Option<String>,
    pub radiologist_name: Option<String>,
    pub radiologist_credentials: Option<String>,
    pub openrouter_api_key: Option<String>,
    pub default_model: Option<String>,
    pub preferred_input_device: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsInput {
    pub clinic_name: Option<String>,
    pub radiologist_name: Option<String>,
    pub radiologist_credentials: Option<String>,
    pub openrouter_api_key: Option<String>,
    pub default_model: Option<String>,
    pub preferred_input_device: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructureReportInput {
    pub raw_dictation: String,
    pub template_id: Option<i64>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructuredReport {
    pub clinical_history: String,
    pub findings: String,
    pub impression: String,
    pub structured_content: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportStats {
    pub total: i64,
    pub finalized: i64,
    pub draft: i64,
}
