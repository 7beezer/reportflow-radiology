import { db } from "./connection";
import { templatesTable } from "./schema";
import { count, eq } from "drizzle-orm";

function v2Blocks(sections: Array<{ label: string; required: boolean }>): string {
  return JSON.stringify({
    version: 2,
    sectionStyle: { bold: true, underline: false, italic: false, allCaps: false, color: "#111827", fontFamily: "" },
    subsectionStyle: { bold: false, underline: false, italic: false, allCaps: false, color: "#374151", fontFamily: "" },
    bodyStyle: { fontFamily: "", color: "" },
    sectionDivider: true,
    impressionBox: true,
    sections: sections.map((s, i) => ({ id: `s${i}`, label: s.label, required: s.required })),
  });
}

const STANDARD_SECTIONS = [
  { label: "Clinical History", required: true },
  { label: "Technique",        required: false },
  { label: "Findings",         required: true },
  { label: "Impression",       required: true },
];

const SYSTEM_TEMPLATES: Array<{ name: string; modality: string; description: string; blocks: string }> = [
  // CT
  { name: "CT Chest",            modality: "CT",             description: "Routine CT chest examination",                 blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "CT Abdomen & Pelvis", modality: "CT",             description: "CT abdomen and pelvis with/without contrast",  blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "CT Head",             modality: "CT",             description: "Non-contrast CT head",                         blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "CT General",          modality: "CT",             description: "Generic CT report template",                   blocks: v2Blocks(STANDARD_SECTIONS) },
  // MRI
  { name: "MRI Brain",           modality: "MRI",            description: "MRI brain with and without contrast",          blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "MRI Spine",           modality: "MRI",            description: "MRI lumbar / cervical / thoracic spine",       blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "MRI Knee",            modality: "MRI",            description: "MRI knee without contrast",                    blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "MRI General",         modality: "MRI",            description: "Generic MRI report template",                  blocks: v2Blocks(STANDARD_SECTIONS) },
  // Ultrasound
  { name: "US Abdomen",          modality: "Ultrasound",     description: "Ultrasound abdomen",                           blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "US Thyroid",          modality: "Ultrasound",     description: "Ultrasound thyroid and neck",                  blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "US OB First Trimester", modality: "Ultrasound",   description: "First trimester obstetric ultrasound",         blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "Ultrasound General",  modality: "Ultrasound",     description: "Generic ultrasound report template",           blocks: v2Blocks(STANDARD_SECTIONS) },
  // X-Ray
  { name: "CXR",                 modality: "X-Ray",          description: "Chest X-Ray PA and lateral",                   blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "X-Ray Extremity",     modality: "X-Ray",          description: "X-Ray of extremity",                           blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "X-Ray General",       modality: "X-Ray",          description: "Generic X-Ray report template",                blocks: v2Blocks(STANDARD_SECTIONS) },
  // Mammography
  {
    name: "Mammogram", modality: "Mammography", description: "Digital mammogram screening/diagnostic",
    blocks: v2Blocks([
      { label: "Clinical History",    required: true },
      { label: "Technique",           required: false },
      { label: "Findings",            required: true },
      { label: "BI-RADS Assessment",  required: true },
      { label: "Impression",          required: true },
    ]),
  },
  // Nuclear Medicine
  {
    name: "Nuclear Medicine Bone Scan", modality: "Nuclear Medicine", description: "Whole body bone scan",
    blocks: v2Blocks([
      { label: "Clinical History",    required: true },
      { label: "Radiopharmaceutical", required: false },
      { label: "Findings",            required: true },
      { label: "Impression",          required: true },
    ]),
  },
  {
    name: "Nuclear Medicine General", modality: "Nuclear Medicine", description: "Generic nuclear medicine report template",
    blocks: v2Blocks([
      { label: "Clinical History",    required: true },
      { label: "Radiopharmaceutical", required: false },
      { label: "Findings",            required: true },
      { label: "Impression",          required: true },
    ]),
  },
  // PET-CT
  { name: "PET-CT",           modality: "PET-CT",      description: "FDG PET-CT for oncology",              blocks: v2Blocks(STANDARD_SECTIONS) },
  // PET
  { name: "PET Brain",        modality: "PET",         description: "FDG PET brain perfusion/metabolism",   blocks: v2Blocks(STANDARD_SECTIONS) },
  { name: "PET General",      modality: "PET",         description: "Generic PET report template",          blocks: v2Blocks(STANDARD_SECTIONS) },
  // Fluoroscopy
  { name: "Fluoroscopy Study", modality: "Fluoroscopy", description: "Fluoroscopic examination",            blocks: v2Blocks(STANDARD_SECTIONS) },
  // General
  { name: "General Report",   modality: "General",     description: "General radiology report",             blocks: v2Blocks(STANDARD_SECTIONS) },
];

export async function seedSystemTemplates(): Promise<void> {
  const [{ value: existing }] = await db
    .select({ value: count() })
    .from(templatesTable)
    .where(eq(templatesTable.isDefault, true));

  if (existing > 0) return;

  await db.insert(templatesTable).values(
    SYSTEM_TEMPLATES.map(t => ({ ...t, isDefault: true }))
  );
}
