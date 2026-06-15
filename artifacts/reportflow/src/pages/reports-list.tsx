import { useState, useMemo } from "react";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getReports, deleteReport } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import {
  Plus,
  Search,
  Loader2,
  FileText,
  Trash2,
  Eye,
  FileEdit,
} from "lucide-react";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const MODALITIES = ["CT", "MRI", "X-Ray", "Ultrasound", "PET", "PET-CT", "Fluoroscopy", "Mammography", "Nuclear Medicine", "Other"];

export default function ReportsList() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modalityFilter, setModalityFilter] = useState("all");
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const queryClient = useQueryClient();

  const { data: allReports, isLoading } = useQuery({
    queryKey: ['reports'],
    queryFn: getReports,
  });

  const deleteReportMutation = useMutation({
    mutationFn: (id: number) => deleteReport(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['report-stats'] });
      toast.success("Report deleted");
      setDeleteId(null);
    },
    onError: () => toast.error("Failed to delete report"),
  });

  const reports = useMemo(
    () =>
      (allReports ?? []).filter(r => {
        if (statusFilter !== "all" && r.status !== statusFilter) return false;
        if (modalityFilter !== "all" && r.modality !== modalityFilter) return false;
        if (search) {
          const q = search.toLowerCase();
          if (!r.patientName.toLowerCase().includes(q) && !r.patientId.toLowerCase().includes(q)) return false;
        }
        return true;
      }),
    [allReports, statusFilter, modalityFilter, search],
  );

  const handleDelete = () => {
    if (!deleteId) return;
    deleteReportMutation.mutate(deleteId);
  };

  return (
    <div className="p-8 max-w-6xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Reports</h1>
          <p className="text-muted-foreground mt-1">All radiology reports in your system.</p>
        </div>
        <Link href="/reports/new">
          <Button className="font-medium shadow-sm active:scale-95 transition-transform">
            <Plus className="h-4 w-4 mr-2" /> New Report
          </Button>
        </Link>
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder="Search by patient name or ID..."
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="draft">Draft</SelectItem>
            <SelectItem value="finalized">Finalized</SelectItem>
          </SelectContent>
        </Select>
        <Select value={modalityFilter} onValueChange={setModalityFilter}>
          <SelectTrigger className="w-40">
            <SelectValue placeholder="Modality" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Modalities</SelectItem>
            {MODALITIES.map((m) => (
              <SelectItem key={m} value={m}>{m}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      ) : reports.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
          <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center">
            <FileText className="h-8 w-8 text-muted-foreground" />
          </div>
          <div>
            <p className="font-medium text-lg">No reports found</p>
            <p className="text-muted-foreground text-sm mt-1">
              {search || statusFilter !== "all" || modalityFilter !== "all"
                ? "Try adjusting your filters."
                : "Create your first report to get started."}
            </p>
          </div>
          {!search && statusFilter === "all" && modalityFilter === "all" && (
            <Link href="/reports/new">
              <Button>Create Report</Button>
            </Link>
          )}
        </div>
      ) : (
        <div className="rounded-xl border overflow-hidden bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left px-5 py-3 font-medium text-muted-foreground text-xs uppercase tracking-wide">Patient</th>
                <th className="text-left px-5 py-3 font-medium text-muted-foreground text-xs uppercase tracking-wide">Study</th>
                <th className="text-left px-5 py-3 font-medium text-muted-foreground text-xs uppercase tracking-wide">Modality</th>
                <th className="text-left px-5 py-3 font-medium text-muted-foreground text-xs uppercase tracking-wide">Date</th>
                <th className="text-left px-5 py-3 font-medium text-muted-foreground text-xs uppercase tracking-wide">Status</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {reports.map((report) => (
                <tr key={report.id} className="group hover:bg-accent/50 transition-colors">
                  <td className="px-5 py-3.5">
                    <div className="font-medium text-foreground">{report.patientName}</div>
                    <div className="text-xs text-muted-foreground">ID: {report.patientId}</div>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="text-foreground max-w-[200px] truncate">{report.studyType}</div>
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge variant="secondary" className="text-xs font-medium">
                      {report.modality}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5 text-muted-foreground text-xs">
                    {format(new Date(report.studyDate), "MMM d, yyyy")}
                  </td>
                  <td className="px-5 py-3.5">
                    <Badge
                      variant={report.status === "finalized" ? "default" : "outline"}
                      className={cn(
                        "text-xs capitalize font-medium",
                        report.status === "finalized" && "bg-green-600 hover:bg-green-700"
                      )}
                    >
                      {report.status}
                    </Badge>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity justify-end">
                      {report.status === "draft" ? (
                        <Link href={`/reports/${report.id}/workspace`}>
                          <Button variant="ghost" size="icon" className="h-7 w-7">
                            <FileEdit className="h-3.5 w-3.5" />
                          </Button>
                        </Link>
                      ) : (
                        <Link href={`/reports/${report.id}`}>
                          <Button variant="ghost" size="icon" className="h-7 w-7">
                            <Eye className="h-3.5 w-3.5" />
                          </Button>
                        </Link>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 hover:text-destructive hover:bg-destructive/10"
                        onClick={() => setDeleteId(report.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-5 py-2.5 border-t bg-muted/30 text-xs text-muted-foreground">
            {reports.length} report{reports.length !== 1 ? "s" : ""}
          </div>
        </div>
      )}

      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete report?</AlertDialogTitle>
            <AlertDialogDescription>
              This action cannot be undone. The report will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteReportMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
