import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useLocation, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getReport, updateReport, structureReport, finalizeReport, isTauri,
  checkWhisperModelReady, downloadWhisperModel,
} from "@/lib/backend";
import { WhisperRecorder, WebSpeechRecorder, canUseWhisper } from "@/lib/whisper";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import {
  Mic, MicOff, Sparkles, CheckCircle, ArrowLeft, Save, Loader2,
  RotateCcw, FileText, Bold, Italic, Underline as UnderlineIcon,
  List, ListOrdered, AlignLeft, AlignCenter, AlignRight, Type,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { useEditor, EditorContent, Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";

// ── Toolbar ───────────────────────────────────────────────────────────────────

function TB({
  onClick, active, title, children,
}: {
  onClick: () => void; active?: boolean; title: string; children: React.ReactNode;
}) {
  return (
    <button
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
  if (!editor) return null;
  const e = editor;
  return (
    <div className="flex items-center gap-0.5 px-3 py-1.5 border-b bg-muted/30 flex-wrap">
      <TB onClick={() => e.chain().focus().toggleHeading({ level: 1 }).run()} active={e.isActive("heading", { level: 1 })} title="Heading 1"><span className="font-bold">H1</span></TB>
      <TB onClick={() => e.chain().focus().toggleHeading({ level: 2 }).run()} active={e.isActive("heading", { level: 2 })} title="Heading 2"><span className="font-bold">H2</span></TB>
      <TB onClick={() => e.chain().focus().toggleHeading({ level: 3 }).run()} active={e.isActive("heading", { level: 3 })} title="Heading 3"><span className="font-bold">H3</span></TB>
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

function DictationBar({
  isListening,
  isProcessingChunk,
  interimText,
  isWhisper,
}: {
  isListening: boolean;
  isProcessingChunk: boolean;
  interimText: string;
  isWhisper: boolean;
}) {
  if (!isListening) return null;

  return (
    <div className="px-4 py-2 border-b bg-red-50/60 dark:bg-red-950/20 border-red-200/60 dark:border-red-900/40 flex items-start gap-2.5 min-h-[2.25rem]">
      {isProcessingChunk ? (
        <>
          <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin text-amber-500" />
          <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
            Transcribing chunk…
          </span>
        </>
      ) : interimText ? (
        <>
          <motion.span
            className="mt-1 shrink-0 w-2 h-2 rounded-full bg-red-500"
            animate={{ scale: [1, 1.5, 1], opacity: [1, 0.5, 1] }}
            transition={{ duration: 0.9, repeat: Infinity }}
          />
          <span className="text-xs text-muted-foreground italic leading-relaxed">
            {interimText}
            <span className="animate-pulse">▌</span>
          </span>
        </>
      ) : (
        <>
          <motion.span
            className="mt-1 shrink-0 w-2 h-2 rounded-full bg-red-500"
            animate={{ scale: [1, 1.5, 1], opacity: [1, 0.5, 1] }}
            transition={{ duration: 1.1, repeat: Infinity }}
          />
          <span className="text-xs text-red-500 dark:text-red-400 font-medium">
            {isWhisper ? "Listening — speak now (transcribes every ~4 s)" : "Listening…"}
          </span>
        </>
      )}
    </div>
  );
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
      toast.success("Report finalized");
      setLocation(`/reports/${reportId}`);
    },
    onError: () => toast.error("Failed to finalize"),
  });

  const [rawDictation, setRawDictation] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isStructured, setIsStructured] = useState(false);
  const [isStructuring, setIsStructuring] = useState(false);
  const [whisperReady, setWhisperReady] = useState(false);
  const [whisperDownloading, setWhisperDownloading] = useState(false);

  // Real-time feedback states
  const [isProcessingChunk, setIsProcessingChunk] = useState(false);
  const [interimText, setInterimText] = useState("");          // Web Speech interim OR whisper chunk preview

  const whisperRecRef = useRef<WhisperRecorder | null>(null);
  const webSpeechRef = useRef<WebSpeechRecorder | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Keep a ref to rawDictation so callbacks inside closures always see latest value
  const rawDictationRef = useRef(rawDictation);
  useEffect(() => { rawDictationRef.current = rawDictation; }, [rawDictation]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
    ],
    content: "",
    editorProps: {
      attributes: {
        class: [
          "focus:outline-none min-h-[400px] px-6 py-5 text-sm leading-relaxed",
          "[&_h1]:text-xl [&_h1]:font-bold [&_h1]:text-foreground [&_h1]:mt-6 [&_h1]:mb-2",
          "[&_h2]:text-xs [&_h2]:font-bold [&_h2]:uppercase [&_h2]:tracking-widest",
          "[&_h2]:text-primary [&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:pb-1 [&_h2]:border-b [&_h2]:border-primary/30",
          "[&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground [&_h3]:mt-4 [&_h3]:mb-1",
          "[&_p]:text-sm [&_p]:leading-relaxed [&_p]:text-foreground [&_p]:my-1.5",
          "[&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-2 [&_li]:my-0.5 [&_li]:text-sm",
          "[&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:my-2",
          "[&_strong]:font-semibold [&_em]:italic [&_u]:underline",
        ].join(" "),
      },
    },
    onUpdate: ({ editor }) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        if (editor.isDestroyed) return;
        const html = editor.getHTML();
        setIsSaving(true);
        updateMut.mutate({ structuredContent: html }, { onSettled: () => setIsSaving(false) });
      }, 2000);
    },
  });

  // Load from DB
  useEffect(() => {
    if (!report || !editor) return;
    setRawDictation(report.rawDictation ?? "");
    if (report.structuredContent) {
      editor.commands.setContent(report.structuredContent);
      setIsStructured(true);
    } else if (report.clinicalHistory || report.findings || report.impression) {
      const html = [
        report.clinicalHistory ? `<h2>Clinical History</h2><p>${report.clinicalHistory}</p>` : "",
        report.findings ? `<h2>Findings</h2><p>${report.findings}</p>` : "",
        report.impression ? `<h2>Impression</h2><p>${report.impression}</p>` : "",
      ].filter(Boolean).join("");
      editor.commands.setContent(html);
      setIsStructured(true);
    }
  }, [report?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (canUseWhisper()) checkWhisperModelReady().then(setWhisperReady);
  }, []);

  const autoSaveDictation = useCallback(
    (text: string) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        setIsSaving(true);
        updateMut.mutate({ rawDictation: text }, { onSettled: () => setIsSaving(false) });
      }, 1500);
    },
    [updateMut],
  );

  // Append a committed transcript chunk to the dictation box
  const appendTranscript = useCallback((text: string) => {
    setRawDictation(prev => {
      const next = prev ? `${prev} ${text}` : text;
      autoSaveDictation(next);
      return next;
    });
  }, [autoSaveDictation]);

  // ── Model download ──────────────────────────────────────────────────────────

  const handleDownloadModel = async () => {
    setWhisperDownloading(true);
    try {
      await downloadWhisperModel();
      setWhisperReady(true);
      toast.success("Whisper model ready — local transcription enabled");
    } catch {
      toast.error("Failed to download whisper model");
    } finally { setWhisperDownloading(false); }
  };

  // ── Mic toggle ──────────────────────────────────────────────────────────────

  const toggleMic = async () => {
    // ── Tauri / whisper.cpp path ──────────────────────────────────────────────
    if (canUseWhisper()) {
      if (!whisperReady) {
        toast.info("Downloading whisper small model (~466 MB) for local transcription…");
        handleDownloadModel();
        return;
      }

      if (isListening) {
        // Stop recording — flush the final chunk
        setIsListening(false);
        if (!whisperRecRef.current) return;
        try {
          setIsProcessingChunk(true);
          await whisperRecRef.current.stop();
          toast.success("Transcription complete");
        } catch (err) {
          toast.error(`Transcription failed: ${err}`);
        } finally {
          setIsProcessingChunk(false);
          setInterimText("");
        }
        whisperRecRef.current = null;
      } else {
        // Start recording with chunked real-time callbacks
        try {
          const rec = new WhisperRecorder();
          await rec.start({
            onChunk: (text) => {
              // Each chunk fires while recording is still active — text appears live
              appendTranscript(text);
              setInterimText(""); // clear any stale preview
            },
            onProcessing: (active) => {
              setIsProcessingChunk(active);
              if (active) setInterimText(""); // clear while whisper is working
            },
          });
          whisperRecRef.current = rec;
          setIsListening(true);
        } catch {
          toast.error("Could not access microphone.");
        }
      }
      return;
    }

    // ── Web Speech API path ───────────────────────────────────────────────────
    if (isListening) {
      webSpeechRef.current?.stop();
      setIsListening(false);
      setInterimText("");
      return;
    }
    webSpeechRef.current = new WebSpeechRecorder(
      (text, isFinal) => {
        if (isFinal) {
          appendTranscript(text);
          setInterimText("");
        } else {
          // Show interim (partial) result in the live bar while user speaks
          setInterimText(text);
        }
      },
      (msg) => { toast.error(msg); setIsListening(false); setInterimText(""); },
    );
    webSpeechRef.current.start();
    setIsListening(true);
  };

  // ── AI Structure ──────────────────────────────────────────────────────────

  const handleStructure = async () => {
    if (!rawDictation.trim()) return;
    setIsStructuring(true);
    try {
      const result = await structureReport(reportId, { rawDictation });

      const html = result.structuredContent ||
        [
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
      queryClient.invalidateQueries({ queryKey: ["report", reportId] });
      toast.success("Report structured");
    } catch { toast.error("Failed to structure report"); }
    finally { setIsStructuring(false); }
  };

  const handleFinalize = async () => {
    if (!isStructured) { toast.error("Please structure the report before finalizing."); return; }
    if (editor) {
      await updateMut.mutateAsync({ structuredContent: editor.getHTML() });
    }
    finalizeMut.mutate();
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
    ? whisperReady
      ? isListening ? "Stop" : "Dictate (local)"
      : "Download Model"
    : isListening ? "Stop" : "Dictate";

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-background">
      {/* Header */}
      <div className="no-print flex items-center justify-between px-6 py-3 border-b bg-card shrink-0">
        <div className="flex items-center gap-3">
          <Link href="/"><Button variant="ghost" size="icon" className="h-8 w-8 rounded-full"><ArrowLeft className="h-4 w-4" /></Button></Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-semibold text-sm leading-none">{report.patientName}</h1>
              <Badge variant="secondary" className="text-xs">{report.modality}</Badge>
              <Badge variant={report.status === "finalized" ? "default" : "outline"} className="text-xs capitalize">{report.status}</Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              ID: {report.patientId} &bull; {report.studyType} &bull; {report.studyDate}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isSaving && <span className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> Saving…</span>}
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
            {finalizeMut.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <CheckCircle className="h-3.5 w-3.5 mr-1.5" />}
            Finalize Report
          </Button>
        </div>
      </div>

      {/* Split */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left: Dictation */}
        <div className="flex flex-col w-1/2 border-r overflow-hidden">

          {/* Dictation toolbar */}
          <div className="flex items-center justify-between px-5 py-3 border-b bg-card/50 shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">Raw Dictation</span>
              {whisperDownloading && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" /> Downloading model…
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {rawDictation && !isListening && (
                <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground"
                  onClick={() => { setRawDictation(""); autoSaveDictation(""); }}>
                  <RotateCcw className="h-3 w-3 mr-1" /> Clear
                </Button>
              )}
              <Button
                variant={isListening ? "destructive" : "outline"}
                size="sm"
                onClick={toggleMic}
                disabled={whisperDownloading || isProcessingChunk}
                className={cn("h-8 gap-1.5 transition-all", isListening && "shadow-sm ring-1 ring-red-400/40")}
              >
                {isListening
                  ? <MicOff className="h-3.5 w-3.5" />
                  : <Mic className="h-3.5 w-3.5" />}
                <span className="text-xs">{micLabel}</span>
              </Button>
            </div>
          </div>

          {/* Live dictation status bar */}
          <DictationBar
            isListening={isListening}
            isProcessingChunk={isProcessingChunk}
            interimText={interimText}
            isWhisper={isTauri()}
          />

          {isTauri() && !isListening && (
            <div className="px-5 py-1.5 bg-green-50 dark:bg-green-950/30 border-b border-green-200 dark:border-green-900">
              <p className="text-xs text-green-700 dark:text-green-400">
                🔒 Local mode — speech never leaves your device
              </p>
            </div>
          )}

          <div className="flex-1 overflow-hidden p-4 flex flex-col gap-3">
            <Textarea
              value={rawDictation}
              onChange={(e) => { setRawDictation(e.target.value); autoSaveDictation(e.target.value); }}
              placeholder={
                isTauri()
                  ? "Click 'Dictate (local)' to start — whisper.cpp transcribes in ~4 s chunks."
                  : "Start dictating or type your findings here…"
              }
              className="flex-1 resize-none text-sm leading-relaxed font-mono border-border/50 focus-visible:ring-primary/30 bg-background"
              style={{ minHeight: "100%" }}
            />
            <Button size="default" onClick={handleStructure}
              disabled={isStructuring || !rawDictation.trim()}
              className="shrink-0 w-full font-medium shadow-sm active:scale-[0.99] transition-transform">
              {isStructuring
                ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Structuring with AI…</>
                : <><Sparkles className="h-4 w-4 mr-2" /> Structure with AI</>}
            </Button>
          </div>
        </div>

        {/* Right: Tiptap editor */}
        <div className="flex flex-col w-1/2 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b bg-card/50 shrink-0">
            <span className="text-sm font-medium">Structured Report</span>
            {isStructured && (
              <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-500 font-medium">
                <CheckCircle className="h-3 w-3" /> Structured
              </span>
            )}
          </div>

          {isStructured && <Toolbar editor={editor} />}

          <div className="flex-1 overflow-y-auto">
            <AnimatePresence mode="wait">
              {isStructuring ? (
                <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center h-64 gap-3 text-muted-foreground p-8">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <p className="text-sm">AI is structuring your dictation…</p>
                </motion.div>
              ) : isStructured ? (
                <motion.div key="editor" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.2 }} className="h-full">
                  <EditorContent editor={editor}
                    className="h-full [&_.ProseMirror]:min-h-[400px] [&_.ProseMirror]:outline-none" />
                </motion.div>
              ) : (
                <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                  className="flex flex-col items-center justify-center h-64 gap-3 text-center text-muted-foreground py-16">
                  <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                    <Sparkles className="h-6 w-6 text-primary" />
                  </div>
                  <div>
                    <p className="font-medium text-foreground">Ready to structure</p>
                    <p className="text-sm mt-1">Dictate your findings, then click<br />"Structure with AI" to generate the report.</p>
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
