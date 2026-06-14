import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { getReport, getSettings, getTemplates } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ArrowLeft, FileEdit, Loader2, FileText, Download } from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import { downloadReportPDF, getHeaderStyle, HEADER_THEMES } from "@/lib/pdf-export";
import { useState } from "react";
import { toast } from "sonner";

export default function ReportView() {
  const { id } = useParams<{ id: string }>();
  const reportId = parseInt(id!, 10);
  const [exporting, setExporting] = useState(false);

  const { data: report, isLoading } = useQuery({
    queryKey: ["report", reportId],
    queryFn: () => getReport(reportId),
    enabled: !!reportId,
  });

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
  });

  const { data: templates } = useQuery({
    queryKey: ["templates"],
    queryFn: getTemplates,
  });

  // Read header image, signature, and header style from localStorage
  const headerImage = localStorage.getItem("reportflow:headerImage") || undefined;
  const signature = localStorage.getItem("reportflow:signature") || undefined;
  const headerStyle = getHeaderStyle();
  const theme = HEADER_THEMES[headerStyle];

  const activeTemplate = report?.templateId != null
    ? templates?.find(t => t.id === report.templateId) ?? null
    : null;

  // Build scoped CSS from template heading styles for the HTML view
  function parseViewStyleCss(blocks: string): { h2: string; h3: string } | null {
    try {
      const p = JSON.parse(blocks) as Record<string, unknown>;
      if (p?.version !== 2) return null;
      const toCss = (s: Record<string, unknown>) => {
        const rules: string[] = [];
        if (s.color) rules.push(`color: ${String(s.color)} !important`);
        rules.push(`font-weight: ${s.bold ? "bold" : "normal"} !important`);
        rules.push(`font-style: ${s.italic ? "italic" : "normal"} !important`);
        rules.push(`text-decoration: ${s.underline ? "underline" : "none"} !important`);
        rules.push(`text-transform: ${s.allCaps ? "uppercase" : "none"} !important`);
        if (s.fontFamily) rules.push(`font-family: ${String(s.fontFamily)} !important`);
        return rules.join("; ");
      };
      return { h2: toCss((p.sectionStyle as Record<string, unknown>) || {}), h3: toCss((p.subsectionStyle as Record<string, unknown>) || {}) };
    } catch { return null; }
  }

  const viewStyleCss = activeTemplate ? parseViewStyleCss(activeTemplate.blocks) : null;

  const handleExportPDF = async () => {
    if (!report || !settings) return;
    setExporting(true);
    try {
      await downloadReportPDF(report, settings, headerImage, signature, activeTemplate?.blocks ?? null, headerStyle);
      toast.success("PDF exported");
    } catch (err) {
      toast.error(`PDF export failed: ${err}`);
    } finally {
      setExporting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!report) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-4">
        <FileText className="h-12 w-12 text-muted-foreground" />
        <p className="text-muted-foreground">Report not found</p>
        <Link href="/reports"><Button variant="outline">Back to Reports</Button></Link>
      </div>
    );
  }

  const clinicName = settings?.clinicName || "Radiology Department";
  const radiologistName = settings?.radiologistName || "";
  const credentials = settings?.radiologistCredentials || "";

  return (
    <div className="min-h-full bg-background">
      {/* Toolbar */}
      <div className="no-print sticky top-0 z-10 flex items-center justify-between px-6 py-3 border-b bg-card/95 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <Link href="/reports">
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-semibold text-sm">{report.patientName}</h1>
              <Badge variant={report.status === "finalized" ? "default" : "secondary"} className="text-xs capitalize">
                {report.status}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {report.studyType} &bull; {report.modality} &bull; {report.studyDate}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {report.status === "draft" && (
            <Link href={`/reports/${report.id}/workspace`}>
              <Button variant="outline" size="sm">
                <FileEdit className="h-3.5 w-3.5 mr-1.5" /> Edit
              </Button>
            </Link>
          )}
          <Button size="sm" onClick={handleExportPDF} disabled={exporting} className="font-medium">
            {exporting
              ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              : <Download className="h-3.5 w-3.5 mr-1.5" />}
            Export PDF
          </Button>
        </div>
      </div>

      {/* Report Document */}
      <div className="max-w-3xl mx-auto px-6 py-10">
        <div className="report-document bg-card border rounded-xl shadow-md overflow-hidden">

          {/* Hospital header image — optional */}
          {headerImage && (
            <div className="w-full overflow-hidden border-b">
              <img
                src={headerImage}
                alt="Hospital header"
                className="w-full max-h-28 object-contain object-center"
              />
            </div>
          )}

          {/* Header bar — styled by user's global header style preference */}
          {!theme.minimal && (
            <div className={cn("px-8 py-6", theme.htmlClass)}>
              <div className="flex items-start justify-between">
                <div>
                  <h2 className={cn("text-lg font-bold tracking-tight", theme.titleClass)}>Radiology Report</h2>
                  <p className={cn("text-sm mt-0.5", theme.subtitleClass)}>
                    {report.modality} — {report.studyType}
                  </p>
                  {clinicName && (
                    <p className={cn("text-xs mt-1", theme.subtitleClass)}>{clinicName}</p>
                  )}
                </div>
                <div className="text-right">
                  <Badge
                    variant="secondary"
                    className={cn(
                      "text-xs font-semibold capitalize",
                      report.status === "finalized"
                        ? theme.badgeTextFinalized
                        : theme.badgeTextDraft
                    )}
                  >
                    {report.status}
                  </Badge>
                </div>
              </div>
            </div>
          )}

          <div className="px-8 py-6 space-y-6">
            {/* Patient info */}
            <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm pb-4">
              <InfoRow label="Patient Name" value={report.patientName} />
              <InfoRow label="Patient ID" value={report.patientId} />
              <InfoRow label="Modality" value={report.modality} />
              <InfoRow label="Study Date" value={report.studyDate} />
              <InfoRow label="Study Type" value={report.studyType} />
              <InfoRow label="Report Date" value={format(new Date(report.createdAt), "MMMM d, yyyy")} />
            </div>

            <Separator />

            {/* Structured content — render HTML from Tiptap if available */}
            {report.structuredContent ? (
              <div id={`rfw-view-${reportId}`} className={[
                  "text-sm leading-relaxed",
                  "[&_h1]:text-xl [&_h1]:font-bold [&_h1]:mt-6 [&_h1]:mb-2",
                  "[&_h2]:text-xs [&_h2]:font-bold [&_h2]:uppercase [&_h2]:tracking-widest",
                  "[&_h2]:text-primary [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:pb-1 [&_h2]:border-b [&_h2]:border-primary/30",
                  "[&_h3]:text-sm [&_h3]:font-semibold [&_h3]:mt-4 [&_h3]:mb-1",
                  "[&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-2 [&_li]:my-0.5",
                  "[&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-2",
                  "[&_strong]:font-semibold [&_em]:italic [&_u]:underline",
                ].join(" ")}
              >
                {viewStyleCss && (
                  <style>{`
                    #rfw-view-${reportId} h2 { ${viewStyleCss.h2} }
                    #rfw-view-${reportId} h3 { ${viewStyleCss.h3} }
                  `}</style>
                )}
                <div dangerouslySetInnerHTML={{ __html: report.structuredContent }} />
              </div>
            ) : (
              <>
                {report.clinicalHistory && <ReportSection title="Clinical History" content={report.clinicalHistory} />}
                {report.findings && <ReportSection title="Findings" content={report.findings} />}
                {report.impression && <ReportSection title="Impression" content={report.impression} highlight />}
                {!report.clinicalHistory && !report.findings && !report.impression && report.rawDictation && (
                  <div className="space-y-1">
                    <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Dictation</h3>
                    <p className="text-sm leading-relaxed whitespace-pre-wrap font-mono text-foreground/80">{report.rawDictation}</p>
                  </div>
                )}
                {!report.clinicalHistory && !report.findings && !report.impression && !report.rawDictation && (
                  <div className="text-center py-10 text-muted-foreground text-sm">
                    No report content yet.{" "}
                    <Link href={`/reports/${report.id}/workspace`}>
                      <span className="text-primary cursor-pointer hover:underline">Open workspace</span>
                    </Link>
                  </div>
                )}
              </>
            )}

            {/* Signature + footer */}
            {report.status === "finalized" && (
              <>
                <Separator />
                <div className="flex items-end justify-between">
                  {/* Signature block */}
                  <div className="space-y-1.5">
                    {signature ? (
                      <img
                        src={signature}
                        alt="Signature"
                        className="h-14 max-w-[200px] object-contain"
                      />
                    ) : (
                      <div className="h-10 w-40 border-b border-foreground/30" />
                    )}
                    {radiologistName && (
                      <p className="text-sm font-medium text-foreground">{radiologistName}</p>
                    )}
                    {credentials && (
                      <p className="text-xs text-muted-foreground">{credentials}</p>
                    )}
                  </div>
                  <div className="text-right space-y-1">
                    <p className="text-xs text-muted-foreground">
                      Finalized {format(new Date(report.updatedAt), "MMMM d, yyyy 'at' h:mm a")}
                    </p>
                    <span className="inline-flex items-center gap-1 text-xs text-green-600 dark:text-green-500 font-medium">
                      <span className="w-1.5 h-1.5 rounded-full bg-green-500 inline-block" />
                      Digitally Signed
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</dt>
      <dd className="text-sm font-medium text-foreground mt-0.5">{value}</dd>
    </div>
  );
}

function ReportSection({ title, content, highlight }: { title: string; content: string; highlight?: boolean }) {
  return (
    <div className={cn("space-y-2", highlight && "bg-primary/5 -mx-4 px-4 py-3 rounded-lg border border-primary/15")}>
      <h3 className={cn("text-xs font-bold uppercase tracking-widest", highlight ? "text-primary" : "text-muted-foreground")}>{title}</h3>
      <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">{content}</p>
    </div>
  );
}
