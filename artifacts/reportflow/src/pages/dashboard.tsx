import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { getReportStats, getReports } from "@/lib/backend";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Plus, FileText, CheckCircle2, Clock } from "lucide-react";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from "recharts";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";

const COLORS = ['#1B4FD8', '#3B82F6', '#0EA5E9', '#10B981', '#F59E0B', '#F97316', '#8B5CF6'];

export default function Dashboard() {
  const { data: stats, isLoading: statsLoading } = useQuery({
    queryKey: ['report-stats'],
    queryFn: getReportStats,
  });

  const { data: reports, isLoading: reportsLoading } = useQuery({
    queryKey: ['reports'],
    queryFn: getReports,
  });

  const byModality = useMemo(
    () =>
      Object.entries(
        (reports ?? []).reduce<Record<string, number>>((acc, r) => {
          acc[r.modality] = (acc[r.modality] ?? 0) + 1;
          return acc;
        }, {})
      ).map(([modality, count]) => ({ modality, count })),
    [reports],
  );

  return (
    <div className="p-8 max-w-6xl mx-auto space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground">Dashboard</h1>
          <p className="text-muted-foreground mt-1">Overview of your radiological reporting activity.</p>
        </div>
        <Link href="/reports/new">
          <Button className="font-medium shadow-sm active:scale-95 transition-transform">
            <Plus className="h-4 w-4 mr-2" /> New Report
          </Button>
        </Link>
      </div>

      {statsLoading ? (
        <div className="grid gap-6 md:grid-cols-3">
          {[1, 2, 3].map(i => <Card key={i} className="h-32 animate-pulse bg-muted" />)}
        </div>
      ) : stats ? (
        <div className="grid gap-6 md:grid-cols-3">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Total Reports</CardTitle>
              <FileText className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-3xl font-bold">{stats.total}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Finalized</CardTitle>
              <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-3xl font-bold">{stats.finalized}</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">Drafts</CardTitle>
              <Clock className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-3xl font-bold">{stats.draft}</div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      <div className="grid gap-6 md:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle>Recent Activity</CardTitle>
            <CardDescription>Your most recently modified reports.</CardDescription>
          </CardHeader>
          <CardContent className="flex-1">
            {reportsLoading ? (
              <div className="space-y-4">
                {[1, 2, 3].map(i => <div key={i} className="h-12 bg-muted animate-pulse rounded" />)}
              </div>
            ) : reports && reports.length > 0 ? (
              <div className="space-y-4">
                {reports.slice(0, 5).map(report => (
                  <Link key={report.id} href={report.status === "draft" ? `/reports/${report.id}/workspace` : `/reports/${report.id}`}>
                    <div className="flex items-center justify-between p-3 rounded-lg border bg-card hover:bg-accent hover:border-primary/50 transition-colors cursor-pointer group">
                      <div>
                        <div className="font-medium text-foreground group-hover:text-primary transition-colors">
                          {report.patientName} <span className="text-muted-foreground font-normal text-xs ml-2">ID: {report.patientId}</span>
                        </div>
                        <div className="text-xs text-muted-foreground mt-1 flex items-center gap-2">
                          <span>{format(new Date(report.updatedAt), 'MMM d, h:mm a')}</span>
                          <span>&bull;</span>
                          <Badge variant="outline" className="text-[10px] py-0">{report.modality}</Badge>
                        </div>
                      </div>
                      <Badge variant={report.status === "finalized" ? "default" : "secondary"}>
                        {report.status}
                      </Badge>
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="h-full flex flex-col items-center justify-center text-center py-12">
                <FileText className="h-12 w-12 text-muted mb-4" />
                <h3 className="font-medium text-foreground">No reports yet</h3>
                <p className="text-sm text-muted-foreground mt-1 mb-4">Create your first report to get started.</p>
                <Link href="/reports/new">
                  <Button variant="outline" size="sm">Create Report</Button>
                </Link>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Modality Breakdown</CardTitle>
            <CardDescription>Distribution of reports by imaging type.</CardDescription>
          </CardHeader>
          <CardContent>
            {statsLoading ? (
              <div className="h-[300px] flex items-center justify-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
              </div>
            ) : byModality.length > 0 ? (
              <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={byModality}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={100}
                      paddingAngle={5}
                      dataKey="count"
                      nameKey="modality"
                    >
                      {byModality.map((_, index) => (
                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      contentStyle={{ borderRadius: '8px', border: '1px solid hsl(var(--border))', boxShadow: '0 4px 6px -1px rgba(0,0,0,0.1)' }}
                      itemStyle={{ color: 'hsl(var(--foreground))' }}
                    />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-[300px] flex items-center justify-center text-muted-foreground text-sm">
                No data available
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
