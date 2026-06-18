/**
 * Professional PDF export using @react-pdf/renderer.
 * Produces a proper vector PDF (not a screenshot).
 * Parses the HTML structured content to extract sections cleanly.
 */

import React from "react";
import {
  Document, Image, Page, StyleSheet, Text, View, pdf,
} from "@react-pdf/renderer";
import type { Report, Settings } from "./backend";
import { isTauri, savePdfBytes } from "./backend";

// ── Header style themes ────────────────────────────────────────────────────────

export type HeaderStyle = "classic-blue" | "slate" | "forest" | "crimson" | "minimal";

export interface HeaderTheme {
  label: string;
  htmlClass: string;
  titleClass: string;
  subtitleClass: string;
  badgeClass: string;
  badgeTextFinalized: string;
  badgeTextDraft: string;
  pdfBg: string;
  pdfText: string;
  pdfSubtitle: string;
  pdfBorderBottom?: string;
  pdfBadgeBg: string;
  pdfBadgeText: string;
  minimal?: boolean;
}

export const HEADER_THEMES: Record<HeaderStyle, HeaderTheme> = {
  "classic-blue": {
    label: "Classic Blue",
    htmlClass: "bg-[#0f5099] text-white",
    titleClass: "text-white",
    subtitleClass: "text-white/75",
    badgeClass: "bg-white/20 text-white border-white/30",
    badgeTextFinalized: "bg-green-500/20 text-green-100 border-green-400/30",
    badgeTextDraft: "bg-white/20 text-white border-white/30",
    pdfBg: "#0f5099",
    pdfText: "#ffffff",
    pdfSubtitle: "rgba(255,255,255,0.75)",
    pdfBadgeBg: "rgba(255,255,255,0.18)",
    pdfBadgeText: "#ffffff",
  },
  "slate": {
    label: "Slate",
    htmlClass: "bg-slate-50 border-b border-slate-200",
    titleClass: "text-slate-900",
    subtitleClass: "text-slate-500",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
    badgeTextFinalized: "bg-green-50 text-green-700 border-green-200",
    badgeTextDraft: "bg-slate-100 text-slate-600 border-slate-200",
    pdfBg: "#f8fafc",
    pdfText: "#1e293b",
    pdfSubtitle: "#64748b",
    pdfBorderBottom: "#e2e8f0",
    pdfBadgeBg: "#e2e8f0",
    pdfBadgeText: "#475569",
  },
  "forest": {
    label: "Forest",
    htmlClass: "bg-emerald-900 text-white",
    titleClass: "text-white",
    subtitleClass: "text-white/75",
    badgeClass: "bg-white/20 text-white border-white/30",
    badgeTextFinalized: "bg-green-400/20 text-green-100 border-green-400/30",
    badgeTextDraft: "bg-white/20 text-white border-white/30",
    pdfBg: "#064e3b",
    pdfText: "#ffffff",
    pdfSubtitle: "rgba(255,255,255,0.75)",
    pdfBadgeBg: "rgba(255,255,255,0.15)",
    pdfBadgeText: "#ffffff",
  },
  "crimson": {
    label: "Crimson",
    htmlClass: "bg-red-900 text-white",
    titleClass: "text-white",
    subtitleClass: "text-white/75",
    badgeClass: "bg-white/20 text-white border-white/30",
    badgeTextFinalized: "bg-pink-400/20 text-pink-100 border-pink-400/30",
    badgeTextDraft: "bg-white/20 text-white border-white/30",
    pdfBg: "#7f1d1d",
    pdfText: "#ffffff",
    pdfSubtitle: "rgba(255,255,255,0.75)",
    pdfBadgeBg: "rgba(255,255,255,0.15)",
    pdfBadgeText: "#ffffff",
  },
  "minimal": {
    label: "Minimal",
    htmlClass: "border-b border-slate-100",
    titleClass: "text-slate-900",
    subtitleClass: "text-slate-400",
    badgeClass: "bg-slate-50 text-slate-500 border-slate-200",
    badgeTextFinalized: "bg-green-50 text-green-600 border-green-200",
    badgeTextDraft: "bg-slate-50 text-slate-500 border-slate-200",
    pdfBg: "transparent",
    pdfText: "#1e293b",
    pdfSubtitle: "#94a3b8",
    pdfBorderBottom: "#f1f5f9",
    pdfBadgeBg: "#f1f5f9",
    pdfBadgeText: "#64748b",
    minimal: true,
  },
};

export function getHeaderStyle(): HeaderStyle {
  const stored = localStorage.getItem("reportflow:headerStyle") as HeaderStyle | null;
  if (stored && stored in HEADER_THEMES) return stored;
  return "classic-blue";
}

// ── Colours & Styles ───────────────────────────────────────────────────────────

const C = {
  primary: "#0f5099",
  border: "#e2e8f0",
  muted: "#64748b",
  text: "#1e293b",
  impressionBg: "#eff6ff",
  impressionBorder: "#3b82f6",
  sectionTitle: "#0f5099",
  subheading: "#374151",
};

const PAGE_PAD = 36;

// Match heading sizes to web view (text-sm = 14px ≈ 10.5pt at 96dpi, using ~11pt for PDF)
const H2_SIZE = 11;
const H2_LS = 0.8;
const H3_SIZE = 10;
const BODY_SIZE = 10;

const S = StyleSheet.create({
  page: {
    fontFamily: "Times-Roman",
    fontSize: BODY_SIZE,
    color: C.text,
    backgroundColor: "#ffffff",
    paddingHorizontal: PAGE_PAD,
    paddingTop: PAGE_PAD,
    paddingBottom: 48,
  },
  headerImage: {
    width: "auto",
    maxHeight: 100,
    objectFit: "contain",
    objectPosition: "center",
    marginLeft: -PAGE_PAD,
    marginRight: -PAGE_PAD,
    marginTop: -PAGE_PAD,
  },
  headerBar: {
    paddingHorizontal: PAGE_PAD,
    paddingVertical: 16,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginLeft: -PAGE_PAD,
    marginRight: -PAGE_PAD,
    marginTop: -PAGE_PAD,
  },
  headerTitle: { fontSize: 16, fontWeight: "bold", letterSpacing: 0.5, fontFamily: "Helvetica" },
  headerSubtitle: { fontSize: BODY_SIZE, marginTop: 2, fontFamily: "Helvetica" },
  headerBadge: { borderRadius: 4, paddingHorizontal: 8, paddingVertical: 3, marginTop: 2 },
  headerBadgeText: { fontSize: 9, textTransform: "uppercase", letterSpacing: 0.5 },
  body: { paddingTop: 20 },
  patientGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
    paddingBottom: 12,
  },
  patientCell: { width: "50%", marginBottom: 8 },
  cellLabel: { fontSize: 7.5, color: C.muted, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 2, fontFamily: "Helvetica" },
  cellValue: { fontSize: BODY_SIZE, fontWeight: "bold", color: C.text, fontFamily: "Helvetica" },
  section: { marginBottom: 14 },
  sectionTitle: {
    fontSize: H2_SIZE,
    color: C.sectionTitle,
    textTransform: "uppercase",
    letterSpacing: H2_LS,
    fontWeight: "bold",
    fontFamily: "Helvetica",
    marginBottom: 4,
    paddingBottom: 3,
    borderBottomWidth: 1.5,
    borderBottomColor: C.sectionTitle,
  },
  subTitle: { fontSize: H3_SIZE, fontWeight: "bold", color: C.subheading, marginTop: 6, marginBottom: 2, fontFamily: "Helvetica" },
  sectionText: { fontSize: BODY_SIZE, lineHeight: 1.6, color: C.text, fontFamily: "Times-Roman" },
  bulletRow: { flexDirection: "row", marginBottom: 2 },
  bullet: { fontSize: BODY_SIZE, color: C.text, width: 14 },
  bulletText: { fontSize: BODY_SIZE, lineHeight: 1.6, color: C.text, flex: 1, fontFamily: "Times-Roman" },
  impressionBox: {
    backgroundColor: C.impressionBg,
    borderLeftWidth: 3,
    borderLeftColor: C.impressionBorder,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 4,
  },
  impressionTitle: {
    fontSize: H2_SIZE,
    color: C.primary,
    textTransform: "uppercase",
    letterSpacing: H2_LS,
    fontWeight: "bold",
    fontFamily: "Helvetica",
    marginBottom: 4,
  },
  footer: {
    marginTop: 24,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    borderTopWidth: 1,
    borderTopColor: C.border,
    paddingTop: 16,
  },
  signatureBlock: { alignItems: "flex-start" },
  signatureImage: { height: 50, maxWidth: 180, objectFit: "contain", marginBottom: 4 },
  signatureName: { fontSize: 10, fontWeight: "bold", color: C.text },
  signatureCredentials: { fontSize: 9, color: C.muted },
  footerRight: { alignItems: "flex-end" },
  footerDate: { fontSize: 9, color: C.muted },
  watermark: { fontSize: 9, color: "#16a34a", fontWeight: "bold" },
  pageNumber: { position: "absolute", bottom: 18, right: 0, fontSize: 8, color: C.muted },
});

// ── HTML parsing ──────────────────────────────────────────────────────────────

interface HtmlNode {
  type: "h2" | "h3" | "p" | "li" | "text";
  content: string;
}

function parseHtmlToNodes(html: string): HtmlNode[] {
  const nodes: HtmlNode[] = [];

  const deformatted = html.replace(/<\/?(strong|em|b|i|u|s|mark|code|span)[^>]*>/gi, "");

  const clean = deformatted
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/li>/gi, "__ENDLI__")
    .replace(/<\/ul>/gi, "")
    .replace(/<\/ol>/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  const tokenRe = /<(h2|h3)[^>]*>([\s\S]*?)<\/\1>|<li[^>]*>([\s\S]*?)__ENDLI__|<[^>]+>/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(clean)) !== null) {
    const before = clean.slice(last, m.index).replace(/<[^>]+>/g, "").trim();
    if (before) nodes.push({ type: "text", content: before });
    if (m[1] === "h2") nodes.push({ type: "h2", content: m[2].replace(/<[^>]+>/g, "").trim() });
    else if (m[1] === "h3") nodes.push({ type: "h3", content: m[2].replace(/<[^>]+>/g, "").trim() });
    else if (m[3] !== undefined) nodes.push({ type: "li", content: m[3].replace(/<[^>]+>/g, "").trim() });
    last = m.index + m[0].length;
  }
  const tail = clean.slice(last).replace(/<[^>]+>/g, "").trim();
  if (tail) nodes.push({ type: "text", content: tail });
  return nodes.filter(n => n.content.trim());
}

interface PdfSection { heading: string; nodes: HtmlNode[] }

function parseSections(html: string): PdfSection[] {
  const nodes = parseHtmlToNodes(html || "");
  const sections: PdfSection[] = [];
  let current: PdfSection | null = null;
  for (const node of nodes) {
    if (node.type === "h2") {
      if (current) sections.push(current);
      current = { heading: node.content, nodes: [] };
    } else if (current) {
      current.nodes.push(node);
    }
  }
  if (current) sections.push(current);
  return sections;
}

function renderSectionBody(
  nodes: HtmlNode[],
  subTitleStyle: typeof S.subTitle = S.subTitle,
  bodyTextStyle: typeof S.sectionText = S.sectionText,
  bulletStyle: typeof S.bullet = S.bullet,
  bulletTextStyle: typeof S.bulletText = S.bulletText,
) {
  if (nodes.length === 0) return <Text style={bodyTextStyle}>Not provided.</Text>;

  const rendered: React.ReactNode[] = [];
  let textBuffer: string[] = [];
  let pendingH3: string | null = null;

  const flushBuffer = (key: string) => {
    if (textBuffer.length === 0) return;
    const rawCombined = textBuffer.join("\n");
    const paragraphs = rawCombined
      .split(/\n\n+/)
      .map(p => p.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);

    if (pendingH3 !== null) {
      // Keep h3 heading glued to its first paragraph to prevent orphaned headings
      if (paragraphs.length > 0) {
        rendered.push(
          <View key={`h3group-${key}`} wrap={false}>
            <Text style={subTitleStyle}>{pendingH3}</Text>
            <Text style={bodyTextStyle}>{paragraphs[0]}</Text>
          </View>
        );
        paragraphs.slice(1).forEach((p, idx) => {
          rendered.push(<Text key={`${key}-extra-${idx}`} style={bodyTextStyle}>{p}</Text>);
        });
      } else {
        rendered.push(<Text key={`h3only-${key}`} style={subTitleStyle}>{pendingH3}</Text>);
      }
      pendingH3 = null;
    } else {
      paragraphs.forEach((p, idx) => {
        rendered.push(<Text key={`${key}-${idx}`} style={bodyTextStyle}>{p}</Text>);
      });
    }
    textBuffer = [];
  };

  nodes.forEach((n, i) => {
    if (n.type === "h3") {
      flushBuffer(`buf-${i}`);
      pendingH3 = n.content;
    } else if (n.type === "li") {
      flushBuffer(`buf-${i}`);
      if (pendingH3 !== null) {
        rendered.push(<Text key={`h3only-${i}`} style={subTitleStyle}>{pendingH3}</Text>);
        pendingH3 = null;
      }
      rendered.push(
        <View key={i} style={S.bulletRow}>
          <Text style={bulletStyle}>•</Text>
          <Text style={bulletTextStyle}>{n.content}</Text>
        </View>
      );
    } else {
      textBuffer.push(n.content);
    }
  });
  flushBuffer("buf-end");
  if (pendingH3 !== null) {
    rendered.push(<Text key="h3-trailing" style={subTitleStyle}>{pendingH3}</Text>);
  }

  return <>{rendered}</>;
}

function formatDate(dateStr: string): string {
  try { return new Date(dateStr).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }); }
  catch { return dateStr; }
}

// ── Template style overrides ──────────────────────────────────────────────────

interface TemplateStyleOverrides {
  h2Color?: string; h2Bold?: boolean; h2Italic?: boolean; h2Underline?: boolean; h2AllCaps?: boolean;
  h2FontFamily?: string;
  h3Color?: string; h3Bold?: boolean; h3Italic?: boolean; h3Underline?: boolean; h3AllCaps?: boolean;
  h3FontFamily?: string;
  sectionDivider?: boolean;
  impressionBox?: boolean;
  bodyFontFamily?: string;
  bodyColor?: string;
}

/**
 * Map a CSS font-family string to a built-in PDF font name.
 * Built-in PDF fonts: Helvetica, Times-Roman, Courier (and their Bold/Italic variants).
 * Returns Helvetica as default safe fallback.
 */
function cssFamilyToPdf(css: string): string {
  if (!css) return "Helvetica";
  const lower = css.toLowerCase();
  if (lower.includes("georgia") || lower.includes("times") || lower.includes("baskerville")
    || lower.includes("palatino") || lower.includes("garamond") || lower.includes("bookman")
    || lower.includes("serif") || lower.includes("roman")) return "Times-Roman";
  if (lower.includes("courier") || lower.includes("mono") || lower.includes("consolas")
    || lower.includes("monospace") || lower.includes("menlo") || lower.includes("fira code")) return "Courier";
  return "Helvetica";
}

function parseTemplateOverrides(blocks: string): TemplateStyleOverrides | null {
  try {
    const p = JSON.parse(blocks) as Record<string, unknown>;
    if (p?.version !== 2) return null;
    const s2 = (p.sectionStyle || {}) as Record<string, unknown>;
    const s3 = (p.subsectionStyle || {}) as Record<string, unknown>;
    const body = (p.bodyStyle || {}) as Record<string, unknown>;
    return {
      h2Color: s2.color ? String(s2.color) : undefined,
      h2Bold: Boolean(s2.bold),
      h2Italic: Boolean(s2.italic),
      h2Underline: Boolean(s2.underline),
      h2AllCaps: Boolean(s2.allCaps),
      h2FontFamily: (s2.fontFamily as string) || undefined,
      h3Color: s3.color ? String(s3.color) : undefined,
      h3Bold: Boolean(s3.bold),
      h3Italic: Boolean(s3.italic),
      h3Underline: Boolean(s3.underline),
      h3AllCaps: Boolean(s3.allCaps),
      h3FontFamily: (s3.fontFamily as string) || undefined,
      sectionDivider: p.sectionDivider !== false,
      impressionBox: p.impressionBox !== false,
      bodyFontFamily: (body.fontFamily as string) || undefined,
      bodyColor: (body.color as string) || undefined,
    };
  } catch { return null; }
}

// ── PDF Document ──────────────────────────────────────────────────────────────

interface ReportPDFProps {
  report: Report;
  settings: Settings;
  headerImage?: string | null;
  signature?: string | null;
  templateOverrides?: TemplateStyleOverrides | null;
  headerStyle?: HeaderStyle;
}

function ReportPDFDoc({ report, settings, headerImage, signature, templateOverrides, headerStyle = "classic-blue" }: ReportPDFProps) {
  const theme = HEADER_THEMES[headerStyle];
  const clinicName = settings.clinicName || "Radiology Department";
  const radiologistName = settings.radiologistName || "";
  const credentials = settings.radiologistCredentials || "";

  const showDivider = templateOverrides ? templateOverrides.sectionDivider !== false : true;
  const showImpressionBox = templateOverrides ? templateOverrides.impressionBox !== false : true;

  // Map CSS font-family strings to built-in PDF fonts (explicit on every text style
  // to prevent any cross-element bleed in @react-pdf/renderer's layout engine)
  const h2Font = templateOverrides?.h2FontFamily
    ? (cssFamilyToPdf(templateOverrides.h2FontFamily) ?? "Helvetica")
    : "Helvetica";
  const h3Font = templateOverrides?.h3FontFamily
    ? (cssFamilyToPdf(templateOverrides.h3FontFamily) ?? "Helvetica")
    : "Helvetica";
  const bodyFont = templateOverrides?.bodyFontFamily
    ? (cssFamilyToPdf(templateOverrides.bodyFontFamily) ?? "Helvetica")
    : "Helvetica";
  const bodyColor = templateOverrides?.bodyColor || C.text;

  // Every text style has an explicit fontFamily so nothing inherits from siblings
  const bodyTextStyle = {
    ...S.sectionText,
    fontFamily: bodyFont,
    color: bodyColor,
  } as typeof S.sectionText;

  const bulletStyle = {
    ...S.bullet,
    fontFamily: bodyFont,
    color: bodyColor,
  } as typeof S.bullet;

  const bulletTextStyle = {
    ...S.bulletText,
    fontFamily: bodyFont,
    color: bodyColor,
  } as typeof S.bulletText;

  // Section heading (h2) — uses heading font, not body font
  const sectionTitleStyle = {
    ...S.sectionTitle,
    fontFamily: h2Font,
    color: templateOverrides?.h2Color || C.sectionTitle,
    fontWeight: (templateOverrides?.h2Bold !== false ? "bold" : "normal") as "bold" | "normal",
    fontStyle: (templateOverrides?.h2Italic ? "italic" : "normal") as "italic" | "normal",
    textDecoration: templateOverrides?.h2Underline ? "underline" : "none",
    textTransform: (templateOverrides?.h2AllCaps !== false ? "uppercase" : "none") as "uppercase" | "none",
    borderBottomWidth: showDivider ? 1.5 : 0,
    borderBottomColor: showDivider ? (templateOverrides?.h2Color || C.sectionTitle) : undefined,
    paddingBottom: showDivider ? 3 : 0,
  } as unknown as typeof S.sectionTitle;

  const subTitleStyle = {
    ...S.subTitle,
    fontFamily: h3Font,
    color: templateOverrides?.h3Color || C.subheading,
    fontWeight: (templateOverrides?.h3Bold ? "bold" : "normal") as "bold" | "normal",
    fontStyle: (templateOverrides?.h3Italic ? "italic" : "normal") as "italic" | "normal",
    textDecoration: templateOverrides?.h3Underline ? "underline" : "none",
    textTransform: (templateOverrides?.h3AllCaps ? "uppercase" : "none") as "uppercase" | "none",
  } as unknown as typeof S.subTitle;

  const impressionTitleStyle = showImpressionBox && showDivider
    ? S.impressionTitle
    : { ...sectionTitleStyle, borderBottomWidth: 0, paddingBottom: 0 };

  const sections = report.structuredContent
    ? parseSections(report.structuredContent)
    : [
      { heading: "Clinical History", nodes: [{ type: "text" as const, content: report.clinicalHistory || "Not provided." }] },
      { heading: "Findings", nodes: [{ type: "text" as const, content: report.findings || "Not provided." }] },
      { heading: "Impression", nodes: [{ type: "text" as const, content: report.impression || "Not provided." }] },
    ];

  const impressionSection = sections.find(s => /impression/i.test(s.heading));
  const mainSections = sections.filter(s => !/impression/i.test(s.heading));

  const headerBarStyle = {
    ...S.headerBar,
    backgroundColor: theme.pdfBg,
    ...(theme.pdfBorderBottom ? { borderBottomWidth: 1, borderBottomColor: theme.pdfBorderBottom } : {}),
  };
  const titleStyle = { ...S.headerTitle, color: theme.pdfText };
  const subtitleStyle = { ...S.headerSubtitle, color: theme.pdfSubtitle };
  const badgeStyle = { ...S.headerBadge, backgroundColor: theme.pdfBadgeBg };
  const badgeTextStyle = { ...S.headerBadgeText, color: theme.pdfBadgeText };

  return (
    <Document title={`Radiology Report — ${report.patientName}`} author={radiologistName} creator="ReportFlow Radiology">
      <Page size="A4" style={S.page}>
        {headerImage && <Image src={headerImage} style={S.headerImage} />}

        {!theme.minimal && (
          <View style={headerBarStyle}>
            <View>
              <Text style={titleStyle}>Radiology Report</Text>
              <Text style={subtitleStyle}>{report.modality} — {report.studyType}</Text>
            </View>
            <View>
              <Text style={subtitleStyle}>{clinicName}</Text>
              <View style={badgeStyle}>
                <Text style={badgeTextStyle}>{report.status}</Text>
              </View>
            </View>
          </View>
        )}

        <View style={S.body}>
          <View style={S.patientGrid}>
            {[
              { label: "Patient Name", value: report.patientName },
              { label: "Patient ID", value: report.patientId },
              { label: "Modality", value: report.modality },
              { label: "Study Date", value: report.studyDate },
              { label: "Study Type", value: report.studyType },
              { label: "Report Date", value: formatDate(report.createdAt) },
            ].map(({ label, value }) => (
              <View key={label} style={S.patientCell}>
                <Text style={S.cellLabel}>{label}</Text>
                <Text style={S.cellValue}>{value}</Text>
              </View>
            ))}
          </View>

          {mainSections.map((sec) => (
            // minPresenceAhead ensures the section heading + at least 3 lines of content
            // don't get orphaned at the very bottom of a page
            <View key={sec.heading} style={S.section} minPresenceAhead={72}>
              <Text style={sectionTitleStyle}>{sec.heading.toUpperCase()}</Text>
              {renderSectionBody(sec.nodes, subTitleStyle, bodyTextStyle, bulletStyle, bulletTextStyle)}
            </View>
          ))}

          {impressionSection && (
            showImpressionBox ? (
              // minPresenceAhead of 140 keeps the entire impression box together on a page
              // when there's insufficient space; it moves to the next page instead of splitting
              <View style={[S.section, S.impressionBox]} minPresenceAhead={140}>
                <Text style={impressionTitleStyle}>{impressionSection.heading.toUpperCase()}</Text>
                {renderSectionBody(impressionSection.nodes, subTitleStyle, bodyTextStyle, bulletStyle, bulletTextStyle)}
              </View>
            ) : (
              <View style={S.section} minPresenceAhead={72}>
                <Text style={sectionTitleStyle}>{impressionSection.heading.toUpperCase()}</Text>
                {renderSectionBody(impressionSection.nodes, subTitleStyle, bodyTextStyle, bulletStyle, bulletTextStyle)}
              </View>
            )
          )}

          <View style={S.footer}>
            <View style={S.signatureBlock}>
              {signature && <Image src={signature} style={S.signatureImage} />}
              {radiologistName ? (
                <>
                  <Text style={S.signatureName}>{radiologistName}</Text>
                  {credentials && <Text style={S.signatureCredentials}>{credentials}</Text>}
                </>
              ) : null}
            </View>
            <View style={S.footerRight}>
              {report.status === "finalized" && <Text style={S.watermark}>✓ Digitally Signed</Text>}
              <Text style={S.footerDate}>{formatDate(report.updatedAt)}</Text>
            </View>
          </View>
        </View>

        <Text style={S.pageNumber} render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} fixed />
      </Page>
    </Document>
  );
}

export async function downloadReportPDF(
  report: Report,
  settings: Settings,
  headerImage?: string | null,
  signature?: string | null,
  templateBlocks?: string | null,
  headerStyle?: HeaderStyle,
): Promise<void> {
  const templateOverrides = templateBlocks ? parseTemplateOverrides(templateBlocks) : null;
  const resolvedStyle = headerStyle ?? getHeaderStyle();
  const filename = `Report_${report.patientId}_${report.studyDate}.pdf`;

  const doc = (
    <ReportPDFDoc
      report={report}
      settings={settings}
      headerImage={headerImage}
      signature={signature}
      templateOverrides={templateOverrides}
      headerStyle={resolvedStyle}
    />
  );

  // Yield to the UI thread before heavy layout (prevents WebView2 hang)
  await new Promise((r) => setTimeout(r, 0));

  const blob = await Promise.race([
    pdf(doc).toBlob(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("PDF generation timed out after 90 seconds")), 90_000)
    ),
  ]);

  if (isTauri()) {
    const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
    await savePdfBytes(filename, bytes);
    return;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export { ReportPDFDoc };
