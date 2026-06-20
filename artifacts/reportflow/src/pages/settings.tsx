import { useEffect, useRef, useState, useCallback } from "react";
import { cn } from "@/lib/utils";
import { motion } from "framer-motion";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  getSettings, updateSettings, isTauri,
  saveSettingsImage, loadSettingsImage, deleteSettingsImage,
} from "@/lib/backend";
import { listAudioDevices } from "@/lib/whisper";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import {
  Save, Loader2, Eye, EyeOff, Upload, X, Pen, Trash2, Check, Mic, Volume2,
} from "lucide-react";
import { HEADER_THEMES, type HeaderStyle } from "@/lib/pdf-export";
import SignatureCanvas from "react-signature-canvas";
import type ReactSignatureCanvas from "react-signature-canvas";

export default function Settings() {
  const queryClient = useQueryClient();
  const { data: settings, isLoading } = useQuery({
    queryKey: ["settings"],
    queryFn: getSettings,
  });
  const updateMut = useMutation({
    mutationFn: updateSettings,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      toast.success("Settings saved");
    },
    onError: () => toast.error("Failed to save settings"),
  });

  const [clinicName, setClinicName] = useState("");
  const [radiologistName, setRadiologistName] = useState("");
  const [radiologistCredentials, setRadiologistCredentials] = useState("");
  const [openrouterApiKey, setOpenrouterApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);

  // Header style (stored in localStorage)
  const [headerStyle, setHeaderStyle] = useState<HeaderStyle>("classic-blue");

  // Header image (stored in localStorage as base64)
  const [headerImage, setHeaderImage] = useState<string | null>(null);
  const headerInputRef = useRef<HTMLInputElement>(null);

  // Signature (stored in localStorage as base64)
  const [signature, setSignature] = useState<string | null>(null);
  const [sigMode, setSigMode] = useState<"draw" | "upload">("draw");
  const sigCanvasRef = useRef<ReactSignatureCanvas>(null);
  const sigInputRef = useRef<HTMLInputElement>(null);

  // Audio input device
  const [inputDevices, setInputDevices] = useState<{ deviceId: string; label: string }[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("");

  // Mic test
  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micTestStreamRef = useRef<MediaStream | null>(null);
  const micTestRecorderRef = useRef<MediaRecorder | null>(null);
  const micTestChunksRef = useRef<Blob[]>([]);
  const micTestAnimRef = useRef<number>(0);

  useEffect(() => {
    if (settings) {
      setClinicName(settings.clinicName ?? "");
      setRadiologistName(settings.radiologistName ?? "");
      setRadiologistCredentials(settings.radiologistCredentials ?? "");
      setOpenrouterApiKey(settings.openrouterApiKey ?? "");
      setSelectedDevice(settings.preferredInputDevice ?? "");
    }
    // Load header style from localStorage (small value, fine there)
    const storedStyle = localStorage.getItem("reportflow:headerStyle") as HeaderStyle | null;
    if (storedStyle && storedStyle in HEADER_THEMES) setHeaderStyle(storedStyle);
    // Load images from filesystem (Tauri) or localStorage (web)
    loadImages();
    // Enumerate audio input devices (browser API)
    listAudioDevices().then(devices => setInputDevices(devices.map(d => ({ deviceId: d.deviceId, label: d.label || d.deviceId })))).catch(() => {});
  }, [settings]);

  const loadImages = async () => {
    if (isTauri()) {
      try {
        const headerBytes = await loadSettingsImage("headerImage");
        if (headerBytes) {
          const base64 = btoa(headerBytes.reduce((acc, b) => acc + String.fromCharCode(b), ""));
          setHeaderImage(`data:image/png;base64,${base64}`);
        }
        const sigBytes = await loadSettingsImage("signature");
        if (sigBytes) {
          const base64 = btoa(sigBytes.reduce((acc, b) => acc + String.fromCharCode(b), ""));
          setSignature(`data:image/png;base64,${base64}`);
        }
      } catch { /* ignore — images are optional */ }
    } else {
      setHeaderImage(localStorage.getItem("reportflow:headerImage"));
      setSignature(localStorage.getItem("reportflow:signature"));
    }
  };

  const handleSaveProfile = () => {
    updateMut.mutate({ clinicName, radiologistName, radiologistCredentials });
  };

  const handleSaveAI = () => {
    updateMut.mutate({ openrouterApiKey });
  };

  // ── Header style ──────────────────────────────────────────────────────────

  const handleHeaderStyleChange = (style: HeaderStyle) => {
    setHeaderStyle(style);
    localStorage.setItem("reportflow:headerStyle", style);
    toast.success(`Header style set to "${HEADER_THEMES[style].label}"`);
  };

  // ── Header image handlers ──────────────────────────────────────────────────

  const handleHeaderUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const data = ev.target?.result as string;
      setHeaderImage(data);
      if (isTauri()) {
        // Save raw bytes to filesystem
        const base64 = data.split(",")[1] || "";
        const bytes = Array.from(atob(base64), c => c.charCodeAt(0));
        await saveSettingsImage("headerImage", bytes).catch(() => {});
      } else {
        localStorage.setItem("reportflow:headerImage", data);
      }
      toast.success("Hospital header saved");
    };
    reader.readAsDataURL(file);
  };

  const removeHeader = async () => {
    setHeaderImage(null);
    if (isTauri()) {
      await deleteSettingsImage("headerImage").catch(() => {});
    } else {
      localStorage.removeItem("reportflow:headerImage");
    }
    if (headerInputRef.current) headerInputRef.current.value = "";
    toast.success("Header removed");
  };

  // ── Signature handlers ─────────────────────────────────────────────────────

  const handleSaveDrawnSignature = async () => {
    if (!sigCanvasRef.current || sigCanvasRef.current.isEmpty()) {
      toast.error("Please draw your signature first.");
      return;
    }
    const data = sigCanvasRef.current.toDataURL("image/png");
    setSignature(data);
    if (isTauri()) {
      const base64 = data.split(",")[1] || "";
      const bytes = Array.from(atob(base64), c => c.charCodeAt(0));
      await saveSettingsImage("signature", bytes).catch(() => {});
    } else {
      localStorage.setItem("reportflow:signature", data);
    }
    toast.success("Signature saved");
  };

  const handleSignatureUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const data = ev.target?.result as string;
      setSignature(data);
      if (isTauri()) {
        const base64 = data.split(",")[1] || "";
        const bytes = Array.from(atob(base64), c => c.charCodeAt(0));
        await saveSettingsImage("signature", bytes).catch(() => {});
      } else {
        localStorage.setItem("reportflow:signature", data);
      }
      toast.success("Signature saved");
    };
    reader.readAsDataURL(file);
  };

  const removeSignature = async () => {
    setSignature(null);
    if (isTauri()) {
      await deleteSettingsImage("signature").catch(() => {});
    } else {
      localStorage.removeItem("reportflow:signature");
    }
    if (sigInputRef.current) sigInputRef.current.value = "";
    sigCanvasRef.current?.clear();
    toast.success("Signature removed");
  };

  // ── Mic test ────────────────────────────────────────────────────────────────

  const stopMicTest = useCallback(() => {
    cancelAnimationFrame(micTestAnimRef.current);
    micTestAnimRef.current = 0;
    micTestRecorderRef.current = null;
    micTestChunksRef.current = [];
    if (micTestStreamRef.current) {
      micTestStreamRef.current.getTracks().forEach(t => t.stop());
      micTestStreamRef.current = null;
    }
    setMicTesting(false);
    setMicLevel(0);
  }, []);

  const startMicTest = useCallback(async () => {
    try {
      const deviceId = selectedDevice || undefined;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });

      micTestStreamRef.current = stream;
      micTestChunksRef.current = [];

      // Start recording
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) micTestChunksRef.current.push(e.data);
      };
      recorder.start();
      micTestRecorderRef.current = recorder;

      setMicTesting(true);

      // Live level meter using AnalyserNode
      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const updateLevel = () => {
        if (!micTesting) {
          audioCtx.close();
          return;
        }
        analyser.getByteTimeDomainData(dataArray);
        let max = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const v = Math.abs(dataArray[i] - 128) / 128;
          if (v > max) max = v;
        }
        setMicLevel(max);
        micTestAnimRef.current = requestAnimationFrame(updateLevel);
      };
      updateLevel();

      toast.success("Microphone is working. Speak to see the level.");

      // Auto-stop after 8 seconds
      setTimeout(() => {
        if (micTesting) stopMicTest();
      }, 8000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Microphone test failed: ${msg}`);
      stopMicTest();
    }
  }, [selectedDevice, micTesting, stopMicTest]);

  const playMicTestBack = useCallback(() => {
    if (micTestChunksRef.current.length === 0) {
      toast.error("No audio recorded. Try the test again.");
      return;
    }
    const blob = new Blob(micTestChunksRef.current, { type: 'audio/webm' });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.play().then(() => {
      toast.success("Playing back your recording.");
    }).catch(() => {
      toast.error("Could not play back audio.");
    });
    audio.onended = () => URL.revokeObjectURL(url);
  }, []);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="p-8 max-w-3xl mx-auto space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
        <p className="text-muted-foreground mt-1">Configure your clinic profile, branding, and AI preferences.</p>
      </div>

      <Tabs defaultValue="profile">
        <TabsList className="mb-6">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="branding">Header & Signature</TabsTrigger>
          <TabsTrigger value="audio">Audio</TabsTrigger>
          <TabsTrigger value="ai">AI Configuration</TabsTrigger>
          <TabsTrigger value="about">About</TabsTrigger>
        </TabsList>

        {/* ── Profile ─────────────────────────────────────────────────────── */}
        <TabsContent value="profile">
          <Card>
            <CardHeader>
              <CardTitle>Clinic & Radiologist Profile</CardTitle>
              <CardDescription>
                This information appears on exported reports and PDF headers.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <Field label="Clinic / Hospital Name" value={clinicName} onChange={setClinicName} placeholder="e.g. Metropolitan Imaging Center" />
              <Separator />
              <Field label="Radiologist Full Name" value={radiologistName} onChange={setRadiologistName} placeholder="e.g. Dr. Sarah Chen" />
              <Field label="Credentials" value={radiologistCredentials} onChange={setRadiologistCredentials}
                placeholder="e.g. MD, FRCR, DMRD" description="Appended after name on report signatures" />
            </CardContent>
          </Card>
          <div className="flex justify-end mt-4">
            <SaveBtn onClick={handleSaveProfile} pending={updateMut.isPending} />
          </div>
        </TabsContent>

        {/* ── Branding ────────────────────────────────────────────────────── */}
        <TabsContent value="branding" className="space-y-6">
          {/* Header Style Picker */}
          <Card>
            <CardHeader>
              <CardTitle>Report Header Style</CardTitle>
              <CardDescription>
                Choose the colour theme for the header bar on exported reports and PDFs.
                Applied globally — affects all reports immediately.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {(Object.entries(HEADER_THEMES) as [HeaderStyle, typeof HEADER_THEMES[HeaderStyle]][]).map(([key, theme]) => {
                  const isSelected = headerStyle === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => handleHeaderStyleChange(key)}
                      className={`relative rounded-lg overflow-hidden border-2 transition-all text-left ${
                        isSelected ? "border-primary shadow-md ring-2 ring-primary/20" : "border-border hover:border-primary/40"
                      }`}
                    >
                      {/* Preview of the header */}
                      <div className={`px-3 py-2 ${theme.htmlClass}`}>
                        <p className={`text-xs font-bold truncate ${theme.titleClass}`}>Radiology Report</p>
                        <p className={`text-[10px] truncate ${theme.subtitleClass}`}>CT — Chest</p>
                      </div>
                      <div className="bg-card px-3 py-1.5 flex items-center justify-between">
                        <span className="text-xs font-medium text-foreground">{theme.label}</span>
                        {isSelected && <Check className="h-3 w-3 text-primary" />}
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* Hospital header image */}
          <Card>
            <CardHeader>
              <CardTitle>Hospital Header Image</CardTitle>
              <CardDescription>
                Displayed at the top of each report document and included in PDF exports.
                Upload your hospital letterhead or logo. <span className="text-muted-foreground">(Optional)</span>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {headerImage ? (
                <div className="space-y-3">
                  <div className="border rounded-lg overflow-hidden bg-muted/20 p-2">
                    <img src={headerImage} alt="Hospital header" className="w-full max-h-32 object-contain" />
                  </div>
                  <Button variant="outline" size="sm" onClick={removeHeader} className="text-destructive hover:text-destructive">
                    <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Remove Header
                  </Button>
                </div>
              ) : (
                <div
                  className="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer hover:border-primary/50 hover:bg-primary/5 transition-colors"
                  onClick={() => headerInputRef.current?.click()}
                >
                  <Upload className="h-8 w-8 mx-auto mb-3 text-muted-foreground" />
                  <p className="text-sm font-medium">Click to upload header image</p>
                  <p className="text-xs text-muted-foreground mt-1">PNG, JPG, or SVG — recommended 800×120 px</p>
                </div>
              )}
              <input
                ref={headerInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleHeaderUpload}
              />
            </CardContent>
          </Card>

          {/* Doctor signature */}
          <Card>
            <CardHeader>
              <CardTitle>Doctor Signature</CardTitle>
              <CardDescription>
                Appears at the bottom of finalized reports. Draw or upload an image of your signature.
                <span className="text-muted-foreground"> (Optional)</span>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {signature ? (
                <div className="space-y-3">
                  <div className="border rounded-lg p-4 bg-white flex items-center justify-center">
                    <img src={signature} alt="Signature" className="max-h-20 max-w-full object-contain" />
                  </div>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => { removeSignature(); setSigMode("draw"); }}>
                      <Pen className="h-3.5 w-3.5 mr-1.5" /> Redraw
                    </Button>
                    <Button variant="outline" size="sm" onClick={removeSignature} className="text-destructive hover:text-destructive">
                      <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Remove
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Mode toggle */}
                  <div className="flex gap-2">
                    <Button variant={sigMode === "draw" ? "default" : "outline"} size="sm" onClick={() => setSigMode("draw")}>
                      <Pen className="h-3.5 w-3.5 mr-1.5" /> Draw
                    </Button>
                    <Button variant={sigMode === "upload" ? "default" : "outline"} size="sm" onClick={() => setSigMode("upload")}>
                      <Upload className="h-3.5 w-3.5 mr-1.5" /> Upload image
                    </Button>
                  </div>

                  {sigMode === "draw" ? (
                    <div className="space-y-3">
                      <div className="border-2 border-dashed rounded-lg overflow-hidden bg-white">
                        <SignatureCanvas
                          ref={sigCanvasRef}
                          penColor="#1e293b"
                          canvasProps={{ width: 500, height: 140, className: "w-full" }}
                        />
                      </div>
                      <div className="flex gap-2">
                        <Button size="sm" onClick={handleSaveDrawnSignature}>
                          <Save className="h-3.5 w-3.5 mr-1.5" /> Save Signature
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => sigCanvasRef.current?.clear()}>
                          <X className="h-3.5 w-3.5 mr-1" /> Clear
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div
                        className="border-2 border-dashed rounded-lg p-8 text-center cursor-pointer hover:border-primary/50 hover:bg-primary/5 transition-colors"
                        onClick={() => sigInputRef.current?.click()}
                      >
                        <Upload className="h-7 w-7 mx-auto mb-2 text-muted-foreground" />
                        <p className="text-sm font-medium">Upload signature image</p>
                        <p className="text-xs text-muted-foreground mt-1">PNG with transparent background works best</p>
                      </div>
                      <input ref={sigInputRef} type="file" accept="image/*" className="hidden" onChange={handleSignatureUpload} />
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Audio ────────────────────────────────────────────────────────── */}
        <TabsContent value="audio">
          <Card>
            <CardHeader>
              <CardTitle>Audio Input</CardTitle>
              <CardDescription>
                Select which microphone to use for voice dictation.
                The selected device is used for all new dictation sessions.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {inputDevices.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No microphones detected. Connect a microphone and reopen Settings.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label>Input Device</Label>
                      <Select
                      value={selectedDevice}
                      onValueChange={(val) => {
                        setSelectedDevice(val === "__default__" ? "" : val);
                        updateMut.mutate({ preferredInputDevice: val === "__default__" ? null : val });
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="System default" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__default__">System Default</SelectItem>
                        {inputDevices.map((device) => (
                          <SelectItem key={device.deviceId} value={device.deviceId}>
                            {device.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {selectedDevice
                      ? `Using: ${inputDevices.find(d => d.deviceId === selectedDevice)?.label || selectedDevice}`
                      : "Using system default microphone"}
                  </p>

                  <Separator />

                  {/* ── Mic test ──────────────────────────────────────────────── */}
                  <div className="space-y-3">
                    <Label>Test Microphone</Label>
                    <p className="text-xs text-muted-foreground">
                      Verify your microphone is working before starting a dictation session.
                    </p>
                    <div className="flex items-center gap-3">
                      {!micTesting ? (
                        <Button variant="outline" size="sm" onClick={startMicTest}>
                          <Mic className="h-3.5 w-3.5 mr-1.5" />
                          Test Microphone
                        </Button>
                      ) : (
                        <>
                          <Button variant="destructive" size="sm" onClick={stopMicTest}>
                            <X className="h-3.5 w-3.5 mr-1.5" />
                            Stop Test
                          </Button>
                          <Button variant="outline" size="sm" onClick={playMicTestBack}
                            disabled={micTestChunksRef.current.length === 0}>
                            <Volume2 className="h-3.5 w-3.5 mr-1.5" />
                            Play Back
                          </Button>
                        </>
                      )}
                    </div>

                    {/* Level meter */}
                    {micTesting && (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">Input Level</span>
                          <span className={cn(
                            "font-mono tabular-nums",
                            micLevel > 0.5 ? "text-green-600" : micLevel > 0.1 ? "text-amber-600" : "text-muted-foreground",
                          )}>
                            {Math.round(micLevel * 100)}%
                          </span>
                        </div>
                        <div className="h-2 rounded-full bg-muted overflow-hidden">
                          <motion.div
                            className={cn(
                              "h-full rounded-full transition-all duration-75",
                              micLevel > 0.5 ? "bg-green-500" : micLevel > 0.1 ? "bg-amber-500" : "bg-primary/40",
                            )}
                            style={{ width: `${Math.min(micLevel * 100, 100)}%` }}
                          />
                        </div>
                        {micLevel < 0.05 && (
                          <p className="text-xs text-amber-600 flex items-center gap-1">
                            <Mic className="h-3 w-3" />
                            Speak into the microphone to see the level
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── AI ──────────────────────────────────────────────────────────── */}
        <TabsContent value="ai">
          <Card>
            <CardHeader>
              <CardTitle>AI Structuring Configuration</CardTitle>
              <CardDescription>
                ReportFlow uses OpenRouter to structure raw dictations into professional reports via free AI models.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-1.5">
                <Label>OpenRouter API Key</Label>
                <div className="relative">
                  <Input type={showApiKey ? "text" : "password"} value={openrouterApiKey}
                    onChange={(e) => setOpenrouterApiKey(e.target.value)} placeholder="sk-or-…" className="pr-10" />
                  <button type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    onClick={() => setShowApiKey(!showApiKey)}>
                    {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Get your free key at{" "}
                  <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className="text-primary hover:underline">openrouter.ai</a>
                </p>
              </div>
              <div className="p-3 rounded-lg bg-primary/5 border border-primary/15 text-sm text-muted-foreground space-y-2">
                <p className="font-medium text-foreground">How AI structuring works</p>
                <p>
                  When you click "Structure with AI", your raw dictation is sent to OpenRouter.
                  The AI extracts <strong>Clinical History</strong>, <strong>Findings</strong>, and <strong>Impression</strong>
                  into a rich text document you can freely edit.
                </p>
                <p className="text-xs">
                  ReportFlow automatically tries multiple free models in sequence. If all are temporarily
                  rate-limited, a countdown timer appears and retries for you — no action needed.
                </p>
              </div>
            </CardContent>
          </Card>
          <div className="flex justify-end mt-4">
            <SaveBtn onClick={handleSaveAI} pending={updateMut.isPending} />
          </div>
        </TabsContent>

        {/* ── About ───────────────────────────────────────────────────────── */}
        <TabsContent value="about">
          <Card>
            <CardHeader>
              <CardTitle>About ReportFlow</CardTitle>
              <CardDescription>Version information and system status.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <InfoItem label="Application" value="ReportFlow Radiology" />
                <InfoItem label="Version" value="1.0.0 (Desktop)" />
                <InfoItem label="Voice Engine" value="MedASR (local ONNX) / Web Speech API (web)" />
                <InfoItem label="AI Provider" value="OpenRouter (configurable)" />
                <InfoItem label="PDF Export" value="Vector PDF via @react-pdf/renderer" />
                <InfoItem label="Data Storage" value="SQLite (desktop) / PostgreSQL (web)" />
              </div>
              <Separator />
              <p className="text-xs text-muted-foreground leading-relaxed">
                ReportFlow is a privacy-focused radiology reporting tool. In desktop mode, voice
                transcription runs entirely on-device via <strong>MedASR</strong> (ONNX Runtime) — no audio
                is ever sent to a server. Report data is stored locally and never shared.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({
  label, value, onChange, placeholder, description,
}: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; description?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-muted-foreground text-xs uppercase tracking-wide font-medium">{label}</p>
      <p className="font-medium mt-0.5">{value}</p>
    </div>
  );
}

function SaveBtn({ onClick, pending }: { onClick: () => void; pending: boolean }) {
  return (
    <Button onClick={onClick} disabled={pending} className="font-medium shadow-sm active:scale-95 transition-transform">
      {pending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
      Save Settings
    </Button>
  );
}
