import { useState, useEffect } from "react";
import { isTauri, checkWhisperModelReady, downloadWhisperModel } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Download, Mic, Loader2, X, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";

type BannerState = "checking" | "ready" | "not-ready" | "downloading" | "done";

export function WhisperBanner() {
  const [state, setState] = useState<BannerState>("checking");
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isTauri()) { setState("ready"); return; }
    checkWhisperModelReady()
      .then((ready) => setState(ready ? "ready" : "not-ready"))
      .catch(() => setState("not-ready"));
  }, []);

  if (!isTauri() || state === "ready" || state === "checking" || dismissed) return null;

  if (state === "done") {
    return (
      <div className="mx-4 mt-3 p-3 rounded-lg border border-green-200 bg-green-50 dark:bg-green-950/30 dark:border-green-800 flex items-center gap-3 text-sm">
        <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
        <span className="flex-1 text-green-800 dark:text-green-200">Whisper model ready — voice dictation is enabled.</span>
        <button onClick={() => setState("ready")} className="text-green-500 hover:text-green-700">
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  const handleDownload = async () => {
    setState("downloading");
    try {
      await downloadWhisperModel();
      setState("done");
      toast.success("Whisper model downloaded — voice dictation is ready.");
    } catch {
      setState("not-ready");
      toast.error("Download failed. Check your internet connection and try again.");
    }
  };

  return (
    <div className="mx-4 mt-3 p-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 flex items-center gap-3 text-sm">
      <Mic className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
      <div className="flex-1 min-w-0">
        {state === "downloading" ? (
          <span className="text-amber-800 dark:text-amber-200">
            Downloading Whisper model (~244 MB) — this may take a few minutes…
          </span>
        ) : (
          <span className="text-amber-800 dark:text-amber-200">
            Voice dictation needs a one-time model download (~244 MB)
          </span>
        )}
      </div>
      {state === "downloading" ? (
        <Loader2 className="h-4 w-4 animate-spin text-amber-600 shrink-0" />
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
          <button onClick={() => setDismissed(true)} className="text-amber-400 hover:text-amber-600">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
