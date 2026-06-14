import { useState, useEffect, useRef } from "react";
import { isTauri, checkWhisperModelReady, downloadWhisperModel } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Download, Mic, Loader2, X, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

type BannerState = "checking" | "ready" | "not-ready" | "downloading" | "done";

interface Progress {
  downloaded: number;
  total: number;
  percent: number;
}

function fmt(bytes: number) {
  if (bytes === 0) return "0 MB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

export function WhisperBanner() {
  const [state, setState] = useState<BannerState>("checking");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const unlistenRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isTauri()) { setState("ready"); return; }
    checkWhisperModelReady()
      .then((ready) => setState(ready ? "ready" : "not-ready"))
      .catch(() => setState("not-ready"));

    return () => {
      unlistenRef.current?.();
    };
  }, []);

  if (!isTauri() || state === "ready" || state === "checking" || dismissed) return null;

  if (state === "done") {
    return (
      <div className="mx-4 mt-3 p-3 rounded-lg border border-green-200 bg-green-50 dark:bg-green-950/30 dark:border-green-800 flex items-center gap-3 text-sm">
        <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
        <span className="flex-1 text-green-800 dark:text-green-200">
          Whisper model ready — voice dictation is enabled.
        </span>
        <button onClick={() => setState("ready")} className="text-green-500 hover:text-green-700">
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  const handleDownload = async () => {
    setState("downloading");
    setProgress({ downloaded: 0, total: 0, percent: 0 });

    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlistenRef.current?.();
      unlistenRef.current = await listen<Progress>("whisper-download-progress", (ev) => {
        setProgress(ev.payload);
      });
    } catch {
      // event API unavailable — proceed without progress
    }

    try {
      await downloadWhisperModel();
      unlistenRef.current?.();
      unlistenRef.current = null;
      setState("done");
      toast.success("Whisper model downloaded — voice dictation is ready.");
    } catch {
      unlistenRef.current?.();
      unlistenRef.current = null;
      setState("not-ready");
      setProgress(null);
      toast.error("Download failed. Check your internet connection and try again.");
    }
  };

  const pct = progress?.percent ?? 0;
  const hasTotal = (progress?.total ?? 0) > 0;

  return (
    <div className="mx-4 mt-3 p-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 text-sm">
      <div className="flex items-center gap-3">
        <Mic className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
        <div className="flex-1 min-w-0">
          {state === "downloading" ? (
            <span className="text-amber-800 dark:text-amber-200 font-medium">
              Downloading Whisper model…
            </span>
          ) : (
            <span className="text-amber-800 dark:text-amber-200">
              Voice dictation needs a one-time model download (~244 MB)
            </span>
          )}
        </div>

        {state === "downloading" ? (
          <div className="flex items-center gap-2 shrink-0 text-xs text-amber-700 dark:text-amber-300 font-mono tabular-nums">
            {hasTotal ? (
              <span>{fmt(progress!.downloaded)} / {fmt(progress!.total)}</span>
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" />
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs border-amber-300 hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
              onClick={handleDownload}
            >
              <Download className="h-3 w-3 mr-1" />
              Download
            </Button>
            <button
              onClick={() => setDismissed(true)}
              className="text-amber-400 hover:text-amber-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {state === "downloading" && (
        <div className="mt-2.5 space-y-1">
          <div className="w-full bg-amber-200 dark:bg-amber-900 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-amber-500 h-1.5 rounded-full transition-all duration-300 ease-out"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex justify-between text-[10px] text-amber-600 dark:text-amber-400 font-mono tabular-nums">
            <span>{pct > 0 ? `${pct.toFixed(1)}%` : "Starting…"}</span>
            {hasTotal && <span>{fmt(progress!.total)} total</span>}
          </div>
        </div>
      )}
    </div>
  );
}
