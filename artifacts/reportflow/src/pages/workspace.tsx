import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useLocation, Link } from "wouter";
import { useGetReport, useUpdateReport, useStructureReport, useFinalizeReport, getGetReportQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import {
  Mic,
  MicOff,
  Sparkles,
  CheckCircle,
  ArrowLeft,
  Save,
  Loader2,
  RotateCcw,
  FileText,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { motion, AnimatePresence } from "framer-motion";

interface SpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultList;
}

interface SpeechRecognitionInstance extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onstart: ((this: SpeechRecognitionInstance, ev: Event) => void) | null;
  onend: ((this: SpeechRecognitionInstance, ev: Event) => void) | null;
  onresult: ((this: SpeechRecognitionInstance, ev: SpeechRecognitionEvent) => void) | null;
  onerror: ((this: SpeechRecognitionInstance, ev: SpeechRecognitionErrorEvent) => void) | null;
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionInstance;
}

declare global {
  interface Window {
    SpeechRecognition: SpeechRecognitionConstructor;
    webkitSpeechRecognition: SpeechRecognitionConstructor;
  }
}

export default function Workspace() {
  const { id } = useParams<{ id: string }>();
  const reportId = parseInt(id!, 10);
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const { data: report, isLoading } = useGetReport(reportId, {
    query: { enabled: !!reportId, queryKey: getGetReportQueryKey(reportId) },
  });

  const updateReport = useUpdateReport();
  const structureReport = useStructureReport();
  const finalizeReport = useFinalizeReport();

  const [rawDictation, setRawDictation] = useState("");
  const [clinicalHistory, setClinicalHistory] = useState("");
  const [findings, setFindings] = useState("");
  const [impression, setImpression] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isStructured, setIsStructured] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dictationRef = useRef<HTMLTextAreaElement>(null);

  // Sync from DB on load
  useEffect(() => {
    if (report) {
      setRawDictation(report.rawDictation ?? "");
      setClinicalHistory(report.clinicalHistory ?? "");
      setFindings(report.findings ?? "");
      setImpression(report.impression ?? "");
      if (report.clinicalHistory || report.findings || report.impression) {
        setIsStructured(true);
      }
    }
  }, [report]);

  const autoSave = useCallback(
    (dictation: string) => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        setIsSaving(true);
        updateReport.mutate(
          { id: reportId, data: { rawDictation: dictation } },
          {
            onSuccess: () => {
              setIsSaving(false);
              queryClient.invalidateQueries({ queryKey: getGetReportQueryKey(reportId) });
            },
            onError: () => setIsSaving(false),
          }
        );
      }, 1500);
    },
    [reportId, updateReport, queryClient]
  );

  const handleDictationChange = (value: string) => {
    setRawDictation(value);
    autoSave(value);
  };

  const toggleMic = () => {
    const SpeechRecognitionAPI =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognitionAPI) {
      toast.error("Speech recognition is not supported in this browser. Try Chrome.");
      return;
    }

    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRecognitionAPI();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";

    let lastFinalLength = rawDictation.length;

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => setIsListening(false);

    recognition.onresult = (event) => {
      let interimTranscript = "";
      let finalTranscript = "";

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) {
          finalTranscript += transcript + " ";
        } else {
          interimTranscript = transcript;
        }
      }

      setRawDictation((prev) => {
        const base = prev.slice(0, lastFinalLength);
        if (finalTranscript) {
          const updated = base + finalTranscript;
          lastFinalLength = updated.length;
          autoSave(updated);
          return updated + interimTranscript;
        }
        return base + interimTranscript;
      });
    };

    recognition.onerror = (event) => {
      if (event.error !== "aborted") {
        toast.error(`Microphone error: ${event.error}`);
      }
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const handleStructure = () => {
    if (!rawDictation.trim()) {
      toast.error("Please add some dictation before structuring.");
      return;
    }
    structureReport.mutate(
      { id: reportId, data: { rawDictation, templateId: report?.templateId ?? null } },
      {
        onSuccess: (result) => {
          setClinicalHistory(result.clinicalHistory);
          setFindings(result.findings);
          setImpression(result.impression);
          setIsStructured(true);
          queryClient.invalidateQueries({ queryKey: getGetReportQueryKey(reportId) });
          toast.success("Report structured successfully");
        },
        onError: () => toast.error("Failed to structure report"),
      }
    );
  };

  const handleSaveStructured = () => {
    updateReport.mutate(
      {
        id: reportId,
        data: { clinicalHistory, findings, impression },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetReportQueryKey(reportId) });
          toast.success("Report saved");
        },
        onError: () => toast.error("Failed to save"),
      }
    );
  };

  const handleFinalize = () => {
    if (!isStructured) {
      toast.error("Please structure the report before finalizing.");
      return;
    }
    updateReport.mutate(
      { id: reportId, data: { clinicalHistory, findings, impression } },
      {
        onSuccess: () => {
          finalizeReport.mutate(
            { id: reportId },
            {
              onSuccess: () => {
                queryClient.invalidateQueries({ queryKey: getGetReportQueryKey(reportId) });
                toast.success("Report finalized");
                setLocation(`/reports/${reportId}`);
              },
              onError: () => toast.error("Failed to finalize"),
            }
          );
        },
      }
    );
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
        <Link href="/"><Button variant="outline">Back to Dashboard</Button></Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-background">
      {/* Header */}
      <div className="no-print flex items-center justify-between px-6 py-3 border-b bg-card shrink-0">
        <div className="flex items-center gap-3">
          <Link href="/">
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-semibold text-sm leading-none">{report.patientName}</h1>
              <Badge variant="secondary" className="text-xs">{report.modality}</Badge>
              <Badge
                variant={report.status === "finalized" ? "default" : "outline"}
                className="text-xs capitalize"
              >
                {report.status}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              ID: {report.patientId} &bull; {report.studyType} &bull; {report.studyDate}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isSaving && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Loader2 className="h-3 w-3 animate-spin" /> Saving...
            </span>
          )}
          {isStructured && (
            <Button variant="outline" size="sm" onClick={handleSaveStructured} disabled={updateReport.isPending}>
              <Save className="h-3.5 w-3.5 mr-1.5" /> Save
            </Button>
          )}
          <Button
            size="sm"
            onClick={handleFinalize}
            disabled={finalizeReport.isPending || !isStructured || report.status === "finalized"}
            className="font-medium"
          >
            {finalizeReport.isPending ? (
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
            ) : (
              <CheckCircle className="h-3.5 w-3.5 mr-1.5" />
            )}
            Finalize Report
          </Button>
        </div>
      </div>

      {/* Split layout */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left: Dictation */}
        <div className="flex flex-col w-1/2 border-r overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b bg-card/50 shrink-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium">Raw Dictation</span>
              {isListening && (
                <motion.span
                  animate={{ opacity: [1, 0.3, 1] }}
                  transition={{ duration: 1.2, repeat: Infinity }}
                  className="flex items-center gap-1.5 text-xs text-red-500 font-medium"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block" />
                  Listening
                </motion.span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {rawDictation && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground"
                  onClick={() => { setRawDictation(""); autoSave(""); }}
                >
                  <RotateCcw className="h-3 w-3 mr-1" /> Clear
                </Button>
              )}
              <Button
                variant={isListening ? "destructive" : "outline"}
                size="sm"
                onClick={toggleMic}
                className={cn("h-8 gap-1.5", isListening && "shadow-sm")}
              >
                {isListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                <span className="text-xs">{isListening ? "Stop" : "Dictate"}</span>
              </Button>
            </div>
          </div>
          <div className="flex-1 overflow-hidden p-4 flex flex-col gap-3">
            <Textarea
              ref={dictationRef}
              value={rawDictation}
              onChange={(e) => handleDictationChange(e.target.value)}
              placeholder="Start dictating or type your findings here. The microphone button above activates voice transcription via the Web Speech API..."
              className="flex-1 resize-none text-sm leading-relaxed font-mono border-border/50 focus-visible:ring-primary/30 bg-background"
              style={{ minHeight: "100%" }}
            />
            <Button
              size="default"
              onClick={handleStructure}
              disabled={structureReport.isPending || !rawDictation.trim()}
              className="shrink-0 w-full font-medium shadow-sm active:scale-[0.99] transition-transform"
            >
              {structureReport.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Structuring with AI...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4 mr-2" /> Structure with AI
                </>
              )}
            </Button>
          </div>
        </div>

        {/* Right: Structured Report */}
        <div className="flex flex-col w-1/2 overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b bg-card/50 shrink-0">
            <span className="text-sm font-medium">Structured Report</span>
            {isStructured && (
              <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-500 font-medium">
                <CheckCircle className="h-3 w-3" /> Structured
              </span>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <AnimatePresence mode="wait">
              {structureReport.isPending ? (
                <motion.div
                  key="loading"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground"
                >
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <p className="text-sm">AI is structuring your dictation...</p>
                </motion.div>
              ) : isStructured ? (
                <motion.div
                  key="structured"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3 }}
                  className="space-y-4"
                >
                  <ReportSection
                    title="Clinical History"
                    value={clinicalHistory}
                    onChange={setClinicalHistory}
                    placeholder="Clinical history and indication..."
                  />
                  <ReportSection
                    title="Findings"
                    value={findings}
                    onChange={setFindings}
                    placeholder="Detailed imaging findings..."
                    tall
                  />
                  <ReportSection
                    title="Impression"
                    value={impression}
                    onChange={setImpression}
                    placeholder="Clinical impression..."
                  />
                </motion.div>
              ) : (
                <motion.div
                  key="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="flex flex-col items-center justify-center h-full gap-3 text-center text-muted-foreground py-16"
                >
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

function ReportSection({
  title,
  value,
  onChange,
  placeholder,
  tall,
}: {
  title: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  tall?: boolean;
}) {
  return (
    <Card className="border-border/60">
      <CardHeader className="pb-2 pt-3 px-4">
        <CardTitle className="text-xs font-semibold uppercase tracking-widest text-primary">
          {title}
        </CardTitle>
      </CardHeader>
      <Separator />
      <CardContent className="p-0">
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={cn(
            "border-0 rounded-none resize-none focus-visible:ring-0 focus-visible:ring-offset-0 text-sm leading-relaxed bg-transparent px-4 py-3",
            tall ? "min-h-[160px]" : "min-h-[80px]"
          )}
        />
      </CardContent>
    </Card>
  );
}
