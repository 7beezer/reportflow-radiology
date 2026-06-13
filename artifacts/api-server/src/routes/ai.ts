import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, reportsTable, settingsTable, templatesTable } from "@workspace/db";
import { StructureReportParams, StructureReportBody } from "@workspace/api-zod";
import { logger } from "../lib/logger";

const router: IRouter = Router();

router.post("/reports/:id/structure", async (req, res): Promise<void> => {
  const params = StructureReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = StructureReportBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [report] = await db
    .select()
    .from(reportsTable)
    .where(eq(reportsTable.id, params.data.id));

  if (!report) {
    res.status(404).json({ error: "Report not found" });
    return;
  }

  const settingsRows = await db.select().from(settingsTable).limit(1);
  const settings = settingsRows[0];
  const apiKey = settings?.openrouterApiKey || process.env.OPENROUTER_API_KEY;
  const model = settings?.defaultModel || "meta-llama/llama-3.3-70b-instruct:free";

  const rawDictation = parsed.data.rawDictation;

  let templateContext = "";
  if (parsed.data.templateId) {
    const [tmpl] = await db
      .select()
      .from(templatesTable)
      .where(eq(templatesTable.id, parsed.data.templateId));
    if (tmpl) {
      templateContext = `\nTemplate: ${tmpl.name} (${tmpl.modality})\nBlocks: ${tmpl.blocks}`;
    }
  }

  const systemPrompt = `You are a medical report structuring AI for radiology reports. You will be given a raw dictation transcript from a radiologist and must extract and structure it into a professional radiology report. Return ONLY valid JSON with these exact fields:
{
  "clinicalHistory": "string — clinical history / indication for study",
  "findings": "string — detailed imaging findings organized by system/organ",
  "impression": "string — clinical impression ranked by significance",
  "structuredContent": "string — full formatted report combining all sections"
}

Be precise, professional, and use standard radiology terminology. If a section is not mentioned in the dictation, write 'Not provided.' for that section.${templateContext}`;

  const userPrompt = `Raw dictation transcript:\n${rawDictation}\n\nPatient modality: ${report.modality}\nStudy type: ${report.studyType}`;

  if (!apiKey) {
    const fallback = generateFallbackStructure(rawDictation, report.modality, report.studyType);
    await db
      .update(reportsTable)
      .set({
        clinicalHistory: fallback.clinicalHistory,
        findings: fallback.findings,
        impression: fallback.impression,
        structuredContent: fallback.structuredContent,
        updatedAt: new Date(),
      })
      .where(eq(reportsTable.id, params.data.id));
    res.json(fallback);
    return;
  }

  const FALLBACK_MODELS = [
    "google/gemma-4-31b-it:free",
    "meta-llama/llama-3.2-3b-instruct:free",
  ];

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
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        max_tokens: 4000,
        temperature: 0.2,
      }),
    });
  }

  try {
    let response = await callOpenRouter(model);

    // On rate-limit (429) or overload (529), try fallback models once each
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

    const data = (await response.json()) as {
      choices: Array<{ message: { content: string } }>;
    };

    const content = data.choices[0]?.message?.content;
    if (!content) {
      const fallback = generateFallbackStructure(rawDictation, report.modality, report.studyType);
      res.json(fallback);
      return;
    }

    // Strip markdown code fences if the model wraps its JSON
    const jsonText = content
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```\s*$/, "")
      .trim();

    const structured = JSON.parse(jsonText) as {
      clinicalHistory: string;
      findings: string;
      impression: string;
      structuredContent: string;
    };

    await db
      .update(reportsTable)
      .set({
        clinicalHistory: structured.clinicalHistory,
        findings: structured.findings,
        impression: structured.impression,
        structuredContent: structured.structuredContent,
        updatedAt: new Date(),
      })
      .where(eq(reportsTable.id, params.data.id));

    res.json(structured);
  } catch (err) {
    logger.error({ err }, "Error calling OpenRouter API");
    const fallback = generateFallbackStructure(rawDictation, report.modality, report.studyType);
    res.json(fallback);
  }
});

function generateFallbackStructure(
  rawDictation: string,
  modality: string,
  studyType: string
): { clinicalHistory: string; findings: string; impression: string; structuredContent: string } {
  const clinicalHistory = "Clinical history as per referral.";
  const findings = rawDictation || "No dictation provided.";
  const impression = `${modality} ${studyType} study reviewed. Please refer to findings above.`;
  const structuredContent = `CLINICAL HISTORY:\n${clinicalHistory}\n\nFINDINGS:\n${findings}\n\nIMPRESSION:\n${impression}`;
  return { clinicalHistory, findings, impression, structuredContent };
}

export default router;
