/**
 * Shared template parsing and skeleton HTML generation for the workspace editor.
 */

export interface TemplateSection {
  label: string;
  subsections?: string[];
}

export function parseTemplateSections(blocks: string): TemplateSection[] {
  try {
    const parsed: unknown = JSON.parse(blocks);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      (parsed as Record<string, unknown>).version === 2 &&
      "sections" in parsed
    ) {
      const sections = (parsed as { sections: Array<{ label?: string; subsections?: Array<{ label?: string }> }> })
        .sections;
      if (!Array.isArray(sections)) return [];
      return sections.map((s) => ({
        label: String(s.label || "").trim(),
        subsections: Array.isArray(s.subsections)
          ? s.subsections.map((sub) => String(sub.label || "").trim()).filter(Boolean)
          : undefined,
      })).filter((s) => s.label);
    }
    if (Array.isArray(parsed)) {
      return parsed
        .filter((b: unknown) => typeof b === "object" && b !== null && "label" in b)
        .map((b: unknown) => ({ label: String((b as Record<string, unknown>).label || "").trim() }))
        .filter((s) => s.label);
    }
  } catch {
    /* ignore */
  }
  return [];
}

/** Build empty editor HTML from template section headings. */
export function buildTemplateSkeletonHtml(blocks: string): string {
  const sections = parseTemplateSections(blocks);
  if (sections.length === 0) return "";

  return sections
    .map((section) => {
      const subs = section.subsections?.length
        ? section.subsections.map((sub) => `<h3>${escapeHtml(sub)}</h3><p></p>`).join("")
        : "";
      return `<h2>${escapeHtml(section.label)}</h2>${subs || "<p></p>"}`;
    })
    .join("");
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
