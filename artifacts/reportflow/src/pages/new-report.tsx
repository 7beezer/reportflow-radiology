import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardFooter } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useQuery, useMutation } from "@tanstack/react-query";
import { getTemplates, createReport } from "@/lib/backend";
import { format } from "date-fns";
import { ArrowLeft, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { useState } from "react";
import { cn } from "@/lib/utils";

const MODALITIES = ["CT", "MRI", "X-Ray", "Ultrasound", "PET", "PET-CT", "Fluoroscopy", "Mammography", "Nuclear Medicine", "General", "Other"] as const;
type Modality = typeof MODALITIES[number];

const formSchema = z.object({
  patientName: z.string().min(1, "Patient name is required"),
  patientId: z.string().min(1, "Patient ID is required"),
  studyType: z.string().min(1, "Study type is required"),
  modality: z.enum(MODALITIES),
  studyDate: z.string(),
  templateId: z.number().nullable().optional(),
});

type FormValues = z.infer<typeof formSchema>;

export default function NewReport() {
  const [, setLocation] = useLocation();
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);

  const { data: templates } = useQuery({
    queryKey: ['templates'],
    queryFn: getTemplates,
  });

  const createReportMutation = useMutation({
    mutationFn: (data: Parameters<typeof createReport>[0]) => createReport(data),
  });

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      patientName: "",
      patientId: "",
      studyType: "",
      modality: "CT" as Modality,
      studyDate: format(new Date(), "yyyy-MM-dd"),
      templateId: null,
    },
  });

  const selectedModality = form.watch("modality");
  const filteredTemplates = templates?.filter(t => t.modality === selectedModality) || [];

  function onSubmit(data: FormValues) {
    createReportMutation.mutate(
      {
        patientName: data.patientName,
        patientId: data.patientId,
        modality: data.modality,
        studyType: data.studyType,
        studyDate: data.studyDate,
        templateId: selectedTemplateId ?? undefined,
      },
      {
        onSuccess: (report) => {
          toast.success("Report created successfully");
          setLocation(`/reports/${report.id}/workspace`);
        },
        onError: () => {
          toast.error("Failed to create report");
        },
      }
    );
  }

  return (
    <div className="p-8 max-w-4xl mx-auto space-y-6">
      <div className="flex items-center gap-4">
        <Link href="/">
          <Button variant="ghost" size="icon" className="rounded-full">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        </Link>
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-foreground">New Report</h1>
          <p className="text-muted-foreground mt-1">Enter patient and study details to begin dictation.</p>
        </div>
      </div>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-8">
          <Card>
            <CardHeader>
              <CardTitle>Study Information</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-6 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="patientName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Patient Name</FormLabel>
                    <FormControl>
                      <Input placeholder="Last, First" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="patientId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Patient ID (MRN)</FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. 12345678" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="modality"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Modality</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Select a modality" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {MODALITIES.map(modality => (
                          <SelectItem key={modality} value={modality}>{modality}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="studyType"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Study Type</FormLabel>
                    <FormControl>
                      <Input placeholder="e.g. CT Abdomen Pelvis W IV Contrast" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="studyDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Study Date</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold tracking-tight">
                Select Template{" "}
                <span className="text-muted-foreground text-sm font-normal ml-2">(Optional)</span>
              </h2>
            </div>

            {filteredTemplates.length === 0 ? (
              <div className="p-8 text-center border rounded-lg bg-card text-muted-foreground">
                No templates found for {selectedModality}.
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {filteredTemplates.map(template => (
                  <Card
                    key={template.id}
                    className={cn(
                      "cursor-pointer transition-all hover:border-primary/50",
                      selectedTemplateId === template.id ? "border-primary ring-1 ring-primary" : ""
                    )}
                    onClick={() => setSelectedTemplateId(template.id === selectedTemplateId ? null : template.id)}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="font-medium leading-none">{template.name}</div>
                        {selectedTemplateId === template.id && <Check className="h-4 w-4 text-primary shrink-0" />}
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2">{template.description || "No description"}</p>
                      <div className="mt-3 flex items-center gap-2">
                        <Badge variant="secondary" className="text-[10px]">{template.modality}</Badge>
                        {template.isSystem && <Badge variant="outline" className="text-[10px]">System</Badge>}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end gap-4">
            <Link href="/">
              <Button type="button" variant="outline">Cancel</Button>
            </Link>
            <Button type="submit" disabled={createReportMutation.isPending}>
              {createReportMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create & Open Workspace
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );
}
