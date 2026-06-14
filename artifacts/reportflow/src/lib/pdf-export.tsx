/**
 * Professional PDF export using @react-pdf/renderer.
 * Produces a proper vector PDF (not a screenshot).
 * Parses the HTML structured content to extract sections cleanly.
 */

import React from "react";
import {
  Document, Font, Image, Page, StyleSheet, Text, View, pdf,
} from "@react-pdf/renderer";
import type { Report, Settings } from "./backend";

Font.register({
  family: "Georgia",
  fonts: [
    { src: "https://fonts.gstatic.com/s/librebaskerville/v14/kmKnZrc3Hgbbcjq75U4uslyuy4kn0qNZaxM.woff2", fontWeight: "normal" },
    { src: "https://fonts.gstatic.com/s/librebaskerville/v14/kmKiZrc3Hgbbcjq75U4uslyuy4kn0pNeYRI4CN2V.woff2", fontWeight: "bold" },
  ],
});

const C = {
  primary: "#0f5099",
  headerBg: "#f8fafc",
  headerBorder: "#e2e8f0",
  headerText: "#1e293b",
  headerMuted: "#64748b",
  sectionTitle: "#0f5099",
  border: "#e2e8f0",
  muted: "#64748b",
  text: "#1e293b",
  impressionBg: "#eff6ff",
  impressionBorder: "#bfdbfe",
  subheading: "#374151",
};

const S = StyleSheet.create({
  page: { fontFamily: "Helvetica", fontSize: 10, color: C.text, backgroundColor: "#ffffff", paddingBottom: 40 },
  headerImage: { width: "100%", maxHeight: 100, objectFit: "contain", objectPosition: "center" },
  headerBar: { backgroundColor: C.headerBg, borderBottomWidth: 1, borderBottomColor: C.headerBorder, paddingHorizontal: 36, paddingVertical: 16, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  headerTitle: { fontSize: 16, fontWeight: "bold", color: C.headerText, letterSpacing: 0.5 },
  headerSubtitle: { fontSize: 10, color: C.headerMuted, marginTop: 2 },
  headerBadge: { backgroundColor: "#e2e8f0", borderRadius: 4, paddingHorizontal: 8, paddingVertical: 3, marginTop: 2 },
  headerBadgeText: { fontSize: 9, color: C.headerMuted, textTransform: "uppercase", letterSpacing: 0.5 },
  body: { paddingHorizontal: 36, paddingTop: 24 },
  patientGrid: { flexDirection: "row", flexWrap: "wrap", marginBottom: 20, borderBottomWidth: 1, borderBottomColor: C.border, paddingBottom: 16 },
  patientCell: { width: "50%", marginBottom: 10 },
  cellLabel: { fontSize: 8, color: C.muted, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 2 },
  cellValue: { fontSize: 10, fontWeight: "bold", color: C.text },
  section: { marginBottom: 16 },
  sectionTitle: { fontSize: 8, color: C.sectionTitle, textTransform: "uppercase", letterSpacing: 1.2, fontWeight: "bold", marginBottom: 5, paddingBottom: 4, borderBottomWidth: 1.5, borderBottomColor: C.sectionTitle },
  subTitle: { fontSize: 9, fontWeight: "bold", color: C.subheading, marginTop: 6, marginBottom: 2 },
  sectionText: { fontSize: 10, lineHeight: 1.6, color: C.text },
  bulletRow: { flexDirection: "row", marginBottom: 2 },
  bullet: { fontSize: 10, color: C.text, width: 14 },
  bulletText: { fontSize: 10, lineHeight: 1.6, color: C.text, flex: 1 },
  impressionBox: { backgroundColor: C.impressionBg, borderLeftWidth: 3, borderLeftColor: C.primary, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 4 },
  impressionTitle: { fontSize: 8, color: C.primary, textTransform: "uppercase", letterSpacing: 1.2, fontWeight: "bold", marginBottom: 5 },
  footer: { marginTop: 24, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", borderTopWidth: 1, borderTopColor: C.border, paddingTop: 16 },
  signatureBlock: { alignItems: "flex-start" },
  signatureImage: { height: 50, maxWidth: 180, objectFit: "contain", marginBottom: 4 },
  signatureName: { fontSize: 10, fontWeight: "bold", color: C.text },
  signatureCredentials: { fontSize: 9, color: C.muted },
  footerRight: { alignItems: "flex-end" },
  footerDate: { fontSize: 9, color: C.muted },
  watermark: { fontSize: 9, color: "#16a34a", fontWeight: "bold" },
  pageNumber: { position: "absolute", bottom: 18, right: 36, fontSize: 8, color: C.muted },
});

// ── HTML parsing ──────────────────────────────────────────────────────────────

interface HtmlNode {
  type: "h2" | "h3" | "p" | "li" | "text";
  content: string;
}

function parseHtmlToNodes(html: string): HtmlNode[] {
  const nodes: HtmlNode[] = [];

  // Strip inline formatting tags (strong, em, b, i, u, span, mark, code) — keep their text
  // This prevents mid-sentence line breaks caused by inline tags splitting text nodes in the PDF
  const deformatted = html.replace(/<\/?(strong|em|b|i|u|s|mark|code|span)[^>]*>/gi, "");

  // Normalize block-level endings to newlines / sentinels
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

  // Split into structural tokens: h2, h3, li, and strip remaining tags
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

interface Section { heading: string; nodes: HtmlNode[] }

function parseSections(html: string): Section[] {
  const nodes = parseHtmlToNodes(html || "");
  const sections: Section[] = [];
  let current: Section | null = null;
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

function textOf(nodes: HtmlNode[]): string {
  return nodes.map(n => n.content).join("\n").trim() || "Not provided.";
}

function renderSectionBody(nodes: HtmlNode[], subTitleStyle: typeof S.subTitle = S.subTitle) {
  if (nodes.length === 0) return <Text style={S.sectionText}>Not provided.</Text>;

  // Render nodes with proper text grouping — merge adjacent text nodes into one
  // paragraph, but split on double-newlines to preserve paragraph breaks.
  const rendered: React.ReactNode[] = [];
  let textBuffer: string[] = [];

  const flushBuffer = (key: string) => {
    if (textBuffer.length === 0) return;
    const rawCombined = textBuffer.join("\n");
    const paragraphs = rawCombined
      .split(/\n\n+/)
      .map(p => p.replace(/\n/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    paragraphs.forEach((p, idx) => {
      rendered.push(<Text key={`${key}-${idx}`} style={S.sectionText}>{p}</Text>);
    });
    textBuffer = [];
  };

  nodes.forEach((n, i) => {
    if (n.type === "h3") {
      flushBuffer(`buf-${i}`);
      rendered.push(<Text key={i} style={subTitleStyle}>{n.content}</Text>);
    } else if (n.type === "li") {
      flushBuffer(`buf-${i}`);
      rendered.push(
        <View key={i} style={S.bulletRow}>
          <Text style={S.bullet}>•</Text>
          <Text style={S.bulletText}>{n.content}</Text>
        </View>
      );
    } else {
      textBuffer.push(n.content);
    }
  });
  flushBuffer("buf-end");

  return <>{rendered}</>;
}

function formatDate(dateStr: string): string {
  try { return new Date(dateStr).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }); }
  catch { return dateStr; }
}

// ── PDF Document ──────────────────────────────────────────────────────────────

interface TemplateStyleOverrides {
  h2Color?: string; h2Bold?: boolean; h2Italic?: boolean; h2Underline?: boolean; h2AllCaps?: boolean;
  h3Color?: string; h3Bold?: boolean; h3Italic?: boolean; h3Underline?: boolean; h3AllCaps?: boolean;
}

function parseTemplateOverrides(blocks: string): TemplateStyleOverrides | null {
  try {
    const p = JSON.parse(blocks) as Record<string, unknown>;
    if (p?.version !== 2) return null;
    const s2 = (p.sectionStyle || {}) as Record<string, unknown>;
    const s3 = (p.subsectionStyle || {}) as Record<string, unknown>;
    return {
      h2Color: s2.color ? String(s2.color) : undefined,
      h2Bold: Boolean(s2.bold),
      h2Italic: Boolean(s2.italic),
      h2Underline: Boolean(s2.underline),
      h2AllCaps: Boolean(s2.allCaps),
      h3Color: s3.color ? String(s3.color) : undefined,
      h3Bold: Boolean(s3.bold),
      h3Italic: Boolean(s3.italic),
      h3Underline: Boolean(s3.underline),
      h3AllCaps: Boolean(s3.allCaps),
    };
  } catch { return null; }
}

interface ReportPDFProps {
  report: Report; settings: Settings;
  headerImage?: string | null; signature?: string | null;
  templateOverrides?: TemplateStyleOverrides | null;
}

function ReportPDFDoc({ report, settings, headerImage, signature, templateOverrides }: ReportPDFProps) {
  const clinicName = settings.clinicName || "Radiology Department";
  const radiologistName = settings.radiologistName || "";
  const credentials = settings.radiologistCredentials || "";

  // Build dynamic styles from template overrides
  const sectionTitleStyle = (templateOverrides ? {
    ...S.sectionTitle,
    color: templateOverrides.h2Color || C.sectionTitle,
    fontWeight: templateOverrides.h2Bold !== false ? "bold" : "normal",
    fontStyle: templateOverrides.h2Italic ? "italic" : "normal",
    textDecoration: templateOverrides.h2Underline ? "underline" : "none",
    textTransform: templateOverrides.h2AllCaps !== false ? "uppercase" : "none",
    borderBottomColor: templateOverrides.h2Color || C.sectionTitle,
  } : S.sectionTitle) as typeof S.sectionTitle;

  const subTitleStyle = (templateOverrides ? {
    ...S.subTitle,
    color: templateOverrides.h3Color || C.subheading,
    fontWeight: templateOverrides.h3Bold ? "bold" : "normal",
    fontStyle: templateOverrides.h3Italic ? "italic" : "normal",
    textDecoration: templateOverrides.h3Underline ? "underline" : "none",
    textTransform: templateOverrides.h3AllCaps ? "uppercase" : "none",
  } : S.subTitle) as typeof S.subTitle;

  // Parse HTML structured content into labelled sections
  const sections = report.structuredContent
    ? parseSections(report.structuredContent)
    : [
      { heading: "Clinical History", nodes: [{ type: "text" as const, content: report.clinicalHistory || "Not provided." }] },
      { heading: "Findings", nodes: [{ type: "text" as const, content: report.findings || "Not provided." }] },
      { heading: "Impression", nodes: [{ type: "text" as const, content: report.impression || "Not provided." }] },
    ];

  // Find impression section for special rendering
  const impressionSection = sections.find(s => /impression/i.test(s.heading));
  const mainSections = sections.filter(s => !/impression/i.test(s.heading));

  return (
    <Document title={`Radiology Report — ${report.patientName}`} author={radiologistName} creator="ReportFlow Radiology">
      <Page size="A4" style={S.page}>
        {headerImage && <Image src={headerImage} style={S.headerImage} />}

        <View style={S.headerBar}>
          <View>
            <Text style={S.headerTitle}>Radiology Report</Text>
            <Text style={S.headerSubtitle}>{report.modality} — {report.studyType}</Text>
          </View>
          <View>
            <Text style={S.headerSubtitle}>{clinicName}</Text>
            <View style={S.headerBadge}>
              <Text style={S.headerBadgeText}>{report.status}</Text>
            </View>
          </View>
        </View>

        <View style={S.body}>
          {/* Patient grid */}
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

          {/* Main sections */}
          {mainSections.map((sec) => (
            <View key={sec.heading} style={S.section}>
              <Text style={sectionTitleStyle}>{sec.heading.toUpperCase()}</Text>
              {renderSectionBody(sec.nodes, subTitleStyle)}
            </View>
          ))}

          {/* Impression — highlighted box, kept together on one page */}
          {impressionSection && (
            <View style={[S.section, S.impressionBox]} wrap={false}>
              <Text style={S.impressionTitle}>{impressionSection.heading.toUpperCase()}</Text>
              {renderSectionBody(impressionSection.nodes, subTitleStyle)}
            </View>
          )}

          {/* Footer */}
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
  report: Report, settings: Settings,
  headerImage?: string | null, signature?: string | null,
  templateBlocks?: string | null,
): Promise<void> {
  const templateOverrides = templateBlocks ? parseTemplateOverrides(templateBlocks) : null;
  const blob = await pdf(<ReportPDFDoc report={report} settings={settings} headerImage={headerImage} signature={signature} templateOverrides={templateOverrides} />).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Report_${report.patientId}_${report.studyDate}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

export { ReportPDFDoc };
