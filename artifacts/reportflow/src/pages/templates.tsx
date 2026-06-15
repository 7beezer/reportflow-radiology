import { useState, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getTemplates, deleteTemplate, createTemplate, updateTemplate, type Template } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { Plus, Lock, Trash2, Loader2, LayoutTemplate, Pencil, ArrowLeft, ChevronUp, ChevronDown, X, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

// ── Types ─────────────────────────────────────────────────────────────────────

interface HeadingStyle {
  bold: boolean;
  underline: boolean;
  italic: boolean;
  allCaps: boolean;
  color: string;
  fontFamily: string;
}

interface BodyStyle {
  fontFamily: string;
  color: string;
}

interface Section {
  id: string;
  label: string;
  required: boolean;
}

export interface TemplateBlocksV2 {
  version: 2;
  sectionStyle: HeadingStyle;
  subsectionStyle: HeadingStyle;
  bodyStyle: BodyStyle;
  sectionDivider: boolean;
  impressionBox: boolean;
  sections: Section[];
}

// ── Defaults ──────────────────────────────────────────────────────────────────

const DEFAULT_SECTION_STYLE: HeadingStyle = {
  bold: true, underline: false, italic: false, allCaps: false, color: "#111827", fontFamily: "",
};
const DEFAULT_SUBSECTION_STYLE: HeadingStyle = {
  bold: false, underline: false, italic: false, allCaps: false, color: "#374151", fontFamily: "",
};
const DEFAULT_BODY_STYLE: BodyStyle = { fontFamily: "", color: "" };

const FONTS: { label: string; value: string }[] = [
  { label: "Default", value: "" },
  { label: "Times New Roman", value: "'Times New Roman', Times, serif" },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Helvetica", value: "Helvetica, Arial, sans-serif" },
  { label: "Courier New", value: "'Courier New', Courier, monospace" },
];

const DEFAULT_SECTIONS: Section[] = [
  { id: "s1", label: "Clinical History", required: true },
  { id: "s2", label: "Technique", required: false },
  { id: "s3", label: "Findings", required: true },
  { id: "s4", label: "Impression", required: true },
];

const COLORS = [
  { name: "Black", value: "#111827" },
  { name: "Gray", value: "#6b7280" },
  { name: "Blue", value: "#1d4ed8" },
  { name: "Navy", value: "#1e3a5f" },
  { name: "Dark Green", value: "#166534" },
  { name: "Dark Red", value: "#991b1b" },
  { name: "Purple", value: "#6b21a8" },
];

const BODY_COLORS = [
  { name: "Near Black", value: "#1e293b" },
  { name: "Dark Gray", value: "#374151" },
  { name: "Mid Gray", value: "#6b7280" },
  { name: "Navy", value: "#1e3a5f" },
  { name: "Dark Green", value: "#14532d" },
];

const MODALITIES = ["CT", "MRI", "X-Ray", "Ultrasound", "PET", "PET-CT", "Fluoroscopy", "Mammography", "Nuclear Medicine", "General"] as const;
type ModalityKey = typeof MODALITIES[number];

const MODALITY_COLORS: Record<string, string> = {
  CT: "bg-blue-50 text-blue-700 border-blue-200",
  MRI: "bg-purple-50 text-purple-700 border-purple-200",
  "X-Ray": "bg-slate-50 text-slate-700 border-slate-200",
  Ultrasound: "bg-cyan-50 text-cyan-700 border-cyan-200",
  PET: "bg-orange-50 text-orange-700 border-orange-200",
  "PET-CT": "bg-amber-50 text-amber-700 border-amber-200",
  Fluoroscopy: "bg-yellow-50 text-yellow-700 border-yellow-200",
  Mammography: "bg-pink-50 text-pink-700 border-pink-200",
  "Nuclear Medicine": "bg-teal-50 text-teal-700 border-teal-200",
  General: "bg-green-50 text-green-700 border-green-200",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function uid() {
  return Math.random().toString(36).slice(2, 9);
}

function parseBlocksV2(blocks: string): TemplateBlocksV2 | null {
  try {
    const parsed = JSON.parse(blocks);
    if (parsed?.version === 2) {
      const sections: Section[] = (parsed.sections || []).map((s: Record<string, unknown>) => ({
        id: (s.id as string) || uid(),
        label: (s.label as string) || "",
        required: Boolean(s.required),
      }));
      return {
        version: 2,
        sectionStyle: parsed.sectionStyle || { ...DEFAULT_SECTION_STYLE },
        subsectionStyle: parsed.subsectionStyle || { ...DEFAULT_SUBSECTION_STYLE },
        bodyStyle: parsed.bodyStyle || { ...DEFAULT_BODY_STYLE },
        sectionDivider: parsed.sectionDivider !== false,
        impressionBox: parsed.impressionBox !== false,
        sections,
      };
    }
    return null;
  } catch { return null; }
}

function sectionsFromOldBlocks(blocks: string): Section[] {
  try {
    const parsed = JSON.parse(blocks) as Array<{ label?: string; required?: boolean }>;
    const secs = parsed.filter(b => b.label).map(b => ({
      id: uid(), label: b.label!, required: !!b.required,
    }));
    return secs.length > 0 ? secs : DEFAULT_SECTIONS.map(s => ({ ...s, id: uid() }));
  } catch {
    return DEFAULT_SECTIONS.map(s => ({ ...s, id: uid() }));
  }
}

function getSectionsPreview(blocks: string): string {
  const v2 = parseBlocksV2(blocks);
  if (v2) return v2.sections.map(s => s.label).join(" · ");
  try {
    const parsed = JSON.parse(blocks) as Array<{ label?: string }>;
    const labels = parsed.filter(b => b.label).map(b => b.label!);
    return labels.length > 0 ? labels.join(" · ") : "Standard template";
  } catch { return "Standard template"; }
}

function toStyle(style: HeadingStyle): React.CSSProperties {
  return {
    fontWeight: style.bold ? "bold" : "normal",
    textDecoration: style.underline ? "underline" : "none",
    fontStyle: style.italic ? "italic" : "normal",
    textTransform: style.allCaps ? "uppercase" : "none",
    color: style.color,
    ...(style.fontFamily ? { fontFamily: style.fontFamily } : {}),
  };
}

// ── StylePicker ────────────────────────────────────────────────────────────────

function StylePicker({ label, style, onChange }: {
  label: string;
  style: HeadingStyle;
  onChange: (s: HeadingStyle) => void;
}) {
  const toggle = (key: "bold" | "italic" | "underline" | "allCaps") =>
    onChange({ ...style, [key]: !style[key] });

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center border rounded overflow-hidden text-xs">
          {([
            { key: "bold" as const, text: "B", cls: "font-bold" },
            { key: "italic" as const, text: "I", cls: "italic" },
            { key: "underline" as const, text: "U", cls: "underline" },
          ] as const).map(({ key, text, cls }) => (
            <button key={key} type="button" onClick={() => toggle(key)}
              className={cn("px-2.5 py-1 transition-colors border-r last:border-r-0", cls,
                style[key] ? "bg-foreground text-background" : "hover:bg-muted")}>
              {text}
            </button>
          ))}
          <button type="button" onClick={() => toggle("allCaps")}
            className={cn("px-2.5 py-1 text-[10px] font-semibold tracking-wider transition-colors",
              style.allCaps ? "bg-foreground text-background" : "hover:bg-muted")}>
            ALL
          </button>
        </div>
        <div className="flex items-center gap-1">
          {COLORS.map(c => (
            <button key={c.value} type="button" title={c.name}
              onClick={() => onChange({ ...style, color: c.value })}
              className={cn("w-5 h-5 rounded-full transition-all border-2",
                style.color === c.value ? "border-foreground scale-125" : "border-transparent hover:scale-110")}
              style={{ backgroundColor: c.value }} />
          ))}
        </div>
        <select
          value={style.fontFamily ?? ""}
          onChange={e => onChange({ ...style, fontFamily: e.target.value })}
          className="text-xs border rounded px-2 py-0.5 h-7 bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          {FONTS.map(f => (
            <option key={f.value} value={f.value} style={{ fontFamily: f.value || undefined }}>
              {f.label}
            </option>
          ))}
        </select>
        <span className="text-sm px-2 py-0.5 border rounded bg-background" style={toStyle(style)}>
          Preview Text
        </span>
      </div>
    </div>
  );
}

// ── BodyStylePicker ────────────────────────────────────────────────────────────

function BodyStylePicker({ style, onChange }: {
  style: BodyStyle;
  onChange: (s: BodyStyle) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">Body Text</p>
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1">
          <button type="button" title="Default color"
            onClick={() => onChange({ ...style, color: "" })}
            className={cn("w-5 h-5 rounded-full border-2 transition-all",
              style.color === "" ? "border-foreground scale-125 bg-white" : "border-gray-200 hover:scale-110 bg-white")} />
          {BODY_COLORS.map(c => (
            <button key={c.value} type="button" title={c.name}
              onClick={() => onChange({ ...style, color: c.value })}
              className={cn("w-5 h-5 rounded-full transition-all border-2",
                style.color === c.value ? "border-foreground scale-125" : "border-transparent hover:scale-110")}
              style={{ backgroundColor: c.value }} />
          ))}
        </div>
        <select
          value={style.fontFamily ?? ""}
          onChange={e => onChange({ ...style, fontFamily: e.target.value })}
          className="text-xs border rounded px-2 py-0.5 h-7 bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        >
          {FONTS.map(f => (
            <option key={f.value} value={f.value} style={{ fontFamily: f.value || undefined }}>
              {f.label}
            </option>
          ))}
        </select>
        <span className="text-sm px-2 py-0.5 border rounded bg-background"
          style={{ fontFamily: style.fontFamily || undefined, color: style.color || undefined }}>
          Sample text
        </span>
      </div>
    </div>
  );
}

// ── SectionRow ─────────────────────────────────────────────────────────────────

function SectionRow({ section, index, total, sectionStyle, onChange, onMove, onDelete }: {
  section: Section;
  index: number;
  total: number;
  sectionStyle: HeadingStyle;
  onChange: (s: Section) => void;
  onMove: (dir: "up" | "down") => void;
  onDelete: () => void;
}) {
  return (
    <div className="border rounded-lg bg-card overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2.5">
        <div className="flex flex-col gap-0.5 shrink-0">
          <button type="button" onClick={() => onMove("up")} disabled={index === 0}
            className="h-4 w-5 flex items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-25 transition-colors">
            <ChevronUp className="h-3 w-3" />
          </button>
          <button type="button" onClick={() => onMove("down")} disabled={index === total - 1}
            className="h-4 w-5 flex items-center justify-center rounded text-muted-foreground hover:text-foreground disabled:opacity-25 transition-colors">
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>

        <Input
          value={section.label}
          onChange={e => onChange({ ...section, label: e.target.value })}
          placeholder="Section name"
          className="h-8 text-sm flex-1 border-0 shadow-none focus-visible:ring-0 px-1"
          style={toStyle(sectionStyle)}
        />

        <button type="button"
          onClick={() => onChange({ ...section, required: !section.required })}
          className={cn(
            "text-[10px] px-2 py-0.5 rounded-full border font-medium transition-colors shrink-0",
            section.required
              ? "bg-primary/10 text-primary border-primary/30"
              : "text-muted-foreground border-border hover:border-muted-foreground",
          )}>
          {section.required ? "Required" : "Optional"}
        </button>

        {total > 1 && (
          <button type="button" onClick={onDelete}
            className="h-6 w-6 flex items-center justify-center rounded text-muted-foreground hover:text-destructive transition-colors shrink-0">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

// ── ReportPreview ──────────────────────────────────────────────────────────────

const PREVIEW_CONTENT: Record<string, string> = {
  "Clinical History": "Patient presents with relevant clinical indication for imaging.",
  "Technique": "Images acquired per standard departmental protocol.",
  "Findings": "Systematic review of findings documented here.",
  "Impression": "1. No acute findings identified.\n2. Recommend clinical correlation.",
};

function ReportPreview({ sections, sectionStyle, sectionDivider, impressionBox, bodyStyle }: {
  sections: Section[];
  sectionStyle: HeadingStyle;
  sectionDivider: boolean;
  impressionBox: boolean;
  bodyStyle: BodyStyle;
}) {
  if (sections.length === 0) {
    return (
      <div className="bg-white border rounded-lg shadow-sm p-8 min-h-[300px] flex items-center justify-center">
        <p className="text-muted-foreground text-sm">Add sections to see a preview</p>
      </div>
    );
  }

  return (
    <div className="bg-white border rounded-lg shadow-sm px-10 py-8 space-y-5 text-sm leading-relaxed"
      style={{
        fontFamily: bodyStyle.fontFamily || undefined,
        color: bodyStyle.color || undefined,
      }}>
      {sections.map(sec => {
        const isImpression = /impression/i.test(sec.label);
        const showBox = isImpression && impressionBox;
        return (
          <div key={sec.id} className={cn(showBox && "bg-blue-50 border-l-4 border-blue-500 px-3 py-2 rounded-r-lg -mx-2")}>
            <div
              style={toStyle(sectionStyle)}
              className={cn("text-base mb-2", sectionDivider && !showBox ? "pb-1 border-b border-gray-300" : "pb-0")}
            >
              {sec.label || "Section Name"}
            </div>
            <p className={cn("text-xs whitespace-pre-line", showBox ? "text-blue-900" : "text-gray-500")}>
              {PREVIEW_CONTENT[sec.label] ?? `Content for ${(sec.label || "this section").toLowerCase()} will appear here.`}
            </p>
          </div>
        );
      })}
    </div>
  );
}

// ── Toggle ─────────────────────────────────────────────────────────────────────

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0",
        checked ? "bg-primary" : "bg-muted-foreground/30",
      )}>
      <span className={cn(
        "inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform",
        checked ? "translate-x-4" : "translate-x-0.5",
      )} />
    </button>
  );
}

// ── EditorState ────────────────────────────────────────────────────────────────

interface EditorState {
  name: string;
  modality: ModalityKey;
  description: string;
  sectionStyle: HeadingStyle;
  subsectionStyle: HeadingStyle;
  bodyStyle: BodyStyle;
  sectionDivider: boolean;
  impressionBox: boolean;
  sections: Section[];
}

function withFontFallback(style: Partial<HeadingStyle>): HeadingStyle {
  return { ...DEFAULT_SECTION_STYLE, ...style, fontFamily: style.fontFamily ?? "" };
}

function initEditorState(template: Template | null): EditorState {
  if (!template) {
    return {
      name: "", modality: "CT", description: "",
      sectionStyle: { ...DEFAULT_SECTION_STYLE },
      subsectionStyle: { ...DEFAULT_SUBSECTION_STYLE },
      bodyStyle: { ...DEFAULT_BODY_STYLE },
      sectionDivider: true,
      impressionBox: true,
      sections: DEFAULT_SECTIONS.map(s => ({ ...s, id: uid() })),
    };
  }
  const modality = (MODALITIES.includes(template.modality as ModalityKey)
    ? template.modality : "General") as ModalityKey;
  const v2 = parseBlocksV2(template.blocks);
  if (v2) {
    return {
      name: template.name, modality,
      description: template.description ?? "",
      sectionStyle: withFontFallback(v2.sectionStyle),
      subsectionStyle: withFontFallback(v2.subsectionStyle ?? DEFAULT_SUBSECTION_STYLE),
      bodyStyle: v2.bodyStyle ?? { ...DEFAULT_BODY_STYLE },
      sectionDivider: v2.sectionDivider,
      impressionBox: v2.impressionBox,
      sections: v2.sections,
    };
  }
  return {
    name: template.name, modality,
    description: template.description ?? "",
    sectionStyle: { ...DEFAULT_SECTION_STYLE },
    subsectionStyle: { ...DEFAULT_SUBSECTION_STYLE },
    bodyStyle: { ...DEFAULT_BODY_STYLE },
    sectionDivider: true,
    impressionBox: true,
    sections: sectionsFromOldBlocks(template.blocks),
  };
}

// ── TemplateEditor ─────────────────────────────────────────────────────────────

function TemplateEditor({ template, onSave, onCancel, isBusy }: {
  template: Template | null;
  onSave: (state: EditorState) => void;
  onCancel: () => void;
  isBusy: boolean;
}) {
  const [state, setState] = useState<EditorState>(() => initEditorState(template));
  const set = useCallback((patch: Partial<EditorState>) => setState(s => ({ ...s, ...patch })), []);

  function moveSection(idx: number, dir: "up" | "down") {
    const secs = [...state.sections];
    const target = dir === "up" ? idx - 1 : idx + 1;
    if (target < 0 || target >= secs.length) return;
    [secs[idx], secs[target]] = [secs[target], secs[idx]];
    set({ sections: secs });
  }

  function updateSection(idx: number, s: Section) {
    const secs = [...state.sections];
    secs[idx] = s;
    set({ sections: secs });
  }

  function addSection() {
    set({ sections: [...state.sections, { id: uid(), label: "", required: false }] });
  }

  function deleteSection(idx: number) {
    if (state.sections.length <= 1) return;
    set({ sections: state.sections.filter((_, i) => i !== idx) });
  }

  function handleSave() {
    if (!state.name.trim()) { toast.error("Template name is required"); return; }
    if (state.sections.some(s => !s.label.trim())) { toast.error("All sections need a name"); return; }
    onSave(state);
  }

  return (
    <div className="space-y-6">
      {/* Top bar */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="sm" onClick={onCancel} className="gap-1.5">
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <h1 className="text-xl font-bold flex-1">{template ? "Edit Template" : "New Template"}</h1>
        <Button variant="outline" onClick={onCancel}>Cancel</Button>
        <Button onClick={handleSave} disabled={isBusy}>
          {isBusy && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          {template ? "Save Changes" : "Create Template"}
        </Button>
      </div>

      <div className="grid grid-cols-[1fr_1fr] gap-8 items-start">
        {/* ── Left: Builder ── */}
        <div className="space-y-6">
          {/* Basic info */}
          <div className="space-y-3">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Template Info</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 space-y-1.5">
                <Label>Name</Label>
                <Input placeholder="e.g. CT Chest with Contrast" value={state.name}
                  onChange={e => set({ name: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Modality</Label>
                <Select value={state.modality} onValueChange={v => set({ modality: v as ModalityKey })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {MODALITIES.map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Description <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
                <Input placeholder="Brief description" value={state.description}
                  onChange={e => set({ description: e.target.value })} />
              </div>
            </div>
          </div>

          {/* Styles & Options */}
          <div className="border rounded-lg p-4 space-y-4 bg-muted/20">
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Styles & Options</p>

            <StylePicker
              label="Section headings (e.g. FINDINGS, IMPRESSION)"
              style={state.sectionStyle}
              onChange={ss => set({ sectionStyle: ss })}
            />

            {/* Dividers & Boxes */}
            <div className="border-t pt-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Section divider line</p>
                  <p className="text-xs text-muted-foreground">Underline beneath each section heading</p>
                </div>
                <Toggle checked={state.sectionDivider} onChange={v => set({ sectionDivider: v })} />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium">Impression highlight box</p>
                  <p className="text-xs text-muted-foreground">Show Impression in a blue callout box</p>
                </div>
                <Toggle checked={state.impressionBox} onChange={v => set({ impressionBox: v })} />
              </div>
            </div>

            {/* Body text style */}
            <div className="border-t pt-4">
              <BodyStylePicker
                style={state.bodyStyle}
                onChange={bs => set({ bodyStyle: bs })}
              />
            </div>
          </div>

          {/* Sections */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Report Sections</p>
              <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={addSection}>
                <Plus className="h-3.5 w-3.5 mr-1" /> Add Section
              </Button>
            </div>
            <div className="space-y-2">
              {state.sections.map((sec, idx) => (
                <SectionRow
                  key={sec.id}
                  section={sec}
                  index={idx}
                  total={state.sections.length}
                  sectionStyle={state.sectionStyle}
                  onChange={s => updateSection(idx, s)}
                  onMove={dir => moveSection(idx, dir)}
                  onDelete={() => deleteSection(idx)}
                />
              ))}
            </div>
          </div>
        </div>

        {/* ── Right: Preview ── */}
        <div className="space-y-3 sticky top-6">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-widest">Live Preview</p>
          <ReportPreview
            sections={state.sections}
            sectionStyle={state.sectionStyle}
            sectionDivider={state.sectionDivider}
            impressionBox={state.impressionBox}
            bodyStyle={state.bodyStyle}
          />
        </div>
      </div>
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────────

export default function Templates() {
  const queryClient = useQueryClient();
  const { data: templates, isLoading } = useQuery({ queryKey: ["templates"], queryFn: getTemplates });

  const [view, setView] = useState<"library" | "create" | "edit">("library");
  const [editingTemplate, setEditingTemplate] = useState<Template | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  const deleteTemplateMutation = useMutation({
    mutationFn: (id: number) => deleteTemplate(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["templates"] });
      toast.success("Template deleted");
      setDeleteId(null);
    },
    onError: () => toast.error("Failed to delete template"),
  });

  const createTemplateMutation = useMutation({
    mutationFn: (input: Parameters<typeof createTemplate>[0]) => createTemplate(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["templates"] });
      toast.success("Template created");
      setView("library");
    },
    onError: () => toast.error("Failed to create template"),
  });

  const updateTemplateMutation = useMutation({
    mutationFn: ({ id, input }: { id: number; input: Parameters<typeof updateTemplate>[1] }) =>
      updateTemplate(id, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["templates"] });
      toast.success("Template saved");
      setView("library");
      setEditingTemplate(null);
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "Failed to save template"),
  });

  function handleSave(state: EditorState) {
    const blocks = JSON.stringify({
      version: 2,
      sectionStyle: state.sectionStyle,
      subsectionStyle: state.subsectionStyle,
      bodyStyle: state.bodyStyle,
      sectionDivider: state.sectionDivider,
      impressionBox: state.impressionBox,
      sections: state.sections,
    });

    if (view === "create") {
      createTemplateMutation.mutate({
        name: state.name.trim(),
        modality: state.modality,
        description: state.description.trim() || undefined,
        blocks,
      });
    } else if (view === "edit" && editingTemplate) {
      updateTemplateMutation.mutate({
        id: editingTemplate.id,
        input: {
          name: state.name.trim(),
          modality: state.modality,
          description: state.description.trim() || undefined,
          blocks,
        },
      });
    }
  }

  const isBusy = createTemplateMutation.isPending || updateTemplateMutation.isPending;

  const groupedTemplates = MODALITIES.reduce<Record<string, typeof templates>>((acc, mod) => {
    const group = templates?.filter(t => t.modality === mod) || [];
    if (group.length > 0) acc[mod] = group;
    return acc;
  }, {});

  if (view === "create" || view === "edit") {
    return (
      <div className="p-8 max-w-6xl mx-auto">
        <TemplateEditor
          template={editingTemplate}
          onSave={handleSave}
          onCancel={() => { setView("library"); setEditingTemplate(null); }}
          isBusy={isBusy}
        />
      </div>
    );
  }

  // ── Library view ────────────────────────────────────────────────────────────
  return (
    <div className="p-8 max-w-6xl mx-auto space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Template Library</h1>
          <p className="text-muted-foreground mt-1">Define report sections, heading styles, and formatting options.</p>
        </div>
        <Button onClick={() => { setEditingTemplate(null); setView("create"); }}>
          <Plus className="h-4 w-4 mr-2" />New Template
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      ) : !templates || templates.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
          <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center">
            <LayoutTemplate className="h-8 w-8 text-muted-foreground" />
          </div>
          <div>
            <p className="font-medium text-lg">No templates yet</p>
            <p className="text-muted-foreground text-sm mt-1">Create your first template to get started.</p>
          </div>
          <Button onClick={() => setView("create")}>Create Template</Button>
        </div>
      ) : (
        <div className="space-y-10">
          {Object.entries(groupedTemplates).map(([modality, group]) => (
            <div key={modality}>
              <div className="flex items-center gap-3 mb-4">
                <h2 className="text-lg font-semibold tracking-tight">{modality}</h2>
                <span className="text-sm text-muted-foreground">
                  {group?.length} template{group?.length !== 1 ? "s" : ""}
                </span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {group?.map(template => (
                  <Card key={template.id}
                    className="group relative flex flex-col hover:border-primary/50 hover:shadow-md transition-all duration-200 cursor-default">
                    <CardHeader className="pb-2 pt-4 px-4">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold text-sm leading-tight line-clamp-2 flex-1">{template.name}</p>
                        {template.isSystem
                          ? <Lock className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                          : (
                            <button
                              onClick={() => { setEditingTemplate(template); setView("edit"); }}
                              className="opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground shrink-0"
                              title="Edit template">
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                      </div>
                    </CardHeader>
                    <CardContent className="px-4 py-0 flex-1">
                      <p className="text-xs text-muted-foreground line-clamp-2 min-h-[2.5rem]">
                        {template.description || getSectionsPreview(template.blocks)}
                      </p>
                    </CardContent>
                    <CardFooter className="px-4 py-3 flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className={cn("text-[10px] font-medium border", MODALITY_COLORS[modality])}>
                          {modality}
                        </Badge>
                        {template.isSystem && (
                          <Badge variant="secondary" className="text-[10px]">System</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        {template.isSystem ? (
                          <Button variant="ghost" size="icon"
                            className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity text-muted-foreground hover:text-foreground"
                            title="Duplicate to My Templates"
                            disabled={createTemplateMutation.isPending}
                            onClick={() => createTemplateMutation.mutate({
                              name: `Copy of ${template.name}`,
                              modality: template.modality,
                              description: template.description || undefined,
                              blocks: template.blocks,
                            })}>
                            <Copy className="h-3 w-3" />
                          </Button>
                        ) : (
                          <Button variant="ghost" size="icon"
                            className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity hover:text-destructive hover:bg-destructive/10"
                            onClick={() => setDeleteId(template.id)}>
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        )}
                      </div>
                    </CardFooter>
                  </Card>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <AlertDialog open={!!deleteId} onOpenChange={open => !open && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete template?</AlertDialogTitle>
            <AlertDialogDescription>
              This template will be permanently deleted. Reports using it are unaffected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteId && deleteTemplateMutation.mutate(deleteId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleteTemplateMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
