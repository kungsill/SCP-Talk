#Requires -RunAsAdministrator
# ย้ายระบบโทร/ประชุม (LiveKit) ไปไว้ที่ VPS ที่มี IP สาธารณะ เพื่อให้โทรผ่าน 4G และจากนอก รพ. ได้
# ระบบหลัก (แชต ไฟล์ ข้อมูลทั้งหมด) ยังอยู่บนเครื่องนี้ผ่าน Cloudflare Tunnel เหมือนเดิม
#
#   1. powershell -ExecutionPolicy Bypass -File C:\SCPTalk\use-media-vps.ps1 -Prepare -VpsIP <IP ของ VPS> [-VpsUser <ผู้ใช้ SSH ถ้าไม่ใช่ root>]
#      สร้าง vps\media.env (มีรหัสลับ) และบอกขั้นตอนใน Cloudflare และบน VPS
#   2. ทำบน VPS ตามที่สคริปต์บอก (setup-media-vps.sh)
#   3. powershell -ExecutionPolicy Bypass -File C:\SCPTalk\use-media-vps.ps1
#      ปิด LiveKit บนเครื่องนี้ และตรวจว่า meet ไปที่ VPS แล้ว (ถ้ายังไม่ได้ จะเปิด LiveKit เดิมคืนให้)
#
#   use-media-vps.ps1 -Off    กลับมาใช้ LiveKit บนเครื่องนี้ (โทรได้เฉพาะใน LAN)
# คู่มือ: คู่มือติดตั้ง.md ส่วน I
param([switch]$Prepare, [switch]$Off, [string]$VpsIP = '<IP ของ VPS>', [string]$VpsUser = 'root')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$marker = Join-Path $root 'config\media-on-vps.txt'
function Say([string]$t, [string]$c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Get-Setting([string]$name) {
    $line = Get-Content (Join-Path $root 'config\scptalk.env') | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
    if ($line) { return $line.Substring($name.Length + 1).Trim() } else { return '' }
}
function Test-Meet([string]$url) {
    try { return (Invoke-WebRequest "$url/" -UseBasicParsing -TimeoutSec 10).Content.Trim() -eq 'OK' } catch { return $false }
}
function Start-LocalMedia {
    Enable-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' -ErrorAction SilentlyContinue | Out-Null
    Get-NetFirewallRule -Group 'SCP Talk' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    $lan = @('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')
    New-NetFirewallRule -DisplayName 'SCP Talk media (UDP 7882)' -Group 'SCP Talk' -Direction Inbound -Protocol UDP -LocalPort 7882 -RemoteAddress $lan -Action Allow -Profile Any | Out-Null
    New-NetFirewallRule -DisplayName 'SCP Talk media (TCP 7881)' -Group 'SCP Talk' -Direction Inbound -Protocol TCP -LocalPort 7881 -RemoteAddress $lan -Action Allow -Profile Any | Out-Null
    Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit'
}

$meetUrl = Get-Setting 'SCP_LIVEKIT_URL'
$talkUrl = (Get-Setting 'SCP_PUBLIC_URL').TrimEnd('/')
$key = Get-Setting 'SCP_LIVEKIT_KEY'
$secret = Get-Setting 'SCP_LIVEKIT_SECRET'
if (-not $meetUrl.StartsWith('wss://') -or -not $key -or $secret.Length -lt 32) { throw 'config\scptalk.env ไม่มี SCP_LIVEKIT_URL (wss://), SCP_LIVEKIT_KEY, SCP_LIVEKIT_SECRET ครบ' }
$meetHost = ([Uri]($meetUrl -replace '^wss://', 'https://')).Host
$turnHost = 'turn.' + ($meetHost -replace '^[^.]+\.', '')
$https = "https://$meetHost"

if ($Off) {
    Say '== กลับมาใช้ LiveKit บนเครื่องนี้ (โทรได้เฉพาะใน LAN)' Cyan
    Remove-Item $marker -ErrorAction SilentlyContinue
    Start-LocalMedia
    Start-Sleep -Seconds 3
    if (Get-Process livekit-server -ErrorAction SilentlyContinue) { Say '   LiveKit บนเครื่องนี้ทำงานแล้ว' Green } else { Say '   LiveKit ยังไม่ทำงาน — ดู logs\livekit.log' Yellow }
    Say ''
    Say 'ใน Cloudflare ทำกลับคืน:' Yellow
    Say "   1. DNS › ลบ A record ของ $meetHost และ $turnHost"
    Say "   2. Tunnel ของเครื่องนี้ › Published application routes › เพิ่ม route  $meetHost → http://localhost:7880"
    return
}

if ($Prepare) {
    $dir = Join-Path $root 'vps'
    New-Item -ItemType Directory -Force $dir | Out-Null
    $envText = @(
        '# For setup-media-vps.sh on the VPS. Holds the LiveKit secret: the script deletes it when done.',
        "MEET_HOST=$meetHost",
        "TURN_HOST=$turnHost",
        "TALK_URL=$talkUrl",
        "LK_KEY=$key",
        "LK_SECRET=$secret",
        ''
    ) -join "`n"
    # Linux reads this file: LF line endings, no BOM.
    [IO.File]::WriteAllText((Join-Path $dir 'media.env'), $envText, (New-Object Text.UTF8Encoding $false))
    if (-not (Test-Path (Join-Path $dir 'setup-media-vps.sh'))) { throw 'ไม่พบ vps\setup-media-vps.sh — สร้างชุดติดตั้งใหม่ด้วย make-server-bundle.ps1' }
    Say "สร้าง $dir\media.env แล้ว (มีรหัสลับ ห้ามส่งทางแชต/อีเมล)" Green
    Say ''
    Say '== ขั้นที่ 1: Cloudflare (dash.cloudflare.com)' Cyan
    Say "   a. Zero Trust › Networks › Tunnels › Tunnel ของเครื่องนี้ › Published application routes › ลบ route  $meetHost"
    Say "   b. โดเมน › DNS › Records: ถ้ายังมีระเบียน $($meetHost.Split('.')[0]) (CNAME ไป cfargotunnel.com) ให้ลบ"
    Say "   c. Add record: Type A, Name $($meetHost.Split('.')[0]), IPv4 $VpsIP, Proxy status = DNS only (เมฆสีเทา)"
    Say "   d. Add record: Type A, Name $($turnHost.Split('.')[0]), IPv4 $VpsIP, Proxy status = DNS only (เมฆสีเทา)"
    Say '   (ระหว่างนี้จนจบขั้นที่ 3 การโทรจะใช้ไม่ได้ — ทำนอกเวลางาน)' Yellow
    Say ''
    Say '== ขั้นที่ 2: บน VPS (Ubuntu 22.04/24.04)' Cyan
    Say '   คัดลอก 2 ไฟล์ขึ้น VPS (พิมพ์ใน PowerShell บนเครื่องนี้):'
    Say "      scp `"$dir\setup-media-vps.sh`" `"$dir\media.env`" ${VpsUser}@${VpsIP}:~/" White
    Say '   เข้า VPS แล้วรัน:'
    Say "      ssh ${VpsUser}@$VpsIP" White
    Say "      sed -i 's/\r`$//' setup-media-vps.sh media.env && sudo bash setup-media-vps.sh" White
    Say ''
    Say '== ขั้นที่ 3: กลับมาที่เครื่องนี้' Cyan
    Say "      powershell -ExecutionPolicy Bypass -File `"$root\use-media-vps.ps1`"" White
    return
}

Say "== ย้ายระบบโทร/ประชุมไปที่ VPS ($meetHost)" Cyan
Clear-DnsClientCache -ErrorAction SilentlyContinue
$ip = (Resolve-DnsName $meetHost -Type A -DnsOnly -ErrorAction SilentlyContinue | Where-Object { $_.Type -eq 'A' } | Select-Object -First 1).IPAddress
Say "   $meetHost → $(if ($ip) { $ip } else { 'หาไม่เจอ' })"

Say '== ปิด LiveKit บนเครื่องนี้ แล้วตรวจว่า meet ตอบจาก VPS' Cyan
Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' -ErrorAction SilentlyContinue
Get-Process livekit-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
$ok = $false
for ($i = 0; $i -lt 5 -and -not $ok; $i++) { $ok = Test-Meet $https; if (-not $ok) { Start-Sleep -Seconds 3 } }
if (-not $ok) {
    Say "   $https ไม่ตอบเมื่อปิด LiveKit บนเครื่องนี้ = ยังไม่ได้ไปที่ VPS" Red
    Say '   เปิด LiveKit บนเครื่องนี้คืนให้แล้ว (โทรใน LAN ได้เหมือนเดิม)' Yellow
    Start-LocalMedia
    Say '   ตรวจ: ทำขั้นที่ 1 (Cloudflare) และ 2 (setup-media-vps.sh บน VPS) ครบหรือยัง — ดู use-media-vps.ps1 -Prepare' Yellow
    exit 1
}
Say "   $https ตอบจาก VPS แล้ว" Green
try {
    $t = New-Object Net.Sockets.TcpClient
    $ar = $t.BeginConnect($turnHost, 5349, $null, $null)
    if ($ar.AsyncWaitHandle.WaitOne(5000) -and $t.Connected) { Say "   TURN $turnHost`:5349 เปิดอยู่" Green } else { Say "   ต่อ TURN $turnHost`:5349 ไม่ได้ (คนที่อยู่หลัง firewall เข้มงวดอาจโทรไม่ได้) — ตรวจ firewall ของ VPS" Yellow }
    $t.Close()
} catch { Say "   ต่อ TURN $turnHost`:5349 ไม่ได้ — ตรวจ DNS ของ $turnHost และ firewall ของ VPS" Yellow }

Disable-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' -ErrorAction SilentlyContinue | Out-Null
Get-NetFirewallRule -Group 'SCP Talk' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
"LiveKit (calls and meetings) runs on the VPS at $meetHost since $(Get-Date -Format 'yyyy-MM-dd HH:mm'). Delete this file with use-media-vps.ps1 -Off to use this machine's LiveKit again." |
    Set-Content $marker -Encoding utf8
Remove-Item (Join-Path $root 'vps\media.env') -ErrorAction SilentlyContinue
Say ''
Say 'เสร็จแล้ว: โทร/ประชุมใช้ VPS แล้ว (LiveKit บนเครื่องนี้ปิดถาวร ตัวเฝ้าระบบจะไม่เปิดอีก)' Green
Say 'ทดสอบ: ปิด Wi-Fi มือถือ ใช้ 4G แล้วโทรหาคอมใน รพ. ต้องได้ยินกันทั้งสองทาง'
