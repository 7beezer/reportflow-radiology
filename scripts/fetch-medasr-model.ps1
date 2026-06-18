# Copies the MedASR ONNX model into src-tauri/resources/medasr/ for bundling.
# Run this once before `cargo tauri build`.
#
# Sources (in order):
#   1. Existing install at ~/.reportflow/models/medasr
#   2. HuggingFace cache
#   3. Direct download from HuggingFace

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot

function Join-Parts([string[]]$Parts) {
    $path = $Parts[0]
    foreach ($part in $Parts[1..($Parts.Length - 1)]) {
        $path = Join-Path $path $part
    }
    return $path
}

$HomeDir = [Environment]::GetFolderPath("UserProfile")
if ([string]::IsNullOrWhiteSpace($HomeDir)) {
    $HomeDir = $env:HOME
}
if ([string]::IsNullOrWhiteSpace($HomeDir)) {
    throw "Unable to determine the user home directory"
}

$Dest = Join-Parts @($RepoRoot, "artifacts", "reportflow", "src-tauri", "resources", "medasr")
New-Item -ItemType Directory -Force -Path $Dest | Out-Null

$Required = @("model.onnx", "model.onnx.data", "tokens.txt")

function Test-ModelComplete([string]$Dir) {
    foreach ($f in $Required) {
        if (-not (Test-Path (Join-Path $Dir $f))) { return $false }
    }
    return $true
}

# 0. Reuse files already staged for bundling
if (Test-ModelComplete $Dest) {
    Write-Host "Model already ready at $Dest"
    exit 0
}

# 1. Copy from existing user install
$UserModel = Join-Parts @($HomeDir, ".reportflow", "models", "medasr")
if (Test-ModelComplete $UserModel) {
    Write-Host "Copying model from $UserModel ..."
    foreach ($f in $Required) {
        Copy-Item (Join-Path $UserModel $f) (Join-Path $Dest $f) -Force
    }
    Write-Host "Model ready at $Dest"
    exit 0
}

# 2. Copy from HuggingFace cache
$HfCache = Join-Parts @($HomeDir, ".cache", "huggingface", "hub")
if (Test-Path $HfCache) {
    $SnapDir = Get-ChildItem $HfCache -Directory -Filter "models--ysdede--medasr-onnx" -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName "snapshots" } |
        Where-Object { Test-Path $_ } |
        ForEach-Object { Get-ChildItem $_ -Directory | Select-Object -First 1 } |
        Select-Object -First 1

    if ($SnapDir -and (Test-ModelComplete $SnapDir.FullName)) {
        Write-Host "Copying model from HuggingFace cache ..."
        foreach ($f in $Required) {
            Copy-Item (Join-Path $SnapDir.FullName $f) (Join-Path $Dest $f) -Force
        }
        Write-Host "Model ready at $Dest"
        exit 0
    }
}

# 3. Direct download via huggingface-cli or curl
Write-Host "Downloading model from HuggingFace (ysdede/medasr-onnx) ..."
$BaseUrl = "https://huggingface.co/ysdede/medasr-onnx/resolve/main"
foreach ($f in $Required) {
    $Out = Join-Path $Dest $f
    $Url = "$BaseUrl/$f"
    Write-Host "  $f ..."
    Invoke-WebRequest -Uri $Url -OutFile $Out -UseBasicParsing
}

if (Test-ModelComplete $Dest) {
    Write-Host "Model ready at $Dest"
} else {
    Write-Error "Failed to fetch complete model"
    exit 1
}
