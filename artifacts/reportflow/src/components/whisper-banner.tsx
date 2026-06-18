import { useState, useEffect } from "react";
import { isTauri, checkMedasrModelReady } from "@/lib/backend";
import { Mic, CheckCircle2 } from "lucide-react";

type BannerState = "checking" | "ready" | "not-ready";

export function WhisperBanner() {
  const [state, setState] = useState<BannerState>("checking");

  useEffect(() => {
    if (!isTauri()) { setState("ready"); return; }
    checkMedasrModelReady()
      .then((ready) => setState(ready ? "ready" : "not-ready"))
      .catch(() => setState("not-ready"));
  }, []);

  if (!isTauri() || state === "ready" || state === "checking") return null;

  return (
    <div className="mx-4 mt-3 p-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 flex items-center gap-3 text-sm">
      <Mic className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
      <span className="flex-1 text-amber-800 dark:text-amber-200">
        Voice engine is still setting up. Restart the app if dictation does not work.
      </span>
    </div>
  );
}
