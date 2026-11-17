# Start the SCP Talk demo for showing management and IT on the hospital Wi-Fi.
# Made-up staff only (web/demo/seed.demo.ts); its own database in .local/demo,
# never the development or real staff data.
#
#   pwsh tools\start-demo.ps1            start (fills the demo data the first time)
#   pwsh tools\start-demo.ps1 -Reset     wipe and fill again (run ~30 min before a demo:
#                                        times such as "meeting now" are relative to the fill)
#
# Calls and meetings need the Meeting Lab media server (python tools/meeting_lab.py --reuse-key).
# Press Ctrl+C to stop.
param([int]$Port = 8095, [switch]$Reset, [switch]$SkipBuild)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = Split-Path $PSScriptRoot -Parent
$demo = Join-Path $root '.local/demo'
$exe = Join-Path $demo 'scptalk-server.exe'
New-Item -ItemType Directory -Force $demo | Out-Null

# Only one demo server at a time (also frees the database for -Reset).
Get-Process scptalk-server -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force -Confirm:$false
if ($Reset) {
    Start-Sleep -Milliseconds 500
    Get-ChildItem $demo -Filter 'demo.db*' | Remove-Item -Force -Confirm:$false
    Remove-Item (Join-Path $demo 'files'), (Join-Path $demo 'seeded') -Recurse -Force -Confirm:$false -ErrorAction SilentlyContinue
}

if (-not $SkipBuild) {
    Push-Location (Join-Path $root 'web')
    try { npm run build | Out-Host; if ($LASTEXITCODE) { throw 'web build failed' } } finally { Pop-Location }
    Push-Location (Join-Path $root 'server')
    try { go build -o $exe ./cmd/scptalk-server; if ($LASTEXITCODE) { throw 'server build failed' } } finally { Pop-Location }
}

$lab = (Test-NetConnection 127.0.0.1 -Port 17880 -InformationLevel Quiet -WarningAction SilentlyContinue)
if (-not $lab) { Write-Warning 'Meeting Lab is not running: calls and meetings will not connect (python tools/meeting_lab.py --reuse-key).' }

$busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($busy) { throw "port $Port is used by another program ($((Get-Process -Id $busy[0].OwningProcess).ProcessName)); choose another with -Port" }

$url = (python (Join-Path $root 'tools/demo_env.py') --port $Port).Trim()
if ($LASTEXITCODE) { throw 'could not write the demo config (is the Meeting Lab configured?)' }

# Offer the latest published Android build (tools/publish-android.ps1) from the demo too.
$published = Join-Path $root '.local/webdev/data/app'
if (Test-Path (Join-Path $published 'android.json')) {
    $apps = Join-Path $demo 'app'
    New-Item -ItemType Directory -Force $apps | Out-Null
    Get-ChildItem $apps | Remove-Item -Force -Confirm:$false
    Copy-Item (Join-Path $published '*') $apps
}

$log = Join-Path $demo 'server.log'
$server = Start-Process -FilePath $exe -ArgumentList '-env', '.env' -WorkingDirectory $demo -PassThru -NoNewWindow -RedirectStandardError $log
try {
    $deadline = (Get-Date).AddSeconds(30)
    while ($true) {
        try { if ((Invoke-WebRequest "http://127.0.0.1:$Port/healthz" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { break } } catch {}
        if ($server.HasExited -or (Get-Date) -gt $deadline) { throw "demo server did not start; see $log" }
        Start-Sleep -Milliseconds 300
    }

    $marker = Join-Path $demo 'seeded'
    if (-not (Test-Path $marker)) {
        Write-Host 'Filling the demo with made-up hospital data...'
        Push-Location (Join-Path $root 'web')
        try {
            $env:DEMO_URL = "http://127.0.0.1:$Port"
            npx playwright test -c demo/playwright.config.ts | Out-Host
            if ($LASTEXITCODE) { throw 'filling the demo data failed (see the output above); fix it and run again with -Reset' }
        } finally { Pop-Location; Remove-Item Env:DEMO_URL -ErrorAction SilentlyContinue }
        Get-Date -Format o | Set-Content $marker
    }

    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $rule = Get-NetFirewallRule -DisplayName "SCP Talk demo $Port" -ErrorAction SilentlyContinue
    if (-not $rule -and $admin) {
        New-NetFirewallRule -DisplayName "SCP Talk demo $Port" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private, Domain | Out-Null
        $rule = $true
    }

    Write-Host ''
    Write-Host '================ SCP Talk demo ================' -ForegroundColor Magenta
    Write-Host "  Open on phones/computers (same Wi-Fi):  $url"
    Write-Host "  On this computer:                       http://localhost:$Port"
    Write-Host "  Android app (open on the phone):        $url/api/v1/app/android/apk"
    Write-Host '  Password for every account:             demo1234'
    Write-Host '  director@scp.demo    ผู้อำนวยการ (ผู้ดูแลองค์กร)'
    Write-Host '  headnurse@scp.demo   หัวหน้าพยาบาล (ผู้ดูแล)'
    Write-Host '  er@scp.demo          พยาบาล ER'
    Write-Host '  it@scp.demo          ฝ่าย IT (ผู้ดูแล)'
    Write-Host '  finance@scp.demo     หัวหน้างานการเงิน'
    Write-Host '  pharmacy@scp.demo    หัวหน้าเภสัชกรรม'
    Write-Host '  Calls and meetings work on this computer only (phones need HTTPS for mic/camera).'
    if (-not $rule) {
        Write-Warning "Windows Firewall may block other devices. Once, as administrator: New-NetFirewallRule -DisplayName 'SCP Talk demo $Port' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private,Domain"
    }
    $public = Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.IPv4Connectivity -ne 'Disconnected' }
    if ($public) {
        Write-Host "  !! เครือข่าย '$($public[0].Name)' ตั้งเป็น Public: Windows จะกันมือถือ/คอมเครื่องอื่นไว้" -ForegroundColor Yellow
        Write-Host '     ตั้งเป็น Private ที่ Settings > Network & internet > Wi-Fi > (ชื่อ Wi-Fi) > Private network' -ForegroundColor Yellow
    }
    Write-Host '  Ctrl+C to stop.'
    Write-Host '===============================================' -ForegroundColor Magenta
    Wait-Process -Id $server.Id
} finally {
    if (-not $server.HasExited) { Stop-Process -Id $server.Id -Force -Confirm:$false }
}
