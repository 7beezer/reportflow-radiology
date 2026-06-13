import { useParams, Link } from "wouter";
import { useGetReport, getGetReportQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ArrowLeft, Printer, FileEdit, Loader2, FileText } from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";

export default function ReportView() {
  const { id } = useParams<{ id: string }>();
  const reportId = parseInt(id!, 10);

  const { data: report, isLoading } = useGetReport(reportId, {
    query: { enabled: !!reportId, queryKey: getGetReportQueryKey(reportId) },
  });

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

  return (
    <div className="min-h-full bg-background">
      {/* Toolbar — hidden on print */}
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
          <Button size="sm" onClick={() => window.print()} className="font-medium">
            <Printer className="h-3.5 w-3.5 mr-1.5" /> Print / Export PDF
          </Button>
        </div>
      </div>

      {/* Report Document */}
      <div className="max-w-3xl mx-auto px-6 py-10">
        <div className="report-document bg-card border rounded-xl shadow-md overflow-hidden">
          {/* Document Header */}
          <div className="bg-primary px-8 py-6 text-primary-foreground">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-lg font-bold tracking-tight">Radiology Report</h2>
                <p className="text-primary-foreground/80 text-sm mt-0.5">
                  {report.modality} — {report.studyType}
                </p>
              </div>
              <div className="text-right">
                <Badge
                  variant="secondary"
                  className={cn(
                    "text-xs font-semibold capitalize",
                    report.status === "finalized"
                      ? "bg-green-500/20 text-green-100 border-green-400/30"
                      : "bg-white/20 text-white border-white/30"
                  )}
                >
                  {report.status}
                </Badge>
              </div>
            </div>
          </div>

          <div className="px-8 py-6 space-y-6">
            {/* Patient Info */}
            <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm pb-4">
              <InfoRow label="Patient Name" value={report.patientName} />
              <InfoRow label="Patient ID" value={report.patientId} />
              <InfoRow label="Modality" value={report.modality} />
              <InfoRow label="Study Date" value={report.studyDate} />
              <InfoRow label="Study Type" value={report.studyType} />
              <InfoRow
                label="Report Date"
                value={format(new Date(report.createdAt), "MMMM d, yyyy")}
              />
            </div>

            <Separator />

            {/* Sections */}
            {report.clinicalHistory && (
              <ReportSection title="Clinical History" content={report.clinicalHistory} />
            )}
            {report.findings && (
              <ReportSection title="Findings" content={report.findings} />
            )}
            {report.impression && (
              <ReportSection title="Impression" content={report.impression} highlight />
            )}
            {!report.clinicalHistory && !report.findings && !report.impression && report.rawDictation && (
              <div className="space-y-1">
                <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Dictation</h3>
                <p className="text-sm leading-relaxed whitespace-pre-wrap font-mono text-foreground/80">
                  {report.rawDictation}
                </p>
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

            {/* Footer */}
            {report.status === "finalized" && (
              <>
                <Separator />
                <div className="flex justify-between items-center text-xs text-muted-foreground">
                  <span>Finalized on {format(new Date(report.updatedAt), "MMMM d, yyyy 'at' h:mm a")}</span>
                  <span className="flex items-center gap-1 text-green-600 dark:text-green-500 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-green-500 inline-block" />
                    Digitally Signed
                  </span>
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

function ReportSection({
  title,
  content,
  highlight,
}: {
  title: string;
  content: string;
  highlight?: boolean;
}) {
  return (
    <div className={cn("space-y-2", highlight && "bg-primary/5 -mx-4 px-4 py-3 rounded-lg border border-primary/15")}>
      <h3 className={cn(
        "text-xs font-bold uppercase tracking-widest",
        highlight ? "text-primary" : "text-muted-foreground"
      )}>
        {title}
      </h3>
      <p className="text-sm leading-relaxed whitespace-pre-wrap text-foreground">
        {content}
      </p>
    </div>
  );
}
