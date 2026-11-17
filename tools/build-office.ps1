# Build the SCP Office web apps (WebAssembly) that SCP Talk opens Drive files in.
#
#   pwsh tools\build-office.ps1                      word grid deck pdf
#   pwsh tools\build-office.ps1 word pdf             only these
#   pwsh tools\build-office.ps1 -Source D:\Office    another SCP Office source kit
#
# Needs Rust with the wasm32-unknown-unknown target and trunk 0.21
# (cargo install trunk --locked --version "~0.21"). Output: .local/office/<app>/ and
# .local/office/fonts/ (Thai fonts). The server serves it when SCP_OFFICE_DIR points
# there (tools/web_dev_env.py and tools/demo_env.py do). On a real server copy the
# folder and set SCP_OFFICE_DIR. The SCP Office sources are only read, never changed.
[CmdletBinding(PositionalBinding = $false)]
param([string]$Source = 'F:\Desktop\SCPclear\Office', [Parameter(ValueFromRemainingArguments)][string[]]$Apps)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root '.local/office'
if (-not $Apps) { $Apps = 'word', 'grid', 'deck', 'pdf' }
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
if (-not (Get-Command trunk -ErrorAction SilentlyContinue)) { throw 'trunk not found: cargo install trunk --locked --version "~0.21"' }

python (Join-Path $root 'tools/office_post.py') --fonts $Source $out
if ($LASTEXITCODE) { throw 'copying the Thai fonts failed' }

$failed = @()
foreach ($app in $Apps) {
    $web = Join-Path $Source "${app}scp/apps/${app}craft-web"
    if (-not (Test-Path $web)) { Write-Warning "no $web"; $failed += $app; continue }
    $dist = Join-Path $out $app
    $log = Join-Path $out "build-$app.log"
    Write-Host "===== $app (log: $log) ====="
    # DeckSCP and PdfSCP take their Thai interface/document font from the craft-fonts kit at
    # build time; WordSCP gets Thai fonts in the browser instead (office/scp-office.js).
    if ($app -in 'deck', 'pdf') { $env:CRAFT_FONTS_DIR = Join-Path $Source 'scp-fonts' } else { Remove-Item Env:CRAFT_FONTS_DIR -ErrorAction SilentlyContinue }
    Push-Location $web
    try {
        trunk build --release --dist $dist *> $log
        if ($LASTEXITCODE) { $failed += $app; Write-Warning "$app failed; see $log"; continue }
    } finally { Pop-Location }
    python (Join-Path $root 'tools/office_post.py') $dist
    if ($LASTEXITCODE) { $failed += $app }
}
if ($failed) { throw "failed: $($failed -join ', ')" }
Write-Host "SCP Office web apps ready in $out"
