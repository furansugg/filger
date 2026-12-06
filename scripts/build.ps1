param(
    [ValidateSet("windows", "linux", "darwin")]
    [string]$Target = "windows",
    [string]$Arch = "amd64",
    [switch]$SkipFrontend
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$env:PATH = "$env:LOCALAPPDATA\Programs\Go\bin;$env:USERPROFILE\.bun\bin;$env:PATH"

Push-Location $RootDir
try {
    if (-not $SkipFrontend) {
        Write-Host "==> Building React + TypeScript frontend into web/dist..." -ForegroundColor Cyan
        Push-Location "$RootDir\frontend"
        & bun run typecheck
        if ($LASTEXITCODE -ne 0) { throw "Frontend typecheck failed" }
        & bun run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
        Pop-Location
    }

    $distDir = Join-Path $RootDir "dist"
    New-Item -ItemType Directory -Force -Path $distDir | Out-Null

    $ext = if ($Target -eq "windows") { ".exe" } else { "" }
    $outBin = Join-Path $distDir ("filger" + $(if ($Target -ne "windows") { "-$Target-$Arch" } else { "" }) + $ext)

    Write-Host "==> Compiling Go single binary ($Target/$Arch, CGO_ENABLED=0)..." -ForegroundColor Cyan
    $env:CGO_ENABLED = "0"
    $env:GOOS = $Target
    $env:GOARCH = $Arch

    & go build -trimpath -ldflags="-s -w" -o $outBin ./cmd/filger
    if ($LASTEXITCODE -ne 0) { throw "Go build failed" }

    $sizeMB = [Math]::Round((Get-Item $outBin).Length / 1MB, 2)
    Write-Host "==> Success! Single binary ready: $outBin ($sizeMB MB)" -ForegroundColor Green
} finally {
    Pop-Location
}
