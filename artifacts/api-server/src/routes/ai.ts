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
  const templateId = parsed.data.templateId ?? report.templateId ?? undefined;
  if (templateId) {
    const [tmpl] = await db.select().from(templatesTable).where(eq(templatesTable.id, templateId));
    if (tmpl) {
      let extra = "";
      try {
        const blocks = JSON.parse(tmpl.blocks) as Array<{ type?: string; label?: string; content?: string }>;
        const instrBlock = blocks.find(b => b.type === "instructions");
        const sectionLabels = blocks.filter(b => b.label).map(b => b.label).join(", ");
        if (instrBlock?.content) extra = `\nInstructions: ${instrBlock.content}`;
        else if (sectionLabels) extra = `\nExpected sections: ${sectionLabels}`;
      } catch { /* skip */ }
      templateContext = `\n\nTemplate in use: "${tmpl.name}" (${tmpl.modality})${extra}`;
    }
  }

  const systemPrompt = `You are a medical report structuring AI for radiology. Given a raw dictation transcript, produce a professional structured radiology report.

Return ONLY valid JSON — no markdown fences, no explanation:
{
  "clinicalHistory": "plain text — clinical indication / history",
  "findings": "plain text — detailed imaging findings by system/organ",
  "impression": "plain text — numbered clinical impressions by significance",
  "structuredContent": "HTML string. Rules: use ONLY <h2> for section headings (Clinical History, Findings, Impression), <h3> for organ/system sub-headings inside Findings, <p> for paragraphs, <ul><li> for lists, <strong> for key terms. No inline styles. Example: <h2>Clinical History</h2><p>Abdominal pain.</p><h2>Findings</h2><h3>Liver</h3><p>Normal.</p><h2>Impression</h2><p>1. No acute findings.</p>"
}

Rules:
- clinicalHistory/findings/impression are plain text (no HTML).
- structuredContent MUST start with a <h2> tag, every section MUST have a <h2> heading.
- Use standard radiology terminology. Number impression items (1. 2. 3.).
- If a section is not in the dictation, write "Not provided." for it.${templateContext}`;

  const userPrompt = `Modality: ${report.modality}\nStudy type: ${report.studyType}\n\nDictation:\n${rawDictation}`;

  if (!apiKey) {
    const fallback = generateFallbackStructure(rawDictation, report.modality, report.studyType);
    await db.update(reportsTable).set({ ...fallback, updatedAt: new Date() }).where(eq(reportsTable.id, params.data.id));
    res.json(fallback);
    return;
  }

  const FALLBACK_MODELS = ["google/gemma-4-31b-it:free", "meta-llama/llama-3.2-3b-instruct:free"];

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

  try {
    let response = await callOpenRouter(model);

    if (response.status === 429 || response.status === 529) {
      req.log.warn({ status: response.status, model }, "Primary model rate-limited, trying fallbacks");
      for (const fallbackModel of FALLBACK_MODELS) {
        if (fallbackModel === model) continue;
        response = await callOpenRouter(fallbackModel);
        if (response.ok) break;
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      req.log.error({ status: response.status, error: errorText }, "OpenRouter API error");
      const fallback = generateFallbackStructure(rawDictation, report.modality, report.studyType);
      res.json(fallback);
      return;
    }

    const data = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    const content = data.choices[0]?.message?.content;
    if (!content) { res.json(generateFallbackStructure(rawDictation, report.modality, report.studyType)); return; }

    const jsonText = content.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    const structured = JSON.parse(jsonText) as { clinicalHistory: string; findings: string; impression: string; structuredContent: string };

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
    res.json(generateFallbackStructure(rawDictation, report.modality, report.studyType));
  }
});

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
