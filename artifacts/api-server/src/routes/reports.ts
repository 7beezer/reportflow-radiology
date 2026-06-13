import { Router, type IRouter } from "express";
import { eq, desc, sql, ilike, and } from "drizzle-orm";
import { db, reportsTable } from "@workspace/db";
import {
  ListReportsQueryParams,
  CreateReportBody,
  GetReportParams,
  UpdateReportParams,
  UpdateReportBody,
  DeleteReportParams,
  FinalizeReportParams,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/reports", async (req, res): Promise<void> => {
  const parsed = ListReportsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { status, modality, search } = parsed.data;

  const conditions = [];
  if (status && status !== "all") {
    conditions.push(eq(reportsTable.status, status));
  }
  if (modality) {
    conditions.push(eq(reportsTable.modality, modality));
  }
  if (search) {
    conditions.push(
      sql`(${ilike(reportsTable.patientName, `%${search}%`)} OR ${ilike(reportsTable.patientId, `%${search}%`)})`
    );
  }

  const reports = await db
    .select()
    .from(reportsTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(reportsTable.createdAt));

  res.json(reports);
});

router.post("/reports", async (req, res): Promise<void> => {
  const parsed = CreateReportBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [report] = await db
    .insert(reportsTable)
    .values({
      patientName: parsed.data.patientName,
      patientId: parsed.data.patientId,
      studyType: parsed.data.studyType,
      modality: parsed.data.modality,
      studyDate: parsed.data.studyDate,
      templateId: parsed.data.templateId ?? null,
      rawDictation: parsed.data.rawDictation ?? null,
      status: "draft",
    })
    .returning();

  res.status(201).json(report);
});

router.get("/reports/stats", async (_req, res): Promise<void> => {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfToday.getDate() - startOfToday.getDay());

  const allReports = await db.select().from(reportsTable).orderBy(desc(reportsTable.createdAt));

  const total = allReports.length;
  const drafts = allReports.filter((r) => r.status === "draft").length;
  const finalized = allReports.filter((r) => r.status === "finalized").length;

  const modalityMap: Record<string, number> = {};
  for (const r of allReports) {
    modalityMap[r.modality] = (modalityMap[r.modality] ?? 0) + 1;
  }
  const byModality = Object.entries(modalityMap).map(([modality, count]) => ({
    modality,
    count,
  }));

  const recentActivity = allReports.slice(0, 10);

  res.json({ total, drafts, finalized, byModality, recentActivity });
});

router.get("/reports/:id", async (req, res): Promise<void> => {
  const params = GetReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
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

  res.json(report);
});

router.patch("/reports/:id", async (req, res): Promise<void> => {
  const params = UpdateReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateReportBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const updateData: Partial<typeof reportsTable.$inferInsert> = {
    ...parsed.data,
    updatedAt: new Date(),
  };

  const [report] = await db
    .update(reportsTable)
    .set(updateData)
    .where(eq(reportsTable.id, params.data.id))
    .returning();

  if (!report) {
    res.status(404).json({ error: "Report not found" });
    return;
  }

  res.json(report);
});

router.delete("/reports/:id", async (req, res): Promise<void> => {
  const params = DeleteReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [report] = await db
    .delete(reportsTable)
    .where(eq(reportsTable.id, params.data.id))
    .returning();

  if (!report) {
    res.status(404).json({ error: "Report not found" });
    return;
  }

  res.sendStatus(204);
});

router.patch("/reports/:id/finalize", async (req, res): Promise<void> => {
  const params = FinalizeReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [report] = await db
    .update(reportsTable)
    .set({ status: "finalized", updatedAt: new Date() })
    .where(eq(reportsTable.id, params.data.id))
    .returning();

  if (!report) {
    res.status(404).json({ error: "Report not found" });
    return;
  }

  res.json(report);
});

export default router;
