import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, reportsTable, settingsTable, templatesTable } from "@workspace/db";
import { StructureReportParams, StructureReportBody } from "@workspace/api-zod";
import { logger } from "../lib/logger";

const router: IRouter = Router();

router.post("/reports/:id/structure", async (req, res): Promise<void> => {
  const params = StructureReportParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }

  const parsed = StructureReportBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [report] = await db.select().from(reportsTable).where(eq(reportsTable.id, params.data.id));
  if (!report) { res.status(404).json({ error: "Report not found" }); return; }

  const settingsRows = await db.select().from(settingsTable).limit(1);
  const settings = settingsRows[0];
  const apiKey = settings?.openrouterApiKey || process.env.OPENROUTER_API_KEY;
  const model = settings?.defaultModel || "meta-llama/llama-3.3-70b-instruct:free";
  const rawDictation = parsed.data.rawDictation;

  // Build template context — use passed templateId, fall back to report's stored templateId
  let templateContext = "";
  let techniqueHint = "";
  const templateId = parsed.data.templateId ?? report.templateId ?? undefined;
  if (templateId) {
    const [tmpl] = await db.select().from(templatesTable).where(eq(templatesTable.id, templateId));
    if (tmpl) {
      try {
        const blocks = JSON.parse(tmpl.blocks);
        if (blocks?.version === 2 && Array.isArray(blocks.sections)) {
          // v2 format: extract section names
          const sections = blocks.sections as Array<{ label: string }>;
          const sectionDesc = sections.map(s => s.label).join("; ");
          templateContext = `\n\nTemplate: "${tmpl.name}" (${tmpl.modality})\nRequired sections in order: ${sectionDesc}\nYou MUST produce exactly these sections. Do not add or remove sections.`;
          // If the template has a Technique section, provide a modality-specific auto-fill hint
          if (sections.some(s => /technique/i.test(s.label))) {
            techniqueHint = `\n- The template requires a Technique section. If the dictation does not describe the acquisition technique, auto-generate a concise standard technique sentence appropriate for ${report.modality} ${report.studyType}. Example: "${modalityTechniqueExample(report.modality, report.studyType)}"`;
          }
        } else {
          // legacy format
          const arr = blocks as Array<{ type?: string; label?: string; content?: string }>;
          const instrBlock = arr.find((b: { type?: string }) => b.type === "instructions");
          const sectionLabels = arr.filter((b: { label?: string }) => b.label).map((b: { label?: string }) => b.label).join(", ");
          if (instrBlock?.content) templateContext = `\n\nTemplate: "${tmpl.name}" (${tmpl.modality})\nInstructions: ${instrBlock.content}`;
          else if (sectionLabels) templateContext = `\n\nTemplate: "${tmpl.name}" (${tmpl.modality})\nExpected sections: ${sectionLabels}`;
          // Legacy: check section labels for technique
          if (/technique/i.test(sectionLabels)) {
            techniqueHint = `\n- The template requires a Technique section. If the dictation does not describe the acquisition technique, auto-generate a concise standard technique sentence appropriate for ${report.modality} ${report.studyType}. Example: "${modalityTechniqueExample(report.modality, report.studyType)}"`;
          }
        }
      } catch { /* skip */ }
    }
  }

  const systemPrompt = `You are a medical report structuring AI for radiology. Given a raw dictation transcript, produce a professional structured radiology report.

The radiologist speaks in free-flowing dictation WITHOUT explicit section headings. You must intelligently infer which content belongs in which section based on the clinical context.

Return ONLY valid JSON — no markdown fences, no explanation:
{
  "clinicalHistory": "plain text — clinical indication / history",
  "findings": "plain text — detailed imaging findings by system/organ",
  "impression": "plain text — numbered clinical impressions by significance",
  "structuredContent": "HTML string. Rules: use ONLY <h2> for section headings (Clinical History, Findings, Impression), <h3> for organ/system sub-headings inside Findings, <p> for paragraphs, <ul><li> for lists. NO <strong>, NO <em>, NO <b>, NO <i>, NO inline styles. Plain text only inside tags. Example: <h2>Clinical History</h2><p>Abdominal pain.</p><h2>Findings</h2><h3>Liver</h3><p>Normal.</p><h2>Impression</h2><p>1. No acute findings.</p>"
}

Rules:
- The radiologist does NOT dictate section headings ("Clinical History", "Findings", etc.). You must infer sections automatically from the content.
- clinicalHistory/findings/impression are plain text (no HTML, no bold, no italic).
- structuredContent MUST start with a <h2> tag, every section MUST have a <h2> heading.
- Do NOT use bold, italic, or any inline text formatting anywhere.
- Clean up speech artifacts: remove filler words (uh, um, uh-huh, you know, like), fix obvious misspellings, fix run-on sentences, but preserve all clinical content and the radiologist's own word choices.
- Use standard radiology terminology. Number impression items (1. 2. 3.).
- If a section is not in the dictation, write "Not provided." for it — EXCEPT for Technique (see below).${techniqueHint}${templateContext}`;

  const userPrompt = `Modality: ${report.modality}\nStudy type: ${report.studyType}\n\nDictation:\n${rawDictation}`;

  if (!apiKey) {
    const fallback = generateFallbackStructure(rawDictation, report.modality, report.studyType);
    await db.update(reportsTable).set({ ...fallback, updatedAt: new Date() }).where(eq(reportsTable.id, params.data.id));
    res.json(fallback);
    return;
  }

  const FALLBACK_MODELS = ["google/gemma-4-31b-it:free", "meta-llama/llama-3.2-3b-instruct:free"];
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  async function callOpenRouter(modelName: string): Promise<Response> {
    return fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://reportflow.app",
        "X-Title": "ReportFlow Radiology",
      },
      body: JSON.stringify({
        model: modelName,
        messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userPrompt }],
        max_tokens: 4000,
        temperature: 0.15,
      }),
    });
  }

  /**
   * Call a model with automatic retry on 429/529.
   * Reads Retry-After from the response body metadata or HTTP header,
   * waits that duration (capped at 20 s), then tries once more.
   */
  async function callWithRetry(modelName: string): Promise<Response> {
    let response = await callOpenRouter(modelName);
    if (response.status !== 429 && response.status !== 529) return response;

    // Parse the prescribed wait duration
    let waitMs = 12_000; // safe default if headers/body don't tell us
    try {
      const body = await response.clone().json() as {
        error?: { metadata?: { retry_after_seconds?: number } }
      };
      const secs = body?.error?.metadata?.retry_after_seconds;
      if (typeof secs === "number" && secs > 0) {
        waitMs = Math.min(Math.ceil(secs) * 1000 + 500, 20_000);
      }
    } catch { /* ignore parse errors, use default */ }
    const headerSecs = parseInt(response.headers.get("Retry-After") ?? "0", 10);
    if (headerSecs > 0) waitMs = Math.min(headerSecs * 1000 + 500, 20_000);

    req.log.info({ model: modelName, waitSecs: Math.round(waitMs / 1000) },
      "Rate-limited — waiting before retry");
    await sleep(waitMs);
    return callOpenRouter(modelName); // one retry
  }

  try {
    // Primary model — gets an automatic retry if rate-limited
    let response = await callWithRetry(model);

    // Still failing → walk through fallbacks, each also gets one auto-retry
    if (!response.ok) {
      req.log.warn({ status: response.status, model }, "Primary model failed, trying fallbacks");
      for (const fallbackModel of FALLBACK_MODELS) {
        if (fallbackModel === model) continue;
        response = await callWithRetry(fallbackModel);
        if (response.ok) break;
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      req.log.error({ status: response.status, error: errorText }, "All models failed");
      res.status(502).json({ error: "AI service is temporarily unavailable. Please try again in a moment." });
      return;
    }

    const data = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    const content = data.choices[0]?.message?.content;
    if (!content) {
      req.log.error("OpenRouter returned empty content");
      res.status(502).json({ error: "AI returned an empty response. Please try again." });
      return;
    }

    // Strip markdown code fences (```json ... ```)
    let jsonText = content
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```\s*$/, "")
      .trim();

    // If the model wrapped the JSON in extra text, extract the first JSON object
    if (!jsonText.startsWith("{")) {
      const match = jsonText.match(/\{[\s\S]*\}/);
      if (match) jsonText = match[0];
    }

    let structured: { clinicalHistory: string; findings: string; impression: string; structuredContent: string };
    try {
      structured = JSON.parse(jsonText) as typeof structured;
    } catch (parseErr) {
      req.log.error({ parseErr, contentSnippet: content.slice(0, 300) }, "Failed to parse AI JSON response");
      res.status(502).json({ error: "AI response was not valid JSON. Please try again — the model may be rate-limited." });
      return;
    }

    // Validate required fields are present and non-empty strings
    if (!structured.clinicalHistory && !structured.findings && !structured.impression) {
      req.log.error({ structured }, "AI response missing all required fields");
      res.status(502).json({ error: "AI returned an incomplete response. Please try again." });
      return;
    }

    // Ensure structuredContent is actually HTML — if plain text, rebuild it
    if (!structured.structuredContent?.includes("<h")) {
      structured.structuredContent = buildHtml(structured.clinicalHistory, structured.findings, structured.impression);
    }

    await db.update(reportsTable).set({
      clinicalHistory: structured.clinicalHistory,
      findings: structured.findings,
      impression: structured.impression,
      structuredContent: structured.structuredContent,
      updatedAt: new Date(),
    }).where(eq(reportsTable.id, params.data.id));

    res.json(structured);
  } catch (err) {
    logger.error({ err }, "Error calling OpenRouter API");
    res.status(502).json({ error: "Failed to reach AI service. Please try again." });
  }
});

function modalityTechniqueExample(modality: string, studyType: string): string {
  const m = modality.toLowerCase();
  const s = studyType.toLowerCase();
  if (m.includes("ct")) {
    if (s.includes("chest") || s.includes("thorax") || s.includes("pulmon")) {
      return "Axial CT images were obtained through the chest with multiplanar reformations. Intravenous contrast was administered.";
    }
    if (s.includes("brain") || s.includes("head") || s.includes("neuro") || s.includes("cranial")) {
      return "Axial CT images were obtained through the brain without intravenous contrast with multiplanar reformations.";
    }
    if (s.includes("spine") || s.includes("lumbar") || s.includes("cervical") || s.includes("thoracic")) {
      return "Axial CT images were obtained through the spine with sagittal and coronal multiplanar reformations.";
    }
    return "Axial CT images were obtained following intravenous contrast administration with multiplanar reformations in portal venous phase.";
  }
  if (m.includes("mri")) {
    return "Multiplanar, multisequence MRI was performed using standard imaging protocols including T1, T2, and FLAIR sequences.";
  }
  if (m.includes("x-ray") || m.includes("xray") || m.includes("radiograph") || m.includes("plain")) {
    return "Standard projections were obtained.";
  }
  if (m.includes("ultrasound") || m.includes("us") || m.includes("sono")) {
    return "Real-time grayscale and colour Doppler ultrasound examination was performed.";
  }
  if (m.includes("pet")) {
    return "PET-CT was performed following intravenous injection of 185 MBq [18F]-FDG with attenuation correction. Images were reviewed in axial, coronal, and sagittal planes.";
  }
  if (m.includes("fluoro")) {
    return "Fluoroscopic examination was performed under real-time imaging guidance.";
  }
  if (m.includes("nuclear") || m.includes("scintig") || m.includes("spect")) {
    return "Nuclear medicine scintigraphy was performed following radiopharmaceutical administration with SPECT acquisition.";
  }
  return "Standard imaging protocol was performed for this study.";
}

function buildHtml(ch: string, findings: string, imp: string): string {
  const parts: string[] = [];
  if (ch) parts.push(`<h2>Clinical History</h2><p>${ch}</p>`);
  if (findings) {
    const html = findings.split(/\n\n+/).map(p => p.trim()).filter(Boolean)
      .map(p => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("");
    parts.push(`<h2>Findings</h2>${html}`);
  }
  if (imp) {
    const lines = imp.split(/\n/).filter(l => l.trim());
    const html = lines.length > 1
      ? `<ul>${lines.map(l => `<li>${l.replace(/^\d+\.\s*/, "")}</li>`).join("")}</ul>`
      : `<p>${imp}</p>`;
    parts.push(`<h2>Impression</h2>${html}`);
  }
  return parts.join("");
}

function generateFallbackStructure(
  rawDictation: string, modality: string, studyType: string
): { clinicalHistory: string; findings: string; impression: string; structuredContent: string } {
  const clinicalHistory = "Clinical history as per referral.";
  const findings = rawDictation || "No dictation provided.";
  const impression = `${modality} ${studyType} study reviewed. Please refer to findings above.`;
  return { clinicalHistory, findings, impression, structuredContent: buildHtml(clinicalHistory, findings, impression) };
}

export default router;
