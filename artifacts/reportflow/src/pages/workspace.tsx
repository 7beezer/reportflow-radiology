import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useParams, useLocation, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getReport, updateReport, structureReport, finalizeReport, isTauri,
  checkWhisperModelReady, downloadWhisperModel, getTemplates,
} from "@/lib/backend";
import { WhisperRecorder, WebSpeechRecorder, canUseWhisper } from "@/lib/whisper";
import { buildTemplateSkeletonHtml, parseTemplateSections } from "@/lib/template-utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import {
  Mic, MicOff, Sparkles, CheckCircle, ArrowLeft, Save, Loader2,
  RotateCcw, FileText, Bold, Italic, Underline as UnderlineIcon,
  List, ListOrdered, AlignLeft, AlignCenter, AlignRight, Type, LayoutTemplate, Eye, Clock, X,
} from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { useEditor, EditorContent, Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import Underline from "@tiptap/extension-underline";

// ── Toolbar ───────────────────────────────────────────────────────────────────

function TB({ onClick, active, title, children }: {
  onClick: () => void; active?: boolean; title: string; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      title={title}
      className={cn(
        "h-7 w-7 flex items-center justify-center rounded transition-colors text-xs",
        active ? "bg-primary text-primary-foreground" : "hover:bg-accent text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor | null }) {
  // Re-render whenever the editor selection or content changes so active states update
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const update = () => forceUpdate(n => n + 1);
    editor.on("transaction", update);
    editor.on("selectionUpdate", update);
    return () => {
      editor.off("transaction", update);
      editor.off("selectionUpdate", update);
    };
  }, [editor]);

  if (!editor) return null;
  const e = editor;
  return (
    <div className="flex items-center gap-0.5 px-3 py-2 border-b bg-muted/40 flex-wrap">
      <TB onClick={() => e.chain().focus().toggleHeading({ level: 1 }).run()} active={e.isActive("heading", { level: 1 })} title="Heading 1"><span className="font-bold text-xs">H1</span></TB>
      <TB onClick={() => e.chain().focus().toggleHeading({ level: 2 }).run()} active={e.isActive("heading", { level: 2 })} title="Heading 2"><span className="font-bold text-xs">H2</span></TB>
      <TB onClick={() => e.chain().focus().toggleHeading({ level: 3 }).run()} active={e.isActive("heading", { level: 3 })} title="Heading 3"><span className="font-bold text-xs">H3</span></TB>
      <div className="w-px h-4 bg-border mx-1" />
      <TB onClick={() => e.chain().focus().toggleBold().run()} active={e.isActive("bold")} title="Bold"><Bold className="h-3.5 w-3.5" /></TB>
      <TB onClick={() => e.chain().focus().toggleItalic().run()} active={e.isActive("italic")} title="Italic"><Italic className="h-3.5 w-3.5" /></TB>
      <TB onClick={() => e.chain().focus().toggleUnderline().run()} active={e.isActive("underline")} title="Underline"><UnderlineIcon className="h-3.5 w-3.5" /></TB>
      <div className="w-px h-4 bg-border mx-1" />
      <TB onClick={() => e.chain().focus().toggleBulletList().run()} active={e.isActive("bulletList")} title="Bullet list"><List className="h-3.5 w-3.5" /></TB>
      <TB onClick={() => e.chain().focus().toggleOrderedList().run()} active={e.isActive("orderedList")} title="Numbered list"><ListOrdered className="h-3.5 w-3.5" /></TB>
      <div className="w-px h-4 bg-border mx-1" />
      <TB onClick={() => e.chain().focus().setTextAlign("left").run()} active={e.isActive({ textAlign: "left" })} title="Align left"><AlignLeft className="h-3.5 w-3.5" /></TB>
      <TB onClick={() => e.chain().focus().setTextAlign("center").run()} active={e.isActive({ textAlign: "center" })} title="Align center"><AlignCenter className="h-3.5 w-3.5" /></TB>
      <TB onClick={() => e.chain().focus().setTextAlign("right").run()} active={e.isActive({ textAlign: "right" })} title="Align right"><AlignRight className="h-3.5 w-3.5" /></TB>
      <div className="w-px h-4 bg-border mx-1" />
      <TB onClick={() => e.chain().focus().setParagraph().run()} active={e.isActive("paragraph")} title="Paragraph"><Type className="h-3.5 w-3.5" /></TB>
    </div>
  );
}

// ── Live dictation status bar ─────────────────────────────────────────────────

function DictationBar({ isListening, isProcessingChunk, interimText, isWhisper }: {
  isListening: boolean; isProcessingChunk: boolean; interimText: string; isWhisper: boolean;
}) {
  if (!isListening) return null;
  return (
    <div className="px-4 py-2 border-b bg-red-50/60 dark:bg-red-950/20 border-red-200/60 dark:border-red-900/40 flex items-start gap-2.5 min-h-[2.25rem] shrink-0">
      {isProcessingChunk ? (
        <><Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin text-amber-500" />
          <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">Transcribing…</span></>
      ) : interimText ? (
        <><motion.span className="mt-1 shrink-0 w-2 h-2 rounded-full bg-red-500"
          animate={{ scale: [1, 1.5, 1], opacity: [1, 0.5, 1] }} transition={{ duration: 0.9, repeat: Infinity }} />
          <span className="text-xs text-muted-foreground italic leading-relaxed">{interimText}<span className="animate-pulse">▌</span></span></>
      ) : (
        <><motion.span className="mt-1 shrink-0 w-2 h-2 rounded-full bg-red-500"
          animate={{ scale: [1, 1.5, 1], opacity: [1, 0.5, 1] }} transition={{ duration: 1.1, repeat: Infinity }} />
          <span className="text-xs text-red-500 dark:text-red-400 font-medium">
            {isWhisper ? "Listening — streaming transcription" : "Listening…"}
          </span></>
      )}
    </div>
  );
}

// ── Template style helper ─────────────────────────────────────────────────────

interface WorkspaceStyleCss {
  h2: string;
  h3: string;
  sectionDivider: boolean;
  bodyFontFamily: string;
  bodyColor: string;
}

function parseTemplateStyleCss(blocks: string): WorkspaceStyleCss | null {
  try {
    const p = JSON.parse(blocks) as Record<string, unknown>;
    if (p?.version !== 2) return null;
    const sectionDivider = p.sectionDivider !== false;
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
    let h2Css = toCss((p.sectionStyle as Record<string, unknown>) || {});
    if (!sectionDivider) {
      h2Css += (h2Css ? "; " : "") + "border-bottom: none !important; padding-bottom: 0 !important";
    }
    const bodyStyle = (p.bodyStyle as Record<string, unknown>) || {};
    return {
      h2: h2Css,
      h3: toCss((p.subsectionStyle as Record<string, unknown>) || {}),
      sectionDivider,
      bodyFontFamily: (bodyStyle.fontFamily as string) || "",
      bodyColor: (bodyStyle.color as string) || "",
    };
  } catch { return null; }
}


// ── Main ──────────────────────────────────────────────────────────────────────

export default function Workspace() {
  const { id } = useParams<{ id: string }>();
  const reportId = parseInt(id!, 10);
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const { data: report, isLoading } = useQuery({
    queryKey: ["report", reportId],
    queryFn: () => getReport(reportId),
    enabled: !!reportId,
  });

  const updateMut = useMutation({
    mutationFn: (data: Parameters<typeof updateReport>[1]) => updateReport(reportId, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["report", reportId] }),
  });
  const finalizeMut = useMutation({
    mutationFn: () => finalizeReport(reportId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["report", reportId] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
      queryClient.invalidateQueries({ queryKey: ["report-stats"] });
      toast.success("Report finalized");
      setLocation(`/reports/${reportId}`);
    },
    onError: (err) => toast.error(`Failed to finalize: ${err instanceof Error ? err.message : "unknown error"}`),
  });

  const [rawDictation, setRawDictation] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isStructured, setIsStructured] = useState(false);
  const [isStructuring, setIsStructuring] = useState(false);
  const [retryCountdown, setRetryCountdown] = useState<number | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [whisperReady, setWhisperReady] = useState(false);
  const [whisperDownloading, setWhisperDownloading] = useState(false);
  const [whisperDownloadPercent, setWhisperDownloadPercent] = useState<number | null>(null);
  const [isProcessingChunk, setIsProcessingChunk] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [activeTemplateId, setActiveTemplateId] = useState<number | null>(null);
  const [structuredTemplateId, setStructuredTemplateId] = useState<number | null>(null);
  const [templateChanged, setTemplateChanged] = useState(false);
  const [showTemplatePreview, setShowTemplatePreview] = useState(false);
  const dictationBaseRef = useRef("");

  const { data: templates } = useQuery({ queryKey: ["templates"], queryFn: getTemplates });

  const activeTemplate = useMemo(
    () => templates?.find(t => t.id === activeTemplateId) ?? null,
    [templates, activeTemplateId],
  );
  const templateStyleCss = useMemo(
    () => (activeTemplate ? parseTemplateStyleCss(activeTemplate.blocks) : null),
    [activeTemplate],
  );

  const whisperRecRef = useRef<WhisperRecorder | null>(null);
  const webSpeechRef = useRef<WebSpeechRecorder | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rawDictationRef = useRef(rawDictation);
  useEffect(() => { rawDictationRef.current = rawDictation; }, [rawDictation]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Underline,
    ],
    content: "",
    editorProps: {
      attributes: {
        class: [
          "focus:outline-none px-10 py-8 min-h-[860px]",
          // H1 — document title style
          "[&_h1]:text-2xl [&_h1]:font-bold [&_h1]:text-foreground [&_h1]:mt-8 [&_h1]:mb-4",
          // H2 — section heading with accent underline
          "[&_h2]:text-sm [&_h2]:font-bold [&_h2]:uppercase [&_h2]:tracking-widest",
          "[&_h2]:text-primary [&_h2]:mt-7 [&_h2]:mb-3 [&_h2]:pb-1.5",
          "[&_h2]:border-b-2 [&_h2]:border-primary/50",
          "[&_h2:first-child]:mt-0",
          // H3 — organ/system sub-heading
          "[&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground [&_h3]:mt-4 [&_h3]:mb-1.5",
          // Paragraphs
          "[&_p]:text-sm [&_p]:leading-7 [&_p]:text-foreground [&_p]:my-2 [&_p:first-child]:mt-0",
          // Lists
          "[&_ul]:list-disc [&_ul]:pl-6 [&_ul]:my-2 [&_li]:my-1 [&_li]:text-sm [&_li]:leading-6",
          "[&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:my-2",
          // Inline marks
          "[&_strong]:font-semibold [&_em]:italic [&_u]:underline",
        ].join(" "),
      },
    },
    onUpdate: ({ editor }) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        if (editor.isDestroyed) return;
        setIsSaving(true);
        updateMut.mutate({ structuredContent: editor.getHTML() }, { onSettled: () => setIsSaving(false) });
      }, 2000);
    },
  });

  useEffect(() => {
    if (report?.templateId != null) {
      setActiveTemplateId(report.templateId);
    }
  }, [report?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyTemplateToEditor = useCallback((templateId: number | null, options?: { forceSkeleton?: boolean }) => {
    if (!editor) return;
    const template = templateId != null ? templates?.find(t => t.id === templateId) : null;
    if (template) {
      const skeleton = buildTemplateSkeletonHtml(template.blocks);
      if (skeleton) editor.commands.setContent(skeleton);
      return;
    }
    if (options?.forceSkeleton) {
      editor.commands.setContent("");
    }
  }, [editor, templates]);

  useEffect(() => {
    if (!report || !editor) return;
    setRawDictation(report.rawDictation ?? "");
    if (report.structuredContent) {
      const hasHtml = report.structuredContent.includes("<");
      if (hasHtml) {
        editor.commands.setContent(report.structuredContent);
      } else {
        const html = `<p>${report.structuredContent.replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
        editor.commands.setContent(html);
      }
      setIsStructured(true);
      setStructuredTemplateId(report.templateId ?? null);
      setTemplateChanged(false);
    } else if (report.clinicalHistory || report.findings || report.impression) {
      const html = [
        report.clinicalHistory ? `<h2>Clinical History</h2><p>${report.clinicalHistory}</p>` : "",
        report.findings ? `<h2>Findings</h2><p>${report.findings}</p>` : "",
        report.impression ? `<h2>Impression</h2><p>${report.impression}</p>` : "",
      ].filter(Boolean).join("");
      editor.commands.setContent(html);
      setIsStructured(true);
      setStructuredTemplateId(report.templateId ?? null);
      setTemplateChanged(false);
    } else if (report.templateId != null && templates?.length) {
      applyTemplateToEditor(report.templateId);
      setIsStructured(false);
      setStructuredTemplateId(null);
    }
  }, [report?.id, templates]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (canUseWhisper()) checkWhisperModelReady().then(setWhisperReady);
  }, []);

  const autoSaveDictation = useCallback((text: string) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      setIsSaving(true);
      updateMut.mutate({ rawDictation: text }, { onSettled: () => setIsSaving(false) });
    }, 1500);
  }, [updateMut]);

  const appendTranscript = useCallback((text: string) => {
    setRawDictation(prev => {
      const next = prev ? `${prev} ${text}` : text;
      autoSaveDictation(next);
      return next;
    });
  }, [autoSaveDictation]);

  const handleDownloadModel = async () => {
    setWhisperDownloading(true);
    setWhisperDownloadPercent(0);
    let unlistenFn: (() => void) | undefined;
    try {
      if (isTauri()) {
        const { listen } = await import("@tauri-apps/api/event");
        unlistenFn = await listen<{ downloaded: number; total: number; percent: number }>(
          "whisper-download-progress",
          (evt) => { setWhisperDownloadPercent(Math.round(evt.payload.percent)); }
        );
      }
      await downloadWhisperModel();
      setWhisperReady(true);
      toast.success("Voice engine ready — dictation enabled");
    } catch { toast.error("Failed to set up voice engine"); }
    finally {
      unlistenFn?.();
      setWhisperDownloading(false);
      setWhisperDownloadPercent(null);
    }
  };

  const updateDictationFromStream = useCallback((sessionText: string, tentative: string) => {
    const prefix = dictationBaseRef.current;
    const combined = joinDictation(prefix, sessionText);
    const display = tentative ? `${combined} ${tentative}`.trim() : combined;
    setRawDictation(display);
    setInterimText(tentative);
    if (sessionText.trim()) autoSaveDictation(combined);
  }, [autoSaveDictation]);

  function joinDictation(prefix: string, session: string): string {
    if (!prefix) return session.trim();
    if (!session.trim()) return prefix;
    return `${prefix} ${session.trim()}`;
  }

  const toggleMic = async () => {
    if (canUseWhisper()) {
      if (!whisperReady) {
        toast.info("Setting up the voice engine…");
        handleDownloadModel();
        return;
      }
      if (isListening) {
        setIsListening(false);
        if (!whisperRecRef.current) return;
        try {
          setIsProcessingChunk(true);
          await whisperRecRef.current.stop();
          dictationBaseRef.current = rawDictationRef.current.trim();
          toast.success("Transcription complete");
        } catch (err) { toast.error(`Transcription failed: ${err}`); }
        finally { setIsProcessingChunk(false); setInterimText(""); }
        whisperRecRef.current = null;
      } else {
        try {
          dictationBaseRef.current = rawDictationRef.current.trim();
          const rec = new WhisperRecorder();
          await rec.start({
            onTranscript: (full, tentative) => updateDictationFromStream(full, tentative),
            onProcessing: (active) => setIsProcessingChunk(active),
            onError: (msg) => {
              toast.error(msg);
              if (msg.startsWith("Dictation stopped")) {
                setIsListening(false);
                setInterimText("");
                whisperRecRef.current = null;
              }
            },
          });
          whisperRecRef.current = rec;
          setIsListening(true);
        } catch { toast.error("Could not access microphone."); }
      }
      return;
    }

    if (isListening) {
      webSpeechRef.current?.stop();
      setIsListening(false);
      setInterimText("");
      return;
    }
    webSpeechRef.current = new WebSpeechRecorder(
      (text, isFinal) => {
        if (isFinal) { appendTranscript(text); setInterimText(""); }
        else setInterimText(text);
      },
      (msg) => { toast.error(msg); setIsListening(false); setInterimText(""); },
    );
    webSpeechRef.current.start();
    setIsListening(true);
  };

  const handleTemplateChange = useCallback((value: string) => {
    const id = value === "none" ? null : parseInt(value, 10);
    setActiveTemplateId(id);
    setShowTemplatePreview(false);

    if (isStructured && id === structuredTemplateId && report?.structuredContent) {
      editor?.commands.setContent(report.structuredContent);
      setTemplateChanged(false);
      setIsStructured(true);
      updateMut.mutate({ templateId: id });
      return;
    }

    if (isStructured && id !== structuredTemplateId) {
      setTemplateChanged(true);
      setIsStructured(false);
      applyTemplateToEditor(id, { forceSkeleton: true });
    } else {
      setTemplateChanged(false);
      applyTemplateToEditor(id, { forceSkeleton: true });
      if (!isStructured) setIsStructured(false);
    }

    updateMut.mutate({ templateId: id });
  }, [updateMut, isStructured, structuredTemplateId, report?.structuredContent, editor, applyTemplateToEditor]);

  // Use a ref so startRetryCountdown can call handleStructure without circular deps
  const handleStructureRef = useRef<() => void>(() => {});

  const startRetryCountdown = useCallback((seconds: number) => {
    if (retryTimerRef.current) clearInterval(retryTimerRef.current);
    setRetryCountdown(seconds);
    let remaining = seconds;
    retryTimerRef.current = setInterval(() => {
      remaining -= 1;
      setRetryCountdown(remaining);
      if (remaining <= 0) {
        clearInterval(retryTimerRef.current!);
        retryTimerRef.current = null;
        setRetryCountdown(null);
        handleStructureRef.current();
      }
    }, 1000);
  }, []);

  const cancelRetry = useCallback(() => {
    if (retryTimerRef.current) { clearInterval(retryTimerRef.current); retryTimerRef.current = null; }
    setRetryCountdown(null);
  }, []);

  // Cleanup on unmount
  useEffect(() => () => { if (retryTimerRef.current) clearInterval(retryTimerRef.current); }, []);

  const handleStructure = useCallback(async () => {
    if (!rawDictation.trim()) { toast.error("Please add some dictation first."); return; }
    if (retryTimerRef.current) { clearInterval(retryTimerRef.current); retryTimerRef.current = null; }
    setRetryCountdown(null);
    setIsStructuring(true);
    setTemplateChanged(false);
    try {
      const result = await structureReport(reportId, {
        rawDictation,
        templateId: activeTemplateId ?? undefined,
      });

      // Prefer HTML structuredContent; rebuild from sections if it's plain text
      const hasHtml = (result.structuredContent ?? "").includes("<h");
      const html = hasHtml
        ? result.structuredContent
        : [
          result.clinicalHistory ? `<h2>Clinical History</h2><p>${result.clinicalHistory}</p>` : "",
          result.findings ? `<h2>Findings</h2><p>${result.findings}</p>` : "",
          result.impression ? `<h2>Impression</h2><p>${result.impression}</p>` : "",
        ].filter(Boolean).join("");

      editor?.commands.setContent(html);
      await updateMut.mutateAsync({
        clinicalHistory: result.clinicalHistory,
        findings: result.findings,
        impression: result.impression,
        structuredContent: html,
      });
      setIsStructured(true);
      setStructuredTemplateId(activeTemplateId);
      setTemplateChanged(false);
      queryClient.invalidateQueries({ queryKey: ["report", reportId] });
      toast.success("Report structured — review and edit as needed.");
    } catch (err) {
      // Extract raw message — Tauri rejects with plain strings, web with Error objects
      const rawMsg =
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : "";

      // Rate-limit sentinel: "RATE_LIMITED:N"
      const m = rawMsg.match(/^RATE_LIMITED:(\d+)/);
      if (m) {
        const secs = parseInt(m[1], 10);
        setIsStructuring(false);
        startRetryCountdown(secs);
        return;
      }

      // Map low-level network / offline errors to a friendly message
      const lower = rawMsg.toLowerCase();
      const isNetworkError =
        !navigator.onLine ||
        lower.includes("failed to fetch") ||
        lower.includes("network request failed") ||
        lower.includes("networkerror") ||
        lower.includes("connection failed") ||
        lower.includes("tcp connect") ||
        lower.includes("dns error") ||
        lower.includes("connection refused") ||
        lower.includes("network is unreachable") ||
        lower.includes("no route to host") ||
        lower.includes("err_internet_disconnected") ||
        lower.includes("err_network");

      toast.error(
        isNetworkError
          ? "You appear to be offline. Check your connection and try again."
          : rawMsg || "Failed to structure report. Please try again.",
      );
    } finally { setIsStructuring(false); }
  }, [rawDictation, reportId, activeTemplateId, editor, updateMut, queryClient, startRetryCountdown]);

  // Keep the ref in sync
  useEffect(() => { handleStructureRef.current = handleStructure; }, [handleStructure]);

  const handleFinalize = async () => {
    if (!isStructured) { toast.error("Please structure the report before finalizing."); return; }
    try {
      if (editor) {
        await updateMut.mutateAsync({ structuredContent: editor.getHTML() });
      }
      finalizeMut.mutate();
    } catch { toast.error("Failed to save before finalizing."); }
  };

  if (isLoading) return (
    <div className="flex items-center justify-center h-full">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
    </div>
  );
  if (!report) return (
    <div className="flex flex-col items-center justify-center h-full gap-4">
      <FileText className="h-12 w-12 text-muted-foreground" />
      <p className="text-muted-foreground">Report not found</p>
      <Link href="/"><Button variant="outline">Back to Dashboard</Button></Link>
    </div>
  );

  const micLabel = canUseWhisper()
    ? whisperReady ? (isListening ? "Stop" : "Dictate") : "Set Up Voice"
    : isListening ? "Stop" : "Dictate";

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-background">
      {/* Header */}
      <div className="flex items-center justify-between px-5 py-3 border-b bg-card shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/"><Button variant="ghost" size="icon" className="h-8 w-8 rounded-full shrink-0"><ArrowLeft className="h-4 w-4" /></Button></Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="font-semibold text-sm leading-none truncate">{report.patientName}</h1>
              <Badge variant="secondary" className="text-xs">{report.modality}</Badge>
              <Badge variant={report.status === "finalized" ? "default" : "outline"} className="text-xs capitalize">{report.status}</Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5 truncate">
              ID: {report.patientId} &bull; {report.studyType} &bull; {report.studyDate}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isSaving && <span className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />Saving…</span>}
          {isStructured && (
            <Button variant="outline" size="sm" onClick={() => {
              if (editor) updateMut.mutate({ structuredContent: editor.getHTML() }, { onSuccess: () => toast.success("Saved") });
            }} disabled={updateMut.isPending}>
              <Save className="h-3.5 w-3.5 mr-1.5" /> Save
            </Button>
          )}
          <Button size="sm" onClick={handleFinalize}
            disabled={finalizeMut.isPending || !isStructured || report.status === "finalized"}
            className="font-medium">
            {finalizeMut.isPending
              ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Finalizing…</>
              : <><CheckCircle className="h-3.5 w-3.5 mr-1.5" />Finalize Report</>}
          </Button>
        </div>
      </div>

      {/* Split pane */}
      <div className="flex flex-1 overflow-hidden min-w-0">

        {/* ── Left: Raw dictation ─────────────────────────────────────────── */}
        <div className="flex flex-col w-1/2 min-w-0 border-r overflow-hidden">
          {/* Dictation toolbar */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b bg-card/50 shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">Raw Dictation</span>
              {whisperDownloading && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {whisperDownloadPercent != null && whisperDownloadPercent > 0
                    ? `Downloading model… ${whisperDownloadPercent}%`
                    : "Setting up voice engine…"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {rawDictation && !isListening && (
                <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground"
                  onClick={() => { setRawDictation(""); autoSaveDictation(""); }}>
                  <RotateCcw className="h-3 w-3 mr-1" />Clear
                </Button>
              )}
              <Button
                variant={isListening ? "destructive" : "outline"} size="sm"
                onClick={toggleMic} disabled={whisperDownloading || isProcessingChunk}
                className={cn("h-8 gap-1.5 transition-all", isListening && "shadow-sm ring-1 ring-red-400/40")}>
                {isListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                <span className="text-xs">{micLabel}</span>
              </Button>
            </div>
          </div>

          <DictationBar isListening={isListening} isProcessingChunk={isProcessingChunk} interimText={interimText} isWhisper={isTauri()} />

          {/* Dictation text + Structure button — fixed layout, button always visible */}
          <div className="flex flex-col flex-1 overflow-hidden p-4 gap-3" style={{ minHeight: 0 }}>
            <Textarea
              value={rawDictation}
              onChange={(e) => { setRawDictation(e.target.value); autoSaveDictation(e.target.value); }}
              placeholder={isTauri()
                ? "Click 'Dictate' to start — near real-time streaming transcription."
                : "Start dictating or type your findings here…"}
              className="flex-1 resize-none text-sm leading-relaxed font-mono border-border/50 focus-visible:ring-primary/30 bg-background"
            />

            {/* Template selector */}
            {report.status !== "finalized" && (
              <div className="shrink-0 space-y-1">
                <div className="flex items-center gap-2">
                  <LayoutTemplate className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <Select
                    value={activeTemplateId != null ? String(activeTemplateId) : "none"}
                    onValueChange={handleTemplateChange}
                  >
                    <SelectTrigger className="h-8 text-xs flex-1">
                      <SelectValue placeholder="No template selected" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none" className="text-xs text-muted-foreground">
                        No template
                      </SelectItem>
                      {templates?.map(t => (
                        <SelectItem key={t.id} value={String(t.id)} className="text-xs">
                          {t.name}
                          <span className="ml-1.5 text-muted-foreground">({t.modality})</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {activeTemplate && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      title="Preview template sections"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setShowTemplatePreview((v) => !v);
                      }}
                    >
                      <Eye className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                  )}
                </div>
                {templateChanged && isStructured && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1 pl-5">
                    Template changed — re-structure to apply new sections.
                  </p>
                )}
                {/* Template preview panel */}
                {showTemplatePreview && activeTemplate && (
                  <TemplatePreviewPanel blocks={activeTemplate.blocks} />
                )}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Button
                type="button"
                size="default"
                onClick={retryCountdown !== null ? cancelRetry : handleStructure}
                disabled={isStructuring || (!rawDictation.trim() && retryCountdown === null)}
                className={cn(
                  "shrink-0 w-full font-medium shadow-sm active:scale-[0.99] transition-all",
                  retryCountdown !== null && "bg-amber-500 hover:bg-amber-600 text-white border-amber-500",
                )}
              >
                {isStructuring ? (
                  <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Structuring with AI…</>
                ) : retryCountdown !== null ? (
                  <><Clock className="h-4 w-4 mr-2 animate-pulse" />Rate limited — retrying in {retryCountdown}s</>
                ) : (
                  <><Sparkles className="h-4 w-4 mr-2" />Structure with AI</>
                )}
              </Button>
              {retryCountdown !== null && (
                <p className="text-[11px] text-center text-muted-foreground">
                  Free AI models have a cooldown. Auto-retrying shortly —{" "}
                  <button type="button" onClick={cancelRetry} className="underline hover:text-foreground">cancel</button>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* ── Right: Structured report (A4-style document view) ───────────── */}
        <div className="flex flex-col w-1/2 min-w-0 overflow-hidden bg-zinc-100 dark:bg-zinc-900">
          {/* Top bar */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b bg-card shrink-0">
            <span className="text-sm font-medium">Structured Report</span>
            {isStructured && (
              <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-500 font-medium">
                <CheckCircle className="h-3 w-3" />Structured
              </span>
            )}
          </div>

          {/* Formatting toolbar — visible when structured or template skeleton shown */}
          {(isStructured || (activeTemplate && !isStructuring && retryCountdown === null)) && (
            <div className="shrink-0 bg-card border-b">
              <Toolbar editor={editor} />
            </div>
          )}

          {/* A4-like scrollable document area */}
          <div className="flex-1 overflow-y-auto py-6 px-4">
            <AnimatePresence mode="wait">
              {isStructuring ? (
                <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center gap-4 py-20 text-muted-foreground">
                  <div className="relative">
                    <Loader2 className="h-10 w-10 animate-spin text-primary" />
                    <Sparkles className="h-4 w-4 text-primary absolute -top-1 -right-1" />
                  </div>
                  <div className="text-center">
                    <p className="text-sm font-medium text-foreground">AI is structuring your report…</p>
                    <p className="text-xs mt-1">This may take 5–15 seconds on free models.</p>
                  </div>
                </motion.div>
              ) : retryCountdown !== null ? (
                <motion.div key="ratelimit" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center gap-5 py-20 text-muted-foreground">
                  <div className="relative flex items-center justify-center w-20 h-20">
                    <svg className="absolute inset-0 -rotate-90" viewBox="0 0 80 80">
                      <circle cx="40" cy="40" r="34" fill="none" stroke="currentColor" strokeOpacity="0.1" strokeWidth="6" />
                      <circle cx="40" cy="40" r="34" fill="none" stroke="rgb(245,158,11)" strokeWidth="6"
                        strokeDasharray={`${2 * Math.PI * 34}`}
                        strokeDashoffset={`${2 * Math.PI * 34 * (retryCountdown / 15)}`}
                        strokeLinecap="round" style={{ transition: "stroke-dashoffset 1s linear" }} />
                    </svg>
                    <span className="text-xl font-bold text-amber-500">{retryCountdown}</span>
                  </div>
                  <div className="text-center space-y-1">
                    <p className="text-sm font-semibold text-foreground">Free AI rate limit reached</p>
                    <p className="text-xs max-w-[240px]">
                      All models are cooling down. Retrying automatically in {retryCountdown} second{retryCountdown !== 1 ? "s" : ""}…
                    </p>
                  </div>
                  <button type="button" onClick={cancelRetry}
                    className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors underline-offset-2 hover:underline">
                    <X className="h-3 w-3" />Cancel and retry manually
                  </button>
                </motion.div>
              ) : isStructured || (activeTemplate && editor?.getHTML().includes("<h2")) ? (
                <motion.div
                  key="editor"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25 }}
                  className="mx-auto max-w-[680px] bg-white dark:bg-zinc-950 shadow-md rounded-sm min-h-[860px]"
                >
                  {templateStyleCss && (
                    <style>{`
                      #rfw-ed-${reportId} .ProseMirror h2 { ${templateStyleCss.h2} }
                      #rfw-ed-${reportId} .ProseMirror h3 { ${templateStyleCss.h3} }
                      ${templateStyleCss.bodyFontFamily ? `#rfw-ed-${reportId} .ProseMirror p, #rfw-ed-${reportId} .ProseMirror li { font-family: ${templateStyleCss.bodyFontFamily} !important; ${templateStyleCss.bodyColor ? `color: ${templateStyleCss.bodyColor} !important;` : ""} }` : (templateStyleCss.bodyColor ? `#rfw-ed-${reportId} .ProseMirror p, #rfw-ed-${reportId} .ProseMirror li { color: ${templateStyleCss.bodyColor} !important; }` : "")}
                    `}</style>
                  )}
                  <div id={`rfw-ed-${reportId}`}>
                    <EditorContent
                      editor={editor}
                      className="[&_.ProseMirror]:outline-none [&_.ProseMirror]:min-h-[860px]"
                    />
                  </div>
                </motion.div>
              ) : (
                <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                  className="flex flex-col items-center justify-center gap-4 py-20 text-center text-muted-foreground">
                  <div className="w-14 h-14 rounded-full bg-primary/10 flex items-center justify-center">
                    <Sparkles className="h-7 w-7 text-primary" />
                  </div>
                  <div>
                    <p className="font-medium text-foreground">Ready to structure</p>
                    <p className="text-sm mt-1 max-w-[280px]">
                      Dictate your findings or type them, then click "Structure with AI".
                    </p>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Template preview panel ─────────────────────────────────────────────────────

function TemplatePreviewPanel({ blocks }: { blocks: string }) {
  const sections = parseTemplateSections(blocks).map((s) => ({
    label: s.label,
    subsections: s.subsections,
  }));

  if (sections.length === 0) return null;

  return (
    <div className="border rounded-md bg-muted/30 p-2.5 mt-1">
      <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium mb-1.5">Sections the AI will generate</p>
      <div className="space-y-1.5">
        {sections.map((s, i) => (
          <div key={i}>
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span className="w-4 h-4 rounded-full bg-primary/10 text-primary flex items-center justify-center text-[10px] font-bold shrink-0">{i + 1}</span>
              {s.label}
            </div>
            {s.subsections && s.subsections.length > 0 && (
              <div className="pl-5 mt-1 space-y-0.5">
                {s.subsections.map((sub, j) => (
                  <div key={j} className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <span className="w-1 h-1 rounded-full bg-muted-foreground/40" />
                    {sub}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
