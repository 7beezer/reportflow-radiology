import { useState, useEffect } from "react";
import { isTauri, checkMedasrModelReady, ensureMedasrModel } from "@/lib/backend";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { CheckCircle2, Loader2 } from "lucide-react";

/**
 * On first Tauri launch, copies the bundled MedASR model into the user data
 * directory. No download or user action required.
 */

type Stage = "installing" | "done" | "hidden";

export function WhisperOnboardingDialog() {
  const [stage, setStage] = useState<Stage>("hidden");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;

    checkMedasrModelReady()
      .then(async (ready) => {
        if (ready) return;
        setStage("installing");
        try {
          await ensureMedasrModel();
          setStage("done");
        } catch (e) {
          setError(
            e instanceof Error
              ? e.message
              : "Failed to set up the voice engine. Try reinstalling the app.",
          );
          setStage("hidden");
        }
      })
      .catch(() => {});
  }, []);

  if (stage === "hidden") {
    if (error) {
      return (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-sm text-destructive shadow-lg">
          {error}
        </div>
      );
    }
    return null;
  }

  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent
        className="sm:max-w-md"
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        {stage === "installing" && (
          <>
            <DialogHeader className="text-center items-center pb-2">
              <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
                <Loader2 className="h-8 w-8 text-primary animate-spin" />
              </div>
              <DialogTitle className="text-xl">Setting up voice dictation</DialogTitle>
              <DialogDescription className="text-center text-sm mt-1">
                Installing the bundled voice engine. This only happens once.
              </DialogDescription>
            </DialogHeader>
          </>
        )}

        {stage === "done" && (
          <>
            <DialogHeader className="text-center items-center pb-2">
              <div className="w-16 h-16 rounded-2xl bg-green-100 dark:bg-green-950/50 flex items-center justify-center mb-4">
                <CheckCircle2 className="h-8 w-8 text-green-600 dark:text-green-400" />
              </div>
              <DialogTitle className="text-xl">Voice dictation ready</DialogTitle>
              <DialogDescription className="text-center text-sm mt-1">
                Use the microphone button in the workspace to start dictating. Transcription runs fully on-device.
              </DialogDescription>
            </DialogHeader>
            <div className="pt-4 flex justify-center">
              <button
                className="text-sm text-primary hover:underline"
                onClick={() => setStage("hidden")}
              >
                Get started
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
