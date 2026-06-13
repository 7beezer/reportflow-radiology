import { pgTable, text, serial, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const settingsTable = pgTable("settings", {
  id: serial("id").primaryKey(),
  clinicName: text("clinic_name").notNull().default("My Clinic"),
  clinicLogo: text("clinic_logo"),
  radiologistName: text("radiologist_name"),
  radiologistCredentials: text("radiologist_credentials"),
  signature: text("signature"),
  openrouterApiKey: text("openrouter_api_key"),
  defaultModel: text("default_model").default("openai/gpt-4o"),
});

export const insertSettingsSchema = createInsertSchema(settingsTable).omit({ id: true });
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settingsTable.$inferSelect;
