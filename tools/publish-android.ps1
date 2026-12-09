# Build the Android app and publish it for in-app update.
# The app checks GET /api/v1/app/android and offers anything with a higher
# build number. Builds are signed like today's APK (release key if
# app/android/key.properties exists, else this machine's debug key) — phones
# only accept an update signed with the same key as the installed app.
#
#   .\tools\publish-android.ps1                                   # server/data/app
#   .\tools\publish-android.ps1 -AppDir .local\webdev\data\app -Notes "สแกนหน้า"
param(
    [int]$BuildNumber = 0,          # default: number of commits on HEAD
    [string]$AppDir = '',           # the server's SCP_APP_DIR
    [string]$Notes = '',
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not $AppDir) { $AppDir = Join-Path $root 'server/data/app' }
if (-not $BuildNumber) { $BuildNumber = [int](git -C $root rev-list --count HEAD) }
$rev = "$(git -C $root rev-parse --short HEAD)-$(Get-Date -Format yyyyMMddHHmmss)"
$apk = Join-Path $root 'app/build/app/outputs/flutter-apk/app-release.apk'

if (-not $SkipBuild) {
    $flutter = (Get-Command flutter -ErrorAction SilentlyContinue).Source
    if (-not $flutter) { $flutter = 'C:\src\flutter\bin\flutter.bat' }
    if (-not (Get-Command pwsh -ErrorAction SilentlyContinue)) {
        $env:PATH = "$env:LOCALAPPDATA\Microsoft\WindowsApps\Microsoft.PowerShell_8wekyb3d8bbwe;$env:PATH"
    }
    Push-Location (Join-Path $root 'app')
    try {
        & $flutter build apk --release --build-number $BuildNumber "--dart-define=SCP_BUILD_REV=$rev" --suppress-analytics
        if ($LASTEXITCODE) { throw 'flutter build failed' }
    } finally { Pop-Location }

    # Flutter has packaged stale Dart before: the new revision must be inside.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($apk)
    try {
        $entry = $zip.GetEntry('lib/arm64-v8a/libapp.so')
        if (-not $entry) { throw 'APK has no lib/arm64-v8a/libapp.so' }
        $ms = New-Object IO.MemoryStream
        $s = $entry.Open(); $s.CopyTo($ms); $s.Close()
        $text = [Text.Encoding]::ASCII.GetString($ms.ToArray())
        if (-not $text.Contains($rev)) { throw "APK does not contain build $rev (stale Dart) — run 'flutter clean' in app/ and retry" }
    } finally { $zip.Dispose() }
}

if (-not (Test-Path $apk)) { throw "no APK at $apk" }
New-Item -ItemType Directory -Force $AppDir | Out-Null
$name = "scp-talk-$BuildNumber.apk"
Copy-Item $apk (Join-Path $AppDir $name) -Force
$sha = (Get-FileHash (Join-Path $AppDir $name) -Algorithm SHA256).Hash.ToLower()
$version = ((Get-Content (Join-Path $root 'app/pubspec.yaml') | Where-Object { $_ -match '^version:' }) -replace '^version:\s*', '' -replace '\+.*$', '').Trim()
$manifest = [ordered]@{ versionCode = $BuildNumber; versionName = $version; file = $name; sha256 = $sha; notes = $Notes; rev = $rev } | ConvertTo-Json
# Manifest last (and without a BOM) so the server never offers a half-copied file.
$tmp = Join-Path $AppDir 'android.json.tmp'
[IO.File]::WriteAllText($tmp, $manifest, (New-Object Text.UTF8Encoding $false))
Move-Item $tmp (Join-Path $AppDir 'android.json') -Force
Get-ChildItem $AppDir -Filter 'scp-talk-*.apk' | Where-Object { $_.Name -ne $name } | Remove-Item -Force

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
Copy-Item $apk (Join-Path $dist 'SCP-Talk-Android.apk') -Force
$sums = Join-Path $dist 'SHA256SUMS.txt'
$lines = @(Get-Content $sums -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch '\sSCP-Talk-Android\.apk$' })
[IO.File]::WriteAllLines($sums, $lines + "$sha  SCP-Talk-Android.apk")

Write-Host "Published SCP Talk $version ($BuildNumber, $rev) to $AppDir"
