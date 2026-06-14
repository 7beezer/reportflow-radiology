import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getTemplates, deleteTemplate, createTemplate, updateTemplate, type Template } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Plus, Lock, Trash2, Loader2, LayoutTemplate, Pencil } from "lucide-react";
import { cn } from "@/lib/utils";

const MODALITIES = ["CT", "MRI", "X-Ray", "Ultrasound", "PET", "Fluoroscopy", "General"] as const;
type ModalityKey = typeof MODALITIES[number];

const MODALITY_COLORS: Record<string, string> = {
  CT: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-800",
  MRI: "bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950 dark:text-purple-300 dark:border-purple-800",
  "X-Ray": "bg-slate-50 text-slate-700 border-slate-200 dark:bg-slate-950 dark:text-slate-300 dark:border-slate-800",
  Ultrasound: "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950 dark:text-cyan-300 dark:border-cyan-800",
  PET: "bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950 dark:text-orange-300 dark:border-orange-800",
  Fluoroscopy: "bg-yellow-50 text-yellow-700 border-yellow-200 dark:bg-yellow-950 dark:text-yellow-300 dark:border-yellow-800",
  General: "bg-green-50 text-green-700 border-green-200 dark:bg-green-950 dark:text-green-300 dark:border-green-800",
};

function getInstructions(blocks: string): string {
  try {
    const parsed = JSON.parse(blocks) as Array<{ type?: string; content?: string; label?: string }>;
    const instrBlock = parsed.find(b => b.type === "instructions");
    if (instrBlock?.content) return instrBlock.content;
    return parsed.filter(b => b.label).map(b => b.label).join("\n");
  } catch { return ""; }
}

function buildBlocks(instructions: string): string {
  return JSON.stringify([
    { type: "instructions", content: instructions },
    { type: "free_text", label: "Clinical History", required: true },
    { type: "free_text", label: "Technique", required: false },
    { type: "free_text", label: "Findings", required: true },
    { type: "impression", label: "Impression", required: true },
  ]);
}

interface TemplateFormState {
  name: string;
  modality: ModalityKey;
  description: string;
  instructions: string;
}

const EMPTY_FORM: TemplateFormState = { name: "", modality: "CT", description: "", instructions: "" };

export default function Templates() {
  const queryClient = useQueryClient();

  const { data: templates, isLoading } = useQuery({ queryKey: ['templates'], queryFn: getTemplates });

  const deleteTemplateMutation = useMutation({
    mutationFn: (id: number) => deleteTemplate(id),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['templates'] }); toast.success("Template deleted"); setDeleteId(null); },
    onError: () => toast.error("Failed to delete template"),
  });

  const createTemplateMutation = useMutation({
    mutationFn: (input: Parameters<typeof createTemplate>[0]) => createTemplate(input),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['templates'] }); toast.success("Template created"); closeDialog(); },
    onError: () => toast.error("Failed to create template"),
  });

  const updateTemplateMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: Parameters<typeof updateTemplate>[1] }) => updateTemplate(id, input),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['templates'] }); toast.success("Template saved"); closeDialog(); },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to save template"),
  });

  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [dialogMode, setDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingTemplate, setEditingTemplate] = useState<Template | null>(null);
  const [form, setForm] = useState<TemplateFormState>(EMPTY_FORM);

  function openCreate() {
    setEditingTemplate(null);
    setForm(EMPTY_FORM);
    setDialogMode("create");
  }

  function openEdit(t: Template) {
    setEditingTemplate(t);
    setForm({
      name: t.name,
      modality: (MODALITIES.includes(t.modality as ModalityKey) ? t.modality : "General") as ModalityKey,
      description: t.description ?? "",
      instructions: getInstructions(t.blocks),
    });
    setDialogMode("edit");
  }

  function closeDialog() {
    setDialogMode(null);
    setEditingTemplate(null);
    setForm(EMPTY_FORM);
  }

  function handleSave() {
    if (!form.name.trim()) { toast.error("Template name is required"); return; }
    const blocks = buildBlocks(form.instructions.trim());
    if (dialogMode === "create") {
      createTemplateMutation.mutate({
        name: form.name.trim(),
        modality: form.modality,
        description: form.description.trim() || undefined,
        blocks,
      });
    } else if (dialogMode === "edit" && editingTemplate) {
      updateTemplateMutation.mutate({
        id: editingTemplate.id,
        input: { name: form.name.trim(), modality: form.modality, description: form.description.trim() || undefined, blocks },
      });
    }
  }

  const groupedTemplates = MODALITIES.reduce<Record<string, typeof templates>>((acc, mod) => {
    const group = templates?.filter((t) => t.modality === mod) || [];
    if (group.length > 0) acc[mod] = group;
    return acc;
  }, {});

  const isBusy = createTemplateMutation.isPending || updateTemplateMutation.isPending;
  const isReadOnly = dialogMode === "edit" && editingTemplate?.isSystem;

  return (
    <div className="p-8 max-w-6xl mx-auto space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Template Library</h1>
          <p className="text-muted-foreground mt-1">Report templates organized by imaging modality.</p>
        </div>
        <Button onClick={openCreate} className="font-medium shadow-sm active:scale-95 transition-transform">
          <Plus className="h-4 w-4 mr-2" />New Template
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-20"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
      ) : !templates || templates.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
          <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center">
            <LayoutTemplate className="h-8 w-8 text-muted-foreground" />
          </div>
          <div>
            <p className="font-medium text-lg">No templates yet</p>
            <p className="text-muted-foreground text-sm mt-1">Create your first template to get started.</p>
          </div>
          <Button onClick={openCreate}>Create Template</Button>
        </div>
      ) : (
        <div className="space-y-10">
          {Object.entries(groupedTemplates).map(([modality, group]) => (
            <div key={modality}>
              <div className="flex items-center gap-3 mb-4">
                <h2 className="text-lg font-semibold tracking-tight">{modality}</h2>
                <span className="text-sm text-muted-foreground">{group?.length} template{group?.length !== 1 ? "s" : ""}</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {group?.map((template) => {
                  const instructions = getInstructions(template.blocks);
                  return (
                    <Card key={template.id}
                      className="group relative flex flex-col hover:border-primary/50 hover:shadow-md transition-all duration-200">
                      <CardHeader className="pb-2 pt-4 px-4">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-semibold text-sm leading-tight line-clamp-2 flex-1">{template.name}</p>
                          {template.isSystem
                            ? <Lock className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                            : (
                              <button
                                onClick={() => openEdit(template)}
                                className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground shrink-0"
                                title="Edit template"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                        </div>
                      </CardHeader>
                      <CardContent className="px-4 py-0 flex-1">
                        <p className="text-xs text-muted-foreground line-clamp-2 min-h-[2.5rem]">
                          {template.description || instructions || "Standard reporting template"}
                        </p>
                      </CardContent>
                      <CardFooter className="px-4 py-3 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className={cn("text-[10px] font-medium border", MODALITY_COLORS[modality])}>
                            {modality}
                          </Badge>
                          {template.isSystem && <Badge variant="secondary" className="text-[10px]">System</Badge>}
                        </div>
                        {!template.isSystem && (
                          <Button variant="ghost" size="icon"
                            className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity hover:text-destructive hover:bg-destructive/10"
                            onClick={() => setDeleteId(template.id)}>
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        )}
                      </CardFooter>
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit dialog */}
      <Dialog open={!!dialogMode} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{dialogMode === "create" ? "New Template" : isReadOnly ? "View Template" : "Edit Template"}</DialogTitle>
            <DialogDescription>
              {isReadOnly
                ? "System templates cannot be modified."
                : "Templates give the AI context about what sections and style to use for this modality."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2 space-y-1.5">
                <Label>Template Name</Label>
                <Input placeholder="e.g. CT Chest with Contrast" value={form.name}
                  onChange={(e) => setForm(f => ({ ...f, name: e.target.value }))}
                  disabled={isReadOnly} />
              </div>
              <div className="space-y-1.5">
                <Label>Modality</Label>
                <Select value={form.modality} onValueChange={(v) => setForm(f => ({ ...f, modality: v as ModalityKey }))} disabled={isReadOnly}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{MODALITIES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Description <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Input placeholder="Brief description" value={form.description}
                  onChange={(e) => setForm(f => ({ ...f, description: e.target.value }))}
                  disabled={isReadOnly} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>AI Instructions <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <Textarea
                placeholder={"Describe what the AI should focus on for this template.\nExample: Always include technique with contrast dose. For chest CT, report systematically: lungs, mediastinum, pleura, bones, upper abdomen. Impression should note PE, aortic pathology or pneumothorax first."}
                value={form.instructions}
                onChange={(e) => setForm(f => ({ ...f, instructions: e.target.value }))}
                rows={5}
                disabled={isReadOnly}
                className="text-sm resize-none"
              />
              <p className="text-xs text-muted-foreground">These instructions are sent to the AI when structuring a report using this template.</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>
              {isReadOnly ? "Close" : "Cancel"}
            </Button>
            {!isReadOnly && (
              <Button onClick={handleSave} disabled={isBusy}>
                {isBusy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {dialogMode === "create" ? "Create Template" : "Save Changes"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete template?</AlertDialogTitle>
            <AlertDialogDescription>This template will be permanently deleted. Reports using it are unaffected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteId && deleteTemplateMutation.mutate(deleteId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleteTemplateMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
