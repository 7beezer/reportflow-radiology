import { pgTable, text, serial, integer, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const reportsTable = pgTable("reports", {
  id: serial("id").primaryKey(),
  patientName: text("patient_name").notNull(),
  patientId: text("patient_id").notNull(),
  studyType: text("study_type").notNull(),
  modality: text("modality").notNull(),
  studyDate: text("study_date").notNull(),
  status: text("status").notNull().default("draft"),
  rawDictation: text("raw_dictation"),
  structuredContent: text("structured_content"),
  clinicalHistory: text("clinical_history"),
  findings: text("findings"),
  impression: text("impression"),
  templateId: integer("template_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertReportSchema = createInsertSchema(reportsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertReport = z.infer<typeof insertReportSchema>;
export type Report = typeof reportsTable.$inferSelect;
