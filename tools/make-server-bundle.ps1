# Make the ready-to-copy SCP Talk server folder for a Windows machine on the LAN,
# published through a Cloudflare Tunnel (https://talk.<domain>, wss://meet.<domain>).
#
#   pwsh tools\make-server-bundle.ps1                       build into .local\bundle\SCPTalk-Server
#   pwsh tools\make-server-bundle.ps1 -ServerIP 192.168.1.50 -Domain example.com
#
# Then:  pwsh tools\bundle-bootstrap.ps1   (admin account, organization, staff import)
# and copy the folder to the server (C:\SCPTalk). Guide: docs\14-install-lan-server.md
#
# Run again later to refresh the programs (bin, web, office, app); config\ and data\
# are kept, so the secrets and the database survive. The folder holds secrets and,
# after the bootstrap, staff data: keep it on hospital machines only. It is under
# .local\ so git never takes it.
[CmdletBinding(PositionalBinding = $false)]
param(
    [string]$Out,
    [string]$Domain = 'pingmori.com',
    [string]$ServerIP = '192.168.220.193',
    [switch]$SkipBuild
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not $Out) { $Out = Join-Path $root '.local\bundle\SCPTalk-Server' }
$talk = "talk.$Domain"
$meet = "meet.$Domain"
foreach ($d in 'bin', 'web', 'office', 'app', 'config', 'data', 'logs', 'backups') { New-Item -ItemType Directory -Force (Join-Path $Out $d) | Out-Null }

function Copy-Tree($from, $to, [string[]]$exclude = @()) {
    # robocopy: exit codes below 8 are success
    $rc = @($from, $to, '/MIR', '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP')
    if ($exclude) { $rc += '/XF'; $rc += $exclude }
    robocopy @rc | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "copy failed: $from" }
}

if (-not $SkipBuild) {
    Write-Host '== building the server (Windows) and the website'
    Push-Location (Join-Path $root 'server')
    try {
        $env:GOOS = 'windows'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
        go build -o (Join-Path $Out 'bin\scptalk-server.exe') ./cmd/scptalk-server
        if ($LASTEXITCODE) { throw 'server build failed' }
    } finally { Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED -ErrorAction SilentlyContinue; Pop-Location }
    # Face models for the face service and the web page's face scan.
    & (Join-Path $PSScriptRoot 'fetch-face-models.ps1')
    Push-Location (Join-Path $root 'web')
    try { npm run build | Out-Null; if ($LASTEXITCODE) { throw 'web build failed' } } finally { Pop-Location }
}

Write-Host '== copying the programs'
Copy-Tree (Join-Path $root 'web\dist') (Join-Path $Out 'web')
$office = Join-Path $root '.local\office'
if (Test-Path (Join-Path $office 'word\index.html')) { Copy-Tree $office (Join-Path $Out 'office') @('*.log') }
else { Write-Warning 'no SCP Office web apps (.local\office): "แก้ไขออนไลน์" will be missing. Build them with tools\build-office.ps1' }
$livekit = Join-Path $root '.local\media\server\bin\livekit-server.exe'
if (-not (Test-Path $livekit)) { throw "LiveKit not found: $livekit" }
Copy-Item $livekit (Join-Path $Out 'bin\livekit-server.exe') -Force
# Face service: portable Python with MediaPipe/OpenCV (.local\face-python, made
# once with tools\setup-face-python.ps1), the service and its models.
$facePy = Join-Path $root '.local\face-python'
if (Test-Path (Join-Path $facePy 'python.exe')) {
    Copy-Tree $facePy (Join-Path $Out 'face\python') @('*.pyc')
    Copy-Item (Join-Path $root 'tools\face_service\face_service.py') (Join-Path $Out 'face') -Force
    Copy-Tree (Join-Path $root 'tools\face_service\models') (Join-Path $Out 'face\models')
} else { Write-Warning 'no face service Python (.local\face-python): face scan at clock-in will be "not ready". Make it with tools\setup-face-python.ps1' }
$apk = Join-Path $root '.local\webdev\data\app'
if (Test-Path (Join-Path $apk 'android.json')) { Copy-Tree $apk (Join-Path $Out 'app') }
else { Write-Warning 'no published Android build (tools\publish-android.ps1): the app download link will be empty' }
foreach ($f in Get-ChildItem (Join-Path $PSScriptRoot 'server-bundle')) { Copy-Item $f.FullName (Join-Path $Out $f.Name) -Force }
# Calls over 4G: LiveKit on a VPS (use-media-vps.ps1). Linux needs LF line endings.
New-Item -ItemType Directory -Force (Join-Path $Out 'vps') | Out-Null
$sh = [IO.File]::ReadAllText((Join-Path $root 'deploy\media-vps\setup-media-vps.sh')).Replace("`r`n", "`n")
[IO.File]::WriteAllText((Join-Path $Out 'vps\setup-media-vps.sh'), $sh, (New-Object Text.UTF8Encoding $false))
Copy-Item (Join-Path $root 'docs\14-install-lan-server.md') (Join-Path $Out 'คู่มือติดตั้ง.md') -Force

# Secrets are made once and kept: changing them would log everyone out and break
# national-ID logins (SCP_ID_KEY keys them).
$envFile = Join-Path $Out 'config\scptalk.env'
$lkFile = Join-Path $Out 'config\livekit.yaml'
function New-Secret { $b = [byte[]]::new(36); [Security.Cryptography.RandomNumberGenerator]::Fill($b); [Convert]::ToBase64String($b).Replace('+', '-').Replace('/', '_').TrimEnd('=') }
if (-not (Test-Path $envFile)) {
    Write-Host '== making config\scptalk.env and config\livekit.yaml (new secrets)'
    $lkSecret = New-Secret
    @(
        '# SCP Talk server settings. Keep this file private (secrets). Paths are relative to this folder''s parent.',
        'SCP_ADDR=127.0.0.1:8088',
        "SCP_PUBLIC_URL=https://$talk",
        '# Only cloudflared on this machine connects (SCP_ADDR is 127.0.0.1), so its X-Forwarded-* headers are trusted.',
        'SCP_TRUST_PROXY=true',
        '# Staff come from the HR import; others join with the organization''s invite code.',
        'SCP_REGISTRATION_MODE=invite',
        'SCP_DB_DRIVER=sqlite',
        'SCP_DATABASE_URL=data/scptalk.db',
        'SCP_STORAGE_DIR=data/files',
        'SCP_APP_DIR=app',
        'SCP_WEB_DIR=web',
        'SCP_OFFICE_DIR=office',
        '# Cloudflare passes at most 100 MB per request on its free plan.',
        'SCP_MAX_UPLOAD_MB=95',
        'SCP_LOG_LEVEL=info',
        "SCP_JWT_SECRET=$(New-Secret)",
        "SCP_ID_KEY=$(New-Secret)",
        "SCP_LIVEKIT_URL=wss://$meet",
        'SCP_LIVEKIT_KEY=scptalk',
        "SCP_LIVEKIT_SECRET=$lkSecret",
        '# GIF search in chat: put a GIPHY API key here (developers.giphy.com), then run restart.ps1.',
        '# SCP_GIPHY_KEY=',
        ''
    ) | Set-Content $envFile -Encoding utf8
    @(
        '# LiveKit (calls and meetings). Signalling comes in through the Cloudflare Tunnel',
        "# (wss://$meet -> 127.0.0.1:7880); sound and video go directly over the LAN to",
        '# node_ip on UDP 7882 (or TCP 7881), so calls work on the hospital network only.',
        'port: 7880',
        'rtc:',
        '  tcp_port: 7881',
        '  udp_port: 7882',
        '  use_external_ip: false',
        "  node_ip: $ServerIP",
        'keys:',
        "  scptalk: $lkSecret",
        'webhook:',
        '  api_key: scptalk',
        '  urls:',
        '    - http://127.0.0.1:8088/api/v1/media/webhook',
        'logging:',
        '  level: warn',
        ''
    ) | Set-Content $lkFile -Encoding utf8
} else {
    Write-Host '== keeping the existing config (secrets) and data'
}

$gitExe = (Get-Command git -ErrorAction SilentlyContinue).Source
if (-not $gitExe -and (Test-Path "$env:ProgramFiles\Git\cmd\git.exe")) { $gitExe = "$env:ProgramFiles\Git\cmd\git.exe" }
$rev = if ($gitExe) { (& $gitExe -C $root rev-parse --short HEAD 2>$null) } else { 'local' }
"SCP Talk server bundle $(Get-Date -Format 'yyyy-MM-dd HH:mm') git $rev  talk=$talk meet=$meet ip=$ServerIP" | Set-Content (Join-Path $Out 'VERSION.txt') -Encoding utf8
$size = [math]::Round(((Get-ChildItem $Out -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB)
Write-Host ''
Write-Host "Ready: $Out  ($size MB)" -ForegroundColor Green
if (-not (Test-Path (Join-Path $Out 'data\scptalk.db'))) {
    Write-Host 'Next: pwsh tools\bundle-bootstrap.ps1   (admin account, organization, staff import)'
}
