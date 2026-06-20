import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useParams, useLocation, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getReport, updateReport, structureReport, finalizeReport, isTauri,
  checkMedasrModelReady, ensureMedasrModel, finalTranscribe, getTemplates, getSettings,
  updateSettings as updateSettingsApi,
} from "@/lib/backend";
import { WebSpeechRecorder, AudioCapture, audioBlobToPcmF32, listAudioDevices } from "@/lib/whisper";
import { buildTemplateSkeletonHtml } from "@/lib/template-utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import {
  Mic, MicOff, Sparkles, CheckCircle, ArrowLeft, Save, Loader2,
  RotateCcw, FileText, Bold, Italic, Underline as UnderlineIcon,
  List, ListOrdered, AlignLeft, AlignCenter, AlignRight, Clock, X,
  Wand2, ChevronDown,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";
import { useEditor, EditorContent, Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import Underline from "@tiptap/extension-underline";

// ── Skeleton detection ────────────────────────────────────────────────────────

function isSkeletonOnly(html: string | null | undefined): boolean {
  if (!html) return false;
  const stripped = html.replace(/<h[23][^>]*>.*?<\/h[23]>/gi, "")
    .replace(/<\/?p>/gi, "")
    .replace(/\s+/g, "")
    .trim();
  return stripped.length === 0;
}

// ── Toolbar ───────────────────────────────────────────────────────────────────

const TB = React.memo(function TB({ onClick, active, title, children }: {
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
});

function Toolbar({ editor }: { editor: Editor | null }) {
  const [, forceUpdate] = useState(0);
  const updateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!editor) return;
    const update = () => {
      if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
      updateTimerRef.current = setTimeout(() => forceUpdate(n => n + 1), 100);
    };
    editor.on("transaction", update);
    editor.on("selectionUpdate", update);
    return () => {
      if (updateTimerRef.current) clearTimeout(updateTimerRef.current);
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
    </div>
  );
}

// ── Live dictation status bar ─────────────────────────────────────────────────

const DictationBar = React.memo(function DictationBar({ isRecording, liveSpeechAvailable }: { isRecording: boolean; liveSpeechAvailable: boolean }) {
  if (!isRecording) return null;
  return (
    <div className={cn(
      "px-4 py-2 border-b flex items-center gap-2.5 min-h-[2.25rem] shrink-0",
      liveSpeechAvailable
        ? "bg-red-50/60 dark:bg-red-950/20 border-red-200/60 dark:border-red-900/40"
        : "bg-amber-50/60 dark:bg-amber-950/20 border-amber-200/60 dark:border-amber-900/40",
    )}>
      <motion.span className={cn("shrink-0 w-2 h-2 rounded-full", liveSpeechAvailable ? "bg-red-500" : "bg-amber-500")}
        animate={{ scale: [1, 1.5, 1], opacity: [1, 0.5, 1] }} transition={{ duration: 1.1, repeat: Infinity }} />
      <span className={cn("text-xs font-medium", liveSpeechAvailable ? "text-red-500 dark:text-red-400" : "text-amber-600 dark:text-amber-400")}>
        {liveSpeechAvailable ? "Listening" : "Recording (offline mode — MedASR will transcribe after stop)"}
      </span>
    </div>
  );
});

// ── Enhancement animation overlay ────────────────────────────────────────────

const EnhancementOverlay = React.memo(function EnhancementOverlay({
  state,
}: {
  state: 'idle' | 'highlighting' | 'enhancing' | 'done';
}) {
  if (state === 'idle') return null;

  return (
    <AnimatePresence>
      {state === 'highlighting' && (
        <motion.div
          key="highlight"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="absolute inset-0 rounded-md pointer-events-none"
          style={{
            boxShadow: 'inset 0 0 0 2px rgba(59, 130, 246, 0.5), 0 0 20px rgba(59, 130, 246, 0.15)',
            background: 'rgba(59, 130, 246, 0.03)',
          }}
        />
      )}
      {state === 'enhancing' && (
        <motion.div
          key="enhancing"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3 }}
          className="absolute inset-0 rounded-md pointer-events-none flex items-center justify-center"
          style={{
            boxShadow: 'inset 0 0 0 2px rgba(59, 130, 246, 0.6), 0 0 30px rgba(59, 130, 246, 0.2)',
            background: 'rgba(59, 130, 246, 0.04)',
          }}
        >
          <motion.div
            className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-primary/10 text-primary text-xs font-medium"
            animate={{ scale: [1, 1.05, 1] }}
            transition={{ duration: 1.5, repeat: Infinity }}
          >
            <Wand2 className="h-3.5 w-3.5" />
            <span>Enhancing&hellip;</span>
          </motion.div>
        </motion.div>
      )}
      {state === 'done' && (
        <motion.div
          key="done"
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          className="absolute inset-0 rounded-md pointer-events-none"
          style={{
            boxShadow: 'inset 0 0 0 2px rgba(34, 197, 94, 0.4)',
            background: 'rgba(34, 197, 94, 0.03)',
          }}
        />
      )}
    </AnimatePresence>
  );
});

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

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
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

  // ── Core dictation state ────────────────────────────────────────────────────

  const [transcript, setTranscript] = useState("");
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [enhancementState, setEnhancementState] = useState<'idle' | 'highlighting' | 'enhancing' | 'done'>('idle');
  const [medasrReady, setMedasrReady] = useState(false);
  const [medasrSettingUp, setMedasrSettingUp] = useState(false);

  const [liveSpeechAvailable, setLiveSpeechAvailable] = useState(true);

  const [isSaving, setIsSaving] = useState(false);
  const [isStructured, setIsStructured] = useState(false);
  const [isStructuring, setIsStructuring] = useState(false);
  const [retryCountdown, setRetryCountdown] = useState<number | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [activeTemplateId, setActiveTemplateId] = useState<number | null>(null);
  const [structuredTemplateId, setStructuredTemplateId] = useState<number | null>(null);

  const [inputDevices, setInputDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("");

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const webSpeechRef = useRef<WebSpeechRecorder | null>(null);
  const audioCaptureRef = useRef<AudioCapture | null>(null);
  const transcriptRef = useRef(transcript);
  useEffect(() => { transcriptRef.current = transcript; }, [transcript]);

  const dictationPrefixRef = useRef("");
  const dictationSuffixRef = useRef("");
  const sessionIdRef = useRef(0);

  // Load audio devices and current device setting
  useEffect(() => {
    if (settings?.preferredInputDevice) {
      setSelectedDevice(settings.preferredInputDevice);
    }
    listAudioDevices().then(devices => {
      setInputDevices(devices.map(d => ({ deviceId: d.deviceId, label: d.label || d.deviceId })));
    }).catch(() => {});
  }, [settings?.preferredInputDevice]);

  const { data: templates } = useQuery({ queryKey: ["templates"], queryFn: getTemplates });

  const activeTemplate = useMemo(
    () => templates?.find(t => t.id === activeTemplateId) ?? null,
    [templates, activeTemplateId],
  );
  const templateStyleCss = useMemo(
    () => (activeTemplate ? parseTemplateStyleCss(activeTemplate.blocks) : null),
    [activeTemplate],
  );

  const audioFlushRef = useRef<(() => void) | null>(null);

  const editor = useEditor({
    editable: false,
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
          "[&_h1]:text-2xl [&_h1]:font-bold [&_h1]:text-foreground [&_h1]:mt-8 [&_h1]:mb-4",
          "[&_h2]:text-sm [&_h2]:font-bold [&_h2]:uppercase [&_h2]:tracking-widest",
          "[&_h2]:text-primary [&_h2]:mt-7 [&_h2]:mb-3 [&_h2]:pb-1.5",
          "[&_h2]:border-b-2 [&_h2]:border-primary/50",
          "[&_h2:first-child]:mt-0",
          "[&_h3]:text-sm [&_h3]:font-semibold [&_h3]:text-foreground [&_h3]:mt-4 [&_h3]:mb-1.5",
          "[&_p]:text-sm [&_p]:leading-7 [&_p]:text-foreground [&_p]:my-2 [&_p:first-child]:mt-0",
          "[&_ul]:list-disc [&_ul]:pl-6 [&_ul]:my-2 [&_li]:my-1 [&_li]:text-sm [&_li]:leading-6",
          "[&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:my-2",
          "[&_strong]:font-semibold [&_em]:italic [&_u]:underline",
        ].join(" "),
      },
    },
    onUpdate: ({ editor }) => {
      if (saveEditorTimerRef.current) clearTimeout(saveEditorTimerRef.current);
      saveEditorTimerRef.current = setTimeout(() => {
        if (editor.isDestroyed) return;
        setIsSaving(true);
        updateMut.mutate({ structuredContent: editor.getHTML() }, { onSettled: () => setIsSaving(false) });
      }, 2000);
    },
  });

  const saveEditorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveDictationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (report?.templateId != null) {
      setActiveTemplateId(report.templateId);
    }
  }, [report?.id]);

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
    setTranscript(report.rawDictation ?? "");
    if (report.structuredContent && !isSkeletonOnly(report.structuredContent)) {
      const hasHtml = report.structuredContent.includes("<");
      if (hasHtml) {
        editor.commands.setContent(report.structuredContent);
      } else {
        const html = `<p>${report.structuredContent.replace(/\n\n/g, "</p><p>").replace(/\n/g, "<br>")}</p>`;
        editor.commands.setContent(html);
      }
      setIsStructured(true);
      setStructuredTemplateId(report.templateId ?? null);
    } else if (report.clinicalHistory || report.findings || report.impression) {
      const html = [
        report.clinicalHistory ? `<h2>Clinical History</h2><p>${report.clinicalHistory}</p>` : "",
        report.findings ? `<h2>Findings</h2><p>${report.findings}</p>` : "",
        report.impression ? `<h2>Impression</h2><p>${report.impression}</p>` : "",
      ].filter(Boolean).join("");
      editor.commands.setContent(html);
      setIsStructured(true);
      setStructuredTemplateId(report.templateId ?? null);
    } else if (report.templateId != null && templates?.length) {
      applyTemplateToEditor(report.templateId);
      setIsStructured(false);
      setStructuredTemplateId(null);
    }
  }, [report?.id, templates]);

  useEffect(() => {
    if (editor) editor.setEditable(isStructured);
  }, [isStructured, editor]);

  // Check MedASR model readiness on mount
  useEffect(() => {
    if (!isTauri()) return;
    checkMedasrModelReady().then((ready) => {
      if (ready) {
        setMedasrReady(true);
        return;
      }
      setMedasrSettingUp(true);
      ensureMedasrModel()
        .then(() => setMedasrReady(true))
        .catch(() => toast.error("Voice engine setup failed — restart the app"))
        .finally(() => setMedasrSettingUp(false));
    });
  }, []);

  const autoSaveDictation = useCallback((text: string) => {
    if (saveDictationTimerRef.current) clearTimeout(saveDictationTimerRef.current);
    saveDictationTimerRef.current = setTimeout(() => {
      setIsSaving(true);
      updateMut.mutate({ rawDictation: text }, { onSettled: () => setIsSaving(false) });
    }, 1500);
  }, [updateMut]);

  const handleDeviceSelect = useCallback(async (deviceId: string) => {
    setSelectedDevice(deviceId);
    const value = deviceId || null;
    if (isTauri()) {
      await updateSettingsApi({ preferredInputDevice: value }).catch(() => {});
    }
    queryClient.invalidateQueries({ queryKey: ["settings"] });
  }, [queryClient]);

  // ── Microphone toggle ───────────────────────────────────────────────────────

  const toggleMic = useCallback(async () => {
    if (isRecording) {
      // ── STOP ──────────────────────────────────────────────────────────────
      setIsRecording(false);

      // 1. Stop Web Speech API
      webSpeechRef.current?.stop();

      // 2. Stop AudioCapture and get audio blob
      let audioBlob: Blob | null = null;
      if (audioCaptureRef.current) {
        try {
          audioBlob = await audioCaptureRef.current.stop();
        } catch { /* no audio captured — proceed with just WebSpeech text */ }
      }

      // 3. Set final transcript from WebSpeech final results
      const finalTranscript = webSpeechRef.current?.finalText ?? transcriptRef.current;
      const pfx = dictationPrefixRef.current;
      const sfx = dictationSuffixRef.current;
      const sessionAtStop = sessionIdRef.current;
      const fullText = pfx + (pfx ? "\n\n" : "") + finalTranscript + (sfx ? "\n\n" : "") + sfx;
      setTranscript(fullText);
      autoSaveDictation(fullText);

      // 4. If we have audio and MedASR is ready, do the enhancement flow
      if (audioBlob && audioBlob.size > 1000 && isTauri() && medasrReady) {
        setIsProcessing(true);
        setEnhancementState('highlighting');

        // Brief highlight before enhancing
        await new Promise(r => setTimeout(r, 400));
        setEnhancementState('enhancing');

        // Decode audio blob to PCM and send to Rust
        try {
          const pcm = await audioBlobToPcmF32(audioBlob);
          const pcmArray = Array.from(pcm);
          const correctedText = await finalTranscribe(pcmArray);

          // Complete enhancement animation — text morph effect
          setEnhancementState('done');
          await new Promise(r => setTimeout(r, 500));

          // If a new session started while we were processing, discard this result
          if (sessionIdRef.current !== sessionAtStop) {
            setEnhancementState('idle');
            setIsProcessing(false);
            return;
          }

          // Replace transcript with corrected version (preserving prefix/suffix)
          const enhancedText = pfx + (pfx ? "\n\n" : "") + correctedText + (sfx ? "\n\n" : "") + sfx;
          setTranscript(enhancedText);
          autoSaveDictation(enhancedText);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          toast.error(`Transcription correction failed: ${errMsg}`);
        } finally {
          setEnhancementState('idle');
          setIsProcessing(false);
        }
      } else {
        // No MedASR — just stop
        setEnhancementState('idle');
      }

      // 5. Clean up
      webSpeechRef.current = null;
      audioCaptureRef.current = null;

    } else {
      // ── START ─────────────────────────────────────────────────────────────

      // 0. Pre-flight: request mic permission via native API (triggers TCC prompt on macOS)
      if (isTauri()) {
        try {
          const { requestMicrophonePermission } = await import("tauri-plugin-macos-permissions-api");
          const granted = await requestMicrophonePermission();
          if (!granted) {
            toast.warning('Microphone permission denied', {
              description: 'Grant microphone access in System Settings → Privacy & Security → Microphone, then try again.',
              duration: 10000,
              action: {
                label: 'Open Settings',
                onClick: () => {
                  try { (window as any).__TAURI__?.shell?.open?.('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'); } catch {}
                },
              },
            });
            return;
          }
        } catch { /* plugin not available on this platform */ }
      }

      // 0. Capture cursor position for insert-at-cursor dictation
      const currentText = transcriptRef.current;
      const cursorPos = textareaRef.current?.selectionStart ?? currentText.length;
      dictationPrefixRef.current = currentText.slice(0, cursorPos);
      dictationSuffixRef.current = currentText.slice(cursorPos);
      sessionIdRef.current += 1;

      // Reset enhancement state
      setEnhancementState('idle');
      setIsProcessing(false);

      const deviceId = selectedDevice || undefined;

      // 1. Start MediaRecorder for full session audio capture
      try {
        const ac = new AudioCapture();
        await ac.start(deviceId);
        audioCaptureRef.current = ac;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (err instanceof DOMException && err.name === 'NotFoundError') {
          toast.error('Microphone not found', {
            description: 'The selected device is no longer available. Try re-selecting a microphone from the dropdown.',
          });
          setSelectedDevice("");
        } else {
          toast.error(`Microphone access failed: ${errMsg}`);
        }
        return;
      }

      // 2. Start Web Speech API for live transcription (optional — offline-only mode falls back to MedASR)
      setLiveSpeechAvailable(true);
      try {
        const ws = new WebSpeechRecorder(
          (displayText) => {
            const pfx = dictationPrefixRef.current;
            const sfx = dictationSuffixRef.current;
            setTranscript(pfx + (pfx ? "\n\n" : "") + displayText + (sfx ? "\n\n" : "") + sfx);
          },
          (errMsg) => {
            if (errMsg === 'service-not-allowed') {
              setLiveSpeechAvailable(false);
              const isMac = navigator.userAgent.includes('Mac');
              if (isMac) {
                toast.warning('Live transcription unavailable', {
                  description: 'Turn on Dictation in System Settings → Keyboard for live preview. Recording continues — MedASR will transcribe after stop.',
                  duration: 8000,
                  action: {
                    label: 'Open Settings',
                    onClick: () => {
                      try { (window as any).__TAURI__?.shell?.open?.('x-apple.systempreferences:com.apple.preference.keyboard?Dictation'); } catch {}
                    },
                  },
                });
              } else {
                toast.warning('Live transcription unavailable — recording audio only');
              }
            } else {
              toast.error(errMsg);
            }
          },
        );
        ws.start();
        webSpeechRef.current = ws;
      } catch {
        setLiveSpeechAvailable(false);
        toast.warning('Live transcription unavailable — recording audio only');
      }

      setIsRecording(true);
    }
  }, [isRecording, selectedDevice, settings?.preferredInputDevice, medasrReady, autoSaveDictation]);

  // Cleanup on unmount — stop recorders, clear all timers
  useEffect(() => () => {
    if (retryTimerRef.current) clearInterval(retryTimerRef.current);
    if (saveEditorTimerRef.current) clearTimeout(saveEditorTimerRef.current);
    if (saveDictationTimerRef.current) clearTimeout(saveDictationTimerRef.current);
    webSpeechRef.current?.stop();
    audioCaptureRef.current?.cleanup();
    const lastTranscript = transcriptRef.current;
    if (lastTranscript && reportId) {
      updateMut.mutate({ rawDictation: lastTranscript });
    }
  }, []);

  // Navigation guard
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const current = transcriptRef.current;
      const saved = report?.rawDictation ?? "";
      if (current !== saved) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [report?.rawDictation]);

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

  const handleStructure = useCallback(async () => {
    if (!transcript.trim()) { toast.error("Please add some dictation first."); return; }
    if (retryTimerRef.current) { clearInterval(retryTimerRef.current); retryTimerRef.current = null; }
    setRetryCountdown(null);
    setIsStructuring(true);
    try {
      const result = await structureReport(reportId, {
        rawDictation: transcript,
        templateId: activeTemplateId ?? undefined,
      });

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
      queryClient.invalidateQueries({ queryKey: ["report", reportId] });
      toast.success("Report structured — review and edit as needed.");
    } catch (err) {
      const rawMsg =
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : "";

      const m = rawMsg.match(/^RATE_LIMITED:(\d+)/);
      if (m) {
        const secs = parseInt(m[1], 10);
        setIsStructuring(false);
        startRetryCountdown(secs);
        return;
      }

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
  }, [transcript, reportId, activeTemplateId, editor, updateMut, queryClient, startRetryCountdown]);

  useEffect(() => { handleStructureRef.current = handleStructure; }, [handleStructure]);

  const handleFinalize = async () => {
    if (!isStructured) { toast.error("Please structure the report before finalizing."); return; }
    try {
      if (editor) {
        await updateMut.mutateAsync({
          structuredContent: editor.getHTML(),
          rawDictation: transcriptRef.current,
        });
      }
      await finalizeMut.mutateAsync();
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

  const showEnhancement = enhancementState !== 'idle';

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
          {isSaving && <span className="text-xs text-muted-foreground flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" />Saving&hellip;</span>}
          <Button variant="outline" size="sm" onClick={() => {
            if (editor) updateMut.mutate(
              { structuredContent: editor.getHTML(), rawDictation: transcriptRef.current },
              { onSuccess: () => toast.success("Saved") },
            );
          }} disabled={updateMut.isPending || !transcript.trim()}>
            <Save className="h-3.5 w-3.5 mr-1.5" /> Save
          </Button>
          <Button size="sm" onClick={handleFinalize}
            disabled={finalizeMut.isPending || !isStructured || report.status === "finalized"}
            className="font-medium">
            {finalizeMut.isPending
              ? <><Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />Finalizing&hellip;</>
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
              {medasrSettingUp && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Setting up voice engine&hellip;
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {transcript && !isRecording && !showEnhancement && (
                <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground"
                  onClick={() => { setTranscript(""); autoSaveDictation(""); }}>
                  <RotateCcw className="h-3 w-3 mr-1" />Clear
                </Button>
              )}
              {isRecording || isProcessing ? (
                <Button
                  variant={isProcessing ? "outline" : "destructive"} size="sm"
                  onClick={toggleMic} disabled={medasrSettingUp}
                  className={cn("h-8 gap-1.5 transition-all", isRecording && "shadow-sm ring-1 ring-red-400/40")}>
                  {isProcessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MicOff className="h-3.5 w-3.5" />}
                  <span className="text-xs">{isProcessing ? "Processing" : "Stop"}</span>
                </Button>
              ) : (
                <div className="flex items-center">
                  <Button
                    variant="outline" size="sm"
                    onClick={toggleMic} disabled={medasrSettingUp}
                    className="h-8 gap-1.5 rounded-r-none border-r-0 transition-all">
                    <Mic className="h-3.5 w-3.5" />
                    <span className="text-xs">Dictate</span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline" size="sm"
                        disabled={medasrSettingUp}
                        className="h-8 px-1.5 rounded-l-none border-l-0 transition-all">
                        <ChevronDown className="h-3 w-3" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-64">
                      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Microphone</div>
                      <DropdownMenuItem
                        className={cn("text-sm", !selectedDevice && "bg-accent")}
                        onClick={() => handleDeviceSelect("")}
                      >
                        <span className="flex-1">System Default</span>
                        {!selectedDevice && <CheckCircle className="h-3.5 w-3.5 text-primary" />}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {inputDevices.length === 0 ? (
                        <div className="px-2 py-3 text-xs text-muted-foreground text-center">
                          No microphones found
                        </div>
                      ) : (
                        inputDevices.map((device) => (
                          <DropdownMenuItem
                            key={device.deviceId}
                            className={cn("text-sm", selectedDevice === device.deviceId && "bg-accent")}
                            onClick={() => handleDeviceSelect(device.deviceId)}
                          >
                            <span className="flex-1 truncate">{device.label}</span>
                            {selectedDevice === device.deviceId && (
                              <CheckCircle className="h-3.5 w-3.5 text-primary shrink-0 ml-2" />
                            )}
                          </DropdownMenuItem>
                        ))
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )}
            </div>
          </div>

          <DictationBar isRecording={isRecording} liveSpeechAvailable={liveSpeechAvailable} />

          {/* Dictation text + Structure button */}
          <div className="flex flex-col flex-1 overflow-hidden p-4 gap-3" style={{ minHeight: 0 }}>
            <div className="relative flex-1">
              <Textarea
                ref={textareaRef}value={transcript}
                onChange={(e) => { setTranscript(e.target.value); autoSaveDictation(e.target.value); }}
                placeholder={isRecording
                  ? liveSpeechAvailable ? "Listening..." : "Recording audio..."
                  : "Dictate or type your findings here\u2026"}
                className={cn(
                  "flex-1 resize-none text-sm leading-relaxed font-mono border-border/50 focus-visible:ring-primary/30 bg-background w-full h-full",
                  showEnhancement && "select-none",
                )}
                readOnly={isRecording || isProcessing}
                disabled={isProcessing}
              />
              <EnhancementOverlay state={enhancementState} />
            </div>

            <div className="flex flex-col gap-1.5">
              <Button
                type="button"
                size="default"
                onClick={retryCountdown !== null ? cancelRetry : handleStructure}
                disabled={isStructuring || (!transcript.trim() && retryCountdown === null) || showEnhancement}
                className={cn(
                  "shrink-0 w-full font-medium shadow-sm active:scale-[0.99] transition-all",
                  retryCountdown !== null && "bg-amber-500 hover:bg-amber-600 text-white border-amber-500",
                )}
              >
                {isStructuring ? (
                  <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Structuring with AI&hellip;</>
                ) : retryCountdown !== null ? (
                  <><Clock className="h-4 w-4 mr-2 animate-pulse" />Rate limited &mdash; retrying in {retryCountdown}s</>
                ) : (
                  <><Sparkles className="h-4 w-4 mr-2" />Structure with AI</>
                )}
              </Button>
              {retryCountdown !== null && (
                <p className="text-[11px] text-center text-muted-foreground">
                  Free AI models have a cooldown. Auto-retrying shortly &mdash;{" "}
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

          {/* Formatting toolbar — visible only after AI structuring */}
          {isStructured && (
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
                    <p className="text-sm font-medium text-foreground">AI is structuring your report&hellip;</p>
                    <p className="text-xs mt-1">This may take 5&ndash;15 seconds on free models.</p>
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
                      All models are cooling down. Retrying automatically in {retryCountdown} second{retryCountdown !== 1 ? "s" : ""}&hellip;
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
                  {!isStructured && (
                    <div className="flex items-center gap-2 px-10 py-2.5 bg-primary/5 border-b border-primary/10 text-xs text-muted-foreground">
                      <FileText className="h-3.5 w-3.5 text-primary/60" />
                      <span>Template preview &mdash; structure with AI to fill in and enable editing</span>
                    </div>
                  )}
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
                      Dictate your findings or type them, then click &ldquo;Structure with AI&rdquo;.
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
