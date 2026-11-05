# Start the web-first SCP Talk stack for local development and testing.
# Requires the Meeting Lab LiveKit server (python tools/meeting_lab.py --reuse-key)
# for the meeting room. Uses a separate test database in .local/webdev.
param([int]$Port = 8088, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$dev = Join-Path $root '.local/webdev'
if (-not $SkipBuild) {
    Push-Location (Join-Path $root 'web')
    try {
        if (-not (Test-Path node_modules)) { npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }
        npm run build; if ($LASTEXITCODE) { throw 'web build failed' }
    } finally { Pop-Location }
    Push-Location (Join-Path $root 'server')
    try {
        go build -o (Join-Path $dev 'scptalk-server.exe') ./cmd/scptalk-server
        if ($LASTEXITCODE) { throw 'server build failed' }
    } finally { Pop-Location }
}
python (Join-Path $root 'tools/web_dev_env.py') --port $Port
if ($LASTEXITCODE) { throw 'could not write dev config (is the Meeting Lab configured?)' }
Write-Host "SCP Talk web: http://localhost:$Port/  (Ctrl+C to stop)"
Push-Location $dev
try { & (Join-Path $dev 'scptalk-server.exe') -env .env } finally { Pop-Location }
