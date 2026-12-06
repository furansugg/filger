$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$ExtDir = Join-Path $RootDir "extension"
$DistDir = Join-Path $RootDir "dist"

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

foreach ($browser in @("chromium", "firefox")) {
    $outFolder = Join-Path $DistDir "filger-extension-$browser"
    $outZip = Join-Path $DistDir "filger-extension-$browser.zip"

    if (Test-Path $outFolder) { Remove-Item -Recurse -Force $outFolder }
    if (Test-Path $outZip) { Remove-Item -Force $outZip }

    New-Item -ItemType Directory -Force -Path $outFolder | Out-Null
    Copy-Item -Recurse -Force (Join-Path $ExtDir "src\*") $outFolder
    Copy-Item -Force (Join-Path $ExtDir "manifest.$browser.json") (Join-Path $outFolder "manifest.json")

    Compress-Archive -Path (Join-Path $outFolder "*") -DestinationPath $outZip -Force
    Write-Host "==> Packed $browser extension: $outFolder & $outZip" -ForegroundColor Green
}
