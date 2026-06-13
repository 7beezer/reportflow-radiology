/**
 * Professional PDF export using @react-pdf/renderer.
 * Produces a proper vector PDF (not a screenshot).
 */

import {
  Document,
  Font,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  pdf,
} from "@react-pdf/renderer";
import type { Report, Settings } from "./backend";

// Register a reliable serif font for the report body
Font.register({
  family: "Georgia",
  fonts: [
    {
      src: "https://fonts.gstatic.com/s/librebaskerville/v14/kmKnZrc3Hgbbcjq75U4uslyuy4kn0qNZaxM.woff2",
      fontWeight: "normal",
    },
    {
      src: "https://fonts.gstatic.com/s/librebaskerville/v14/kmKiZrc3Hgbbcjq75U4uslyuy4kn0pNeYRI4CN2V.woff2",
      fontWeight: "bold",
    },
  ],
});

const colors = {
  primary: "#0f5099",
  headerBg: "#0f5099",
  headerText: "#ffffff",
  sectionTitle: "#0f5099",
  border: "#e2e8f0",
  muted: "#64748b",
  text: "#1e293b",
  impressionBg: "#eff6ff",
  impressionBorder: "#bfdbfe",
};

const styles = StyleSheet.create({
  page: {
    fontFamily: "Helvetica",
    fontSize: 10,
    color: colors.text,
    backgroundColor: "#ffffff",
    paddingTop: 0,
    paddingBottom: 40,
  },
  headerImage: {
    width: "100%",
    maxHeight: 100,
    objectFit: "contain",
    objectPosition: "center",
    marginBottom: 0,
  },
  headerBar: {
    backgroundColor: colors.headerBg,
    paddingHorizontal: 36,
    paddingVertical: 16,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "bold",
    color: colors.headerText,
    letterSpacing: 0.5,
  },
  headerSubtitle: {
    fontSize: 10,
    color: "#93c5fd",
    marginTop: 2,
  },
  headerBadge: {
    backgroundColor: "rgba(255,255,255,0.15)",
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 2,
  },
  headerBadgeText: {
    fontSize: 9,
    color: colors.headerText,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  body: {
    paddingHorizontal: 36,
    paddingTop: 24,
  },
  patientGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 20,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingBottom: 16,
  },
  patientCell: {
    width: "50%",
    marginBottom: 10,
  },
  cellLabel: {
    fontSize: 8,
    color: colors.muted,
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginBottom: 2,
  },
  cellValue: {
    fontSize: 10,
    fontWeight: "bold",
    color: colors.text,
  },
  section: {
    marginBottom: 18,
  },
  sectionTitle: {
    fontSize: 8,
    color: colors.sectionTitle,
    textTransform: "uppercase",
    letterSpacing: 1.2,
    fontWeight: "bold",
    marginBottom: 6,
    paddingBottom: 4,
    borderBottomWidth: 1.5,
    borderBottomColor: colors.sectionTitle,
  },
  sectionText: {
    fontSize: 10,
    lineHeight: 1.6,
    color: colors.text,
  },
  impressionBox: {
    backgroundColor: colors.impressionBg,
    borderLeftWidth: 3,
    borderLeftColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 4,
  },
  impressionTitle: {
    fontSize: 8,
    color: colors.primary,
    textTransform: "uppercase",
    letterSpacing: 1.2,
    fontWeight: "bold",
    marginBottom: 6,
  },
  impressionText: {
    fontSize: 10,
    lineHeight: 1.6,
    color: colors.text,
  },
  divider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginVertical: 16,
  },
  footer: {
    marginTop: 24,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 16,
  },
  signatureBlock: {
    alignItems: "flex-start",
  },
  signatureImage: {
    height: 50,
    maxWidth: 180,
    objectFit: "contain",
    marginBottom: 4,
  },
  signatureName: {
    fontSize: 10,
    fontWeight: "bold",
    color: colors.text,
  },
  signatureCredentials: {
    fontSize: 9,
    color: colors.muted,
  },
  footerRight: {
    alignItems: "flex-end",
  },
  footerDate: {
    fontSize: 9,
    color: colors.muted,
  },
  watermark: {
    fontSize: 9,
    color: "#16a34a",
    fontWeight: "bold",
  },
  pageNumber: {
    position: "absolute",
    bottom: 18,
    right: 36,
    fontSize: 8,
    color: colors.muted,
  },
});

interface ReportPDFProps {
  report: Report;
  settings: Settings;
  headerImage?: string | null;
  signature?: string | null;
}

// Strip HTML tags from content to get plain text for PDF
function stripHtml(html: string): string {
  // Basic HTML stripping — add section breaks at headings
  return html
    .replace(/<h[1-3][^>]*>(.*?)<\/h[1-3]>/gi, "\n$1\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function formatDate(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function ReportPDFDoc({ report, settings, headerImage, signature }: ReportPDFProps) {
  const clinicName = settings.clinicName || "Radiology Department";
  const radiologistName = settings.radiologistName || "";
  const credentials = settings.radiologistCredentials || "";

  // Prefer separate fields; fall back to parsing structuredContent
  const clinicalHistory =
    report.clinicalHistory ||
    (report.structuredContent ? "See findings below." : "Not provided.");
  const findings =
    report.findings ||
    (report.structuredContent
      ? stripHtml(report.structuredContent)
      : "Not provided.");
  const impression = report.impression || "Refer to findings above.";

  return (
    <Document
      title={`Radiology Report — ${report.patientName}`}
      author={radiologistName}
      creator="ReportFlow Radiology"
    >
      <Page size="A4" style={styles.page}>
        {/* Optional hospital header image */}
        {headerImage && (
          <Image src={headerImage} style={styles.headerImage} />
        )}

        {/* Blue header bar */}
        <View style={styles.headerBar}>
          <View>
            <Text style={styles.headerTitle}>Radiology Report</Text>
            <Text style={styles.headerSubtitle}>
              {report.modality} — {report.studyType}
            </Text>
          </View>
          <View>
            <Text style={styles.headerSubtitle}>{clinicName}</Text>
            <View style={styles.headerBadge}>
              <Text style={styles.headerBadgeText}>{report.status}</Text>
            </View>
          </View>
        </View>

        {/* Body */}
        <View style={styles.body}>
          {/* Patient info grid */}
          <View style={styles.patientGrid}>
            <View style={styles.patientCell}>
              <Text style={styles.cellLabel}>Patient Name</Text>
              <Text style={styles.cellValue}>{report.patientName}</Text>
            </View>
            <View style={styles.patientCell}>
              <Text style={styles.cellLabel}>Patient ID</Text>
              <Text style={styles.cellValue}>{report.patientId}</Text>
            </View>
            <View style={styles.patientCell}>
              <Text style={styles.cellLabel}>Modality</Text>
              <Text style={styles.cellValue}>{report.modality}</Text>
            </View>
            <View style={styles.patientCell}>
              <Text style={styles.cellLabel}>Study Date</Text>
              <Text style={styles.cellValue}>{report.studyDate}</Text>
            </View>
            <View style={styles.patientCell}>
              <Text style={styles.cellLabel}>Study Type</Text>
              <Text style={styles.cellValue}>{report.studyType}</Text>
            </View>
            <View style={styles.patientCell}>
              <Text style={styles.cellLabel}>Report Date</Text>
              <Text style={styles.cellValue}>
                {formatDate(report.createdAt)}
              </Text>
            </View>
          </View>

          {/* Clinical History */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Clinical History</Text>
            <Text style={styles.sectionText}>{clinicalHistory}</Text>
          </View>

          {/* Findings */}
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Findings</Text>
            <Text style={styles.sectionText}>{findings}</Text>
          </View>

          {/* Impression */}
          <View style={[styles.section, styles.impressionBox]}>
            <Text style={styles.impressionTitle}>Impression</Text>
            <Text style={styles.impressionText}>{impression}</Text>
          </View>

          {/* Footer: signature + date */}
          <View style={styles.footer}>
            <View style={styles.signatureBlock}>
              {signature && (
                <Image src={signature} style={styles.signatureImage} />
              )}
              {radiologistName ? (
                <>
                  <Text style={styles.signatureName}>{radiologistName}</Text>
                  {credentials && (
                    <Text style={styles.signatureCredentials}>{credentials}</Text>
                  )}
                </>
              ) : null}
            </View>
            <View style={styles.footerRight}>
              {report.status === "finalized" && (
                <Text style={styles.watermark}>✓ Digitally Signed</Text>
              )}
              <Text style={styles.footerDate}>
                {formatDate(report.updatedAt)}
              </Text>
            </View>
          </View>
        </View>

        {/* Page number */}
        <Text
          style={styles.pageNumber}
          render={({ pageNumber, totalPages }) =>
            `${pageNumber} / ${totalPages}`
          }
          fixed
        />
      </Page>
    </Document>
  );
}

/**
 * Generate and download a PDF for the given report.
 */
export async function downloadReportPDF(
  report: Report,
  settings: Settings,
  headerImage?: string | null,
  signature?: string | null
): Promise<void> {
  const blob = await pdf(
    <ReportPDFDoc
      report={report}
      settings={settings}
      headerImage={headerImage}
      signature={signature}
    />
  ).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Report_${report.patientId}_${report.studyDate}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

export { ReportPDFDoc };
