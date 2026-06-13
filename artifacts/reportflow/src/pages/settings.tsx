import { useEffect, useState } from "react";
import { useGetSettings, useUpdateSettings, getGetSettingsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { Save, Loader2, Eye, EyeOff } from "lucide-react";

export default function Settings() {
  const queryClient = useQueryClient();
  const { data: settings, isLoading } = useGetSettings();
  const updateSettings = useUpdateSettings();

  const [clinicName, setClinicName] = useState("");
  const [radiologistName, setRadiologistName] = useState("");
  const [radiologistCredentials, setRadiologistCredentials] = useState("");
  const [openrouterApiKey, setOpenrouterApiKey] = useState("");
  const [defaultModel, setDefaultModel] = useState("meta-llama/llama-3.3-70b-instruct:free");
  const [showApiKey, setShowApiKey] = useState(false);

  useEffect(() => {
    if (settings) {
      setClinicName(settings.clinicName ?? "");
      setRadiologistName(settings.radiologistName ?? "");
      setRadiologistCredentials(settings.radiologistCredentials ?? "");
      setOpenrouterApiKey(settings.openrouterApiKey ?? "");
      setDefaultModel(settings.defaultModel ?? "openai/gpt-4o");
    }
  }, [settings]);

  const handleSave = () => {
    updateSettings.mutate(
      {
        data: {
          clinicName,
          radiologistName,
          radiologistCredentials,
          openrouterApiKey,
          defaultModel,
        },
      },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetSettingsQueryKey() });
          toast.success("Settings saved");
        },
        onError: () => toast.error("Failed to save settings"),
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

  return (
    <div className="p-8 max-w-3xl mx-auto space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
        <p className="text-muted-foreground mt-1">Configure your clinic profile and AI preferences.</p>
      </div>

      <Tabs defaultValue="profile">
        <TabsList className="mb-6">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="ai">AI Configuration</TabsTrigger>
          <TabsTrigger value="about">About</TabsTrigger>
        </TabsList>

        <TabsContent value="profile">
          <Card>
            <CardHeader>
              <CardTitle>Clinic & Radiologist Profile</CardTitle>
              <CardDescription>
                This information appears on exported reports and PDF headers.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <SettingField label="Clinic / Hospital Name" value={clinicName} onChange={setClinicName} placeholder="e.g. Metropolitan Imaging Center" />
              <Separator />
              <SettingField label="Radiologist Full Name" value={radiologistName} onChange={setRadiologistName} placeholder="e.g. Dr. Sarah Chen" />
              <SettingField
                label="Credentials"
                value={radiologistCredentials}
                onChange={setRadiologistCredentials}
                placeholder="e.g. MD, FRCR, DMRD"
                description="Append after name on report headers"
              />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="ai">
          <Card>
            <CardHeader>
              <CardTitle>AI Structuring Configuration</CardTitle>
              <CardDescription>
                ReportFlow uses OpenRouter to structure raw dictations into professional reports.
                Add your API key to enable AI structuring. Without a key, a basic fallback will be used.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-1.5">
                <Label>OpenRouter API Key</Label>
                <div className="relative">
                  <Input
                    type={showApiKey ? "text" : "password"}
                    value={openrouterApiKey}
                    onChange={(e) => setOpenrouterApiKey(e.target.value)}
                    placeholder="sk-or-..."
                    className="pr-10"
                  />
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    onClick={() => setShowApiKey(!showApiKey)}
                  >
                    {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Get your free API key at{" "}
                  <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className="text-primary hover:underline">
                    openrouter.ai
                  </a>
                </p>
              </div>
              <Separator />
              <SettingField
                label="AI Model"
                value={defaultModel}
                onChange={setDefaultModel}
                placeholder="openai/gpt-4o"
                description='Default: "meta-llama/llama-3.3-70b-instruct:free" — or any model slug from openrouter.ai/models'
              />
              <div className="p-3 rounded-lg bg-primary/5 border border-primary/15 text-sm text-muted-foreground space-y-1">
                <p className="font-medium text-foreground">How AI structuring works</p>
                <p>
                  When you click "Structure with AI", the raw dictation is sent to OpenRouter along with
                  the selected template structure. The AI extracts clinical history, imaging findings, and
                  impressions into the correct sections.
                </p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="about">
          <Card>
            <CardHeader>
              <CardTitle>About ReportFlow</CardTitle>
              <CardDescription>Version information and system status.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-muted-foreground text-xs uppercase tracking-wide font-medium">Application</p>
                  <p className="font-medium mt-0.5">ReportFlow Radiology</p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs uppercase tracking-wide font-medium">Version</p>
                  <p className="font-medium mt-0.5">1.0.0</p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs uppercase tracking-wide font-medium">Voice Engine</p>
                  <p className="font-medium mt-0.5">Web Speech API</p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs uppercase tracking-wide font-medium">AI Provider</p>
                  <p className="font-medium mt-0.5">OpenRouter (configurable)</p>
                </div>
              </div>
              <Separator />
              <p className="text-xs text-muted-foreground leading-relaxed">
                ReportFlow is a privacy-focused radiology reporting tool. Voice transcription happens
                entirely in your browser. Report data is stored locally in your database and never shared.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={updateSettings.isPending} className="font-medium shadow-sm active:scale-95 transition-transform">
          {updateSettings.isPending ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <Save className="h-4 w-4 mr-2" />
          )}
          Save Settings
        </Button>
      </div>
    </div>
  );
}

function SettingField({
  label,
  value,
  onChange,
  placeholder,
  description,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  description?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
  );
}
