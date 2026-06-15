import { useState, useEffect, useRef } from "react";
import { isTauri, checkWhisperModelReady, downloadWhisperModel } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Mic, Download, CheckCircle2, Loader2, Wifi, HardDrive, Zap, AlertTriangle } from "lucide-react";

/**
 * Persistent flags (localStorage):
 *   whisper-onboarding-complete  — set after a successful download
 *   whisper-onboarding-skipped   — set when the user explicitly clicks "Skip for now"
 *
 * Dialog logic on every Tauri launch:
 *   - Model present → no dialog (clear stale flags)
 *   - Model missing + COMPLETE flag → model was deleted → re-show dialog (clear flags)
 *   - Model missing + SKIP flag → user skipped before and never completed → stay silent
 *   - Model missing + no flags → first launch → show dialog
 */

const SKIP_KEY = "whisper-onboarding-skipped";
const COMPLETE_KEY = "whisper-onboarding-complete";

type Stage = "intro" | "downloading" | "done";

interface Progress { downloaded: number; total: number; percent: number }

function fmt(bytes: number) {
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

export function WhisperOnboardingDialog() {
  const [open, setOpen] = useState(false);
  const [modelWasDeleted, setModelWasDeleted] = useState(false);
  const [stage, setStage] = useState<Stage>("intro");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unlistenRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isTauri()) return;

    checkWhisperModelReady()
      .then((ready) => {
        if (ready) {
          // Model present — ensure flags are clean, never show dialog
          localStorage.removeItem(SKIP_KEY);
          return;
        }

        const wasComplete = localStorage.getItem(COMPLETE_KEY);
        const wasSkipped = localStorage.getItem(SKIP_KEY);

        if (wasComplete) {
          // Model was previously set up but is now missing (deleted/moved)
          localStorage.removeItem(COMPLETE_KEY);
          localStorage.removeItem(SKIP_KEY);
          setModelWasDeleted(true);
          setOpen(true);
        } else if (!wasSkipped) {
          // First launch — model never downloaded
          setOpen(true);
        }
        // wasSkipped && !wasComplete → user chose to skip and never downloaded → stay silent
      })
      .catch(() => {
        setOpen(true);
      });

    return () => { unlistenRef.current?.(); };
  }, []);

  const handleSkip = () => {
    localStorage.setItem(SKIP_KEY, "1");
    setOpen(false);
  };

  const handleDownload = async () => {
    setStage("downloading");
    setError(null);
    setProgress({ downloaded: 0, total: 0, percent: 0 });

    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlistenRef.current?.();
      unlistenRef.current = await listen<Progress>("whisper-download-progress", (ev) => {
        setProgress(ev.payload);
      });
    } catch { /* event API unavailable */ }

    try {
      await downloadWhisperModel();
      unlistenRef.current?.();
      unlistenRef.current = null;
      localStorage.setItem(COMPLETE_KEY, "1");
      localStorage.removeItem(SKIP_KEY);
      setStage("done");
    } catch (e) {
      unlistenRef.current?.();
      unlistenRef.current = null;
      setStage("intro");
      setProgress(null);
      setError(e instanceof Error ? e.message : "Download failed. Check your connection and try again.");
    }
  };

  if (!open) return null;

  const pct = progress?.percent ?? 0;
  const hasTotal = (progress?.total ?? 0) > 0;

  return (
    <Dialog open={open} onOpenChange={() => { /* prevent close on outside click */ }}>
      <DialogContent
        className="sm:max-w-md"
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        {stage === "intro" && (
          <>
            <DialogHeader className="text-center items-center pb-2">
              <div className={`w-16 h-16 rounded-2xl flex items-center justify-center mb-4 ${modelWasDeleted ? "bg-amber-100 dark:bg-amber-950/50" : "bg-primary/10"}`}>
                {modelWasDeleted
                  ? <AlertTriangle className="h-8 w-8 text-amber-600 dark:text-amber-400" />
                  : <Mic className="h-8 w-8 text-primary" />
                }
              </div>
              <DialogTitle className="text-xl">
                {modelWasDeleted ? "Voice engine model missing" : "Set up voice dictation"}
              </DialogTitle>
              <DialogDescription className="text-center text-sm leading-relaxed mt-1">
                {modelWasDeleted
                  ? "The Whisper model file was removed from your system. Re-download it to restore offline voice dictation."
                  : "ReportFlow uses a local AI voice engine (Whisper) to transcribe your dictation entirely on-device — no audio ever leaves your machine."
                }
              </DialogDescription>
            </DialogHeader>

            {!modelWasDeleted && (
              <div className="space-y-3 py-2">
                <div className="flex items-start gap-3 p-3 rounded-lg bg-muted/50">
                  <HardDrive className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-sm font-medium">One-time download (~244 MB)</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Stored locally and never re-downloaded.</p>
                  </div>
                </div>
                <div className="flex items-start gap-3 p-3 rounded-lg bg-muted/50">
                  <Zap className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-sm font-medium">Works fully offline after setup</p>
                    <p className="text-xs text-muted-foreground mt-0.5">No internet required during dictation.</p>
                  </div>
                </div>
                <div className="flex items-start gap-3 p-3 rounded-lg bg-muted/50">
                  <Wifi className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div>
                    <p className="text-sm font-medium">Requires internet now</p>
                    <p className="text-xs text-muted-foreground mt-0.5">A connection is needed for this one-time download only.</p>
                  </div>
                </div>
              </div>
            )}

            {error && (
              <p className="text-sm text-destructive bg-destructive/10 px-3 py-2 rounded-md">{error}</p>
            )}

            <div className="flex flex-col gap-2 pt-2">
              <Button className="w-full" onClick={handleDownload}>
                <Download className="h-4 w-4 mr-2" />
                {modelWasDeleted ? "Re-download Voice Engine" : "Download Voice Engine"}
              </Button>
              <Button variant="ghost" className="w-full text-muted-foreground" onClick={handleSkip}>
                Skip for now
              </Button>
            </div>
          </>
        )}

        {stage === "downloading" && (
          <>
            <DialogHeader className="text-center items-center pb-2">
              <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
                <Loader2 className="h-8 w-8 text-primary animate-spin" />
              </div>
              <DialogTitle className="text-xl">Downloading voice engine…</DialogTitle>
              <DialogDescription className="text-center text-sm mt-1">
                Please keep the app open. This only happens once.
              </DialogDescription>
            </DialogHeader>

            <div className="py-4 space-y-3">
              <div className="w-full bg-muted rounded-full h-2.5 overflow-hidden">
                <div
                  className="bg-primary h-2.5 rounded-full transition-all duration-300 ease-out"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-muted-foreground font-mono tabular-nums">
                <span>{pct > 0 ? `${pct.toFixed(1)}%` : "Starting…"}</span>
                {hasTotal && progress && (
                  <span>{fmt(progress.downloaded)} / {fmt(progress.total)}</span>
                )}
              </div>
            </div>

            <Button disabled className="w-full">
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Downloading…
            </Button>
          </>
        )}

        {stage === "done" && (
          <>
            <DialogHeader className="text-center items-center pb-2">
              <div className="w-16 h-16 rounded-2xl bg-green-100 dark:bg-green-950/50 flex items-center justify-center mb-4">
                <CheckCircle2 className="h-8 w-8 text-green-600 dark:text-green-400" />
              </div>
              <DialogTitle className="text-xl">Voice engine ready!</DialogTitle>
              <DialogDescription className="text-center text-sm mt-1">
                Whisper is installed and ready. Use the microphone button in the workspace to start dictating — transcription runs fully on-device.
              </DialogDescription>
            </DialogHeader>

            <div className="pt-4">
              <Button className="w-full" onClick={() => setOpen(false)}>
                Get started
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
