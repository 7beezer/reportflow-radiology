import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, templatesTable } from "@workspace/db";
import {
  GetTemplateParams,
  UpdateTemplateParams,
  UpdateTemplateBody,
  DeleteTemplateParams,
  CreateTemplateBody,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/templates", async (_req, res): Promise<void> => {
  const templates = await db
    .select()
    .from(templatesTable)
    .orderBy(templatesTable.modality, templatesTable.name);
  res.json(templates);
});

router.post("/templates", async (req, res): Promise<void> => {
  const parsed = CreateTemplateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [template] = await db
    .insert(templatesTable)
    .values({
      name: parsed.data.name,
      modality: parsed.data.modality,
      description: parsed.data.description ?? null,
      blocks: parsed.data.blocks ?? "[]",
      isDefault: parsed.data.isDefault ?? false,
    })
    .returning();

  res.status(201).json(template);
});

router.get("/templates/:id", async (req, res): Promise<void> => {
  const params = GetTemplateParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [template] = await db
    .select()
    .from(templatesTable)
    .where(eq(templatesTable.id, params.data.id));

  if (!template) {
    res.status(404).json({ error: "Template not found" });
    return;
  }

  res.json(template);
});

router.patch("/templates/:id", async (req, res): Promise<void> => {
  const params = UpdateTemplateParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateTemplateBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [existing] = await db
    .select({ isDefault: templatesTable.isDefault })
    .from(templatesTable)
    .where(eq(templatesTable.id, params.data.id));

  if (!existing) {
    res.status(404).json({ error: "Template not found" });
    return;
  }

  if (existing.isDefault) {
    res.status(403).json({ error: "Cannot edit system templates" });
    return;
  }

  const [template] = await db
    .update(templatesTable)
    .set(parsed.data)
    .where(eq(templatesTable.id, params.data.id))
    .returning();

  res.json(template);
});

router.delete("/templates/:id", async (req, res): Promise<void> => {
  const params = DeleteTemplateParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [existing] = await db
    .select({ isDefault: templatesTable.isDefault })
    .from(templatesTable)
    .where(eq(templatesTable.id, params.data.id));

  if (!existing) {
    res.status(404).json({ error: "Template not found" });
    return;
  }

  if (existing.isDefault) {
    res.status(403).json({ error: "Cannot delete system templates" });
    return;
  }

  await db.delete(templatesTable).where(eq(templatesTable.id, params.data.id));

  res.sendStatus(204);
});

export default router;
