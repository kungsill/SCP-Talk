#Requires -RunAsAdministrator
# ติดตั้ง SCP Talk บนเครื่องนี้ (Windows 10/11) — คลิกขวา > Run with PowerShell ในฐานะผู้ดูแลระบบ
# หรือเปิด PowerShell แบบ Run as administrator แล้วพิมพ์:  powershell -ExecutionPolicy Bypass -File C:\SCPTalk\install.ps1
#
# สิ่งที่ทำ: ตรวจความพร้อม, เปิดพอร์ตเสียง/ภาพ (UDP 7882, TCP 7881) เฉพาะเครือข่ายภายใน,
# ตั้งให้ SCP Talk และ LiveKit เปิดเองเมื่อเปิดเครื่อง (Task Scheduler, บัญชี SYSTEM),
# ตัวเฝ้าระบบทุก 5 นาที, สำรองข้อมูลทุกคืน 02:30, ไม่ให้เครื่องหลับ แล้วเริ่มระบบและตรวจ
# รันซ้ำได้ (ใช้ตอนย้ายโฟลเดอร์หรือแก้การตั้งค่า) ข้อมูลไม่หาย
param([switch]$NoStart)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root
function Say([string]$t, [string]$c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Get-Setting([string]$name) {
    $line = Get-Content (Join-Path $root 'config\scptalk.env') | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
    if ($line) { return $line.Substring($name.Length + 1) } else { return '' }
}

Say '== 1/6 ตรวจความพร้อม' Cyan
if ($root -like '\\*') { throw 'คัดลอกโฟลเดอร์ลงดิสก์ของเครื่องนี้ก่อน (เช่น C:\SCPTalk) อย่ารันจากโฟลเดอร์แชร์' }
foreach ($f in 'bin\scptalk-server.exe', 'bin\livekit-server.exe', 'config\scptalk.env', 'config\livekit.yaml', 'run-server.cmd', 'run-livekit.cmd') {
    if (-not (Test-Path (Join-Path $root $f))) { throw "ไม่พบ $f — รันสคริปต์นี้จากในโฟลเดอร์ SCPTalk ที่คัดลอกมาครบ" }
}
if (-not (Test-Path (Join-Path $root 'data\scptalk.db'))) { Say '   คำเตือน: ยังไม่มีฐานข้อมูล (data\scptalk.db) ระบบจะเริ่มแบบว่าง ยังไม่มีผู้ดูแลและพนักงาน' Yellow }
$public = Get-Setting 'SCP_PUBLIC_URL'
$meetUrl = Get-Setting 'SCP_LIVEKIT_URL'
# Stop an earlier install before checking the ports.
Get-ScheduledTask -TaskPath '\SCP Talk\' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Get-Process scptalk-server, livekit-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2
foreach ($p in 8088, 7880, 7881) {
    $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { throw "พอร์ต $p มีโปรแกรมอื่นใช้อยู่ ($((Get-Process -Id $c.OwningProcess).ProcessName)) — ปิดโปรแกรมนั้นก่อน" }
}
if (Get-NetUDPEndpoint -LocalPort 7882 -ErrorAction SilentlyContinue) { throw 'พอร์ต UDP 7882 มีโปรแกรมอื่นใช้อยู่' }
Say "   โฟลเดอร์: $root"
Say "   ที่อยู่ระบบ: $public"

Say '== 2/6 Firewall: พอร์ตเสียง/ภาพ เฉพาะเครือข่ายภายใน' Cyan
Get-NetFirewallRule -Group 'SCP Talk' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
$lan = @('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')
New-NetFirewallRule -DisplayName 'SCP Talk media (UDP 7882)' -Group 'SCP Talk' -Direction Inbound -Protocol UDP -LocalPort 7882 -RemoteAddress $lan -Action Allow -Profile Any | Out-Null
New-NetFirewallRule -DisplayName 'SCP Talk media (TCP 7881)' -Group 'SCP Talk' -Direction Inbound -Protocol TCP -LocalPort 7881 -RemoteAddress $lan -Action Allow -Profile Any | Out-Null
Say '   เปิด UDP 7882 และ TCP 7881 แล้ว (พอร์ต 8088 และ 7880 ไม่เปิด: เข้าผ่าน Cloudflare Tunnel เท่านั้น)'

Say '== 3/6 ตั้งให้เปิดเองเมื่อเปิดเครื่อง' Cyan
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$boot = New-ScheduledTaskTrigger -AtStartup
foreach ($t in @(@{ n = 'SCP Talk LiveKit'; f = 'run-livekit.cmd' }, @{ n = 'SCP Talk Server'; f = 'run-server.cmd' })) {
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$root\$($t.f)`"" -WorkingDirectory $root
    Register-ScheduledTask -TaskPath '\SCP Talk\' -TaskName $t.n -Action $action -Trigger $boot -Settings $settings -Principal $principal -Force | Out-Null
}
$ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$short = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
$every5 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Watchdog' -Action (New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$root\watchdog.ps1`"" -WorkingDirectory $root) `
    -Trigger $every5 -Settings $short -Principal $principal -Force | Out-Null
$nightly = New-ScheduledTaskTrigger -Daily -At '02:30'
Register-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Backup' -Action (New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$root\backup.ps1`"" -WorkingDirectory $root) `
    -Trigger $nightly -Settings $short -Principal $principal -Force | Out-Null
Say '   Task Scheduler > SCP Talk: Server, LiveKit, Watchdog (ทุก 5 นาที), Backup (ทุกคืน 02:30)'

Say '== 4/6 ไม่ให้เครื่องหลับ (เมื่อเสียบไฟ)' Cyan
powercfg /change standby-timeout-ac 0 | Out-Null
powercfg /change hibernate-timeout-ac 0 | Out-Null
Say '   ตั้งแล้ว (จอดับได้ตามปกติ แต่เครื่องไม่หลับ)'

if ($NoStart) { Say 'ติดตั้งแล้ว (ไม่ได้เริ่มระบบ: -NoStart)' Green; return }

Say '== 5/6 เริ่มระบบ' Cyan
Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit'
Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server'
$ok = $false
for ($i = 0; $i -lt 60; $i++) {
    try { if ((Invoke-WebRequest 'http://127.0.0.1:8088/healthz' -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { $ok = $true; break } } catch {}
    Start-Sleep -Seconds 1
}
if (-not $ok) { Say '   เซิร์ฟเวอร์ยังไม่ตอบ — ดู logs\server.log' Red; exit 1 }
Say '   SCP Talk ทำงานแล้ว (http://127.0.0.1:8088 ภายในเครื่อง)' Green
if (Get-Process livekit-server -ErrorAction SilentlyContinue) { Say '   LiveKit ทำงานแล้ว' Green } else { Say '   LiveKit ยังไม่ทำงาน — ดู logs\livekit.log' Yellow }

Say '== 6/6 ตรวจ Cloudflare Tunnel' Cyan
$cf = Get-Service cloudflared -ErrorAction SilentlyContinue
if (-not $cf) { Say '   ยังไม่ได้ติดตั้ง cloudflared บนเครื่องนี้ — ทำขั้นตอน "ติดตั้งตัวเชื่อม Cloudflare" ในคู่มือ' Yellow }
elseif ($cf.Status -ne 'Running') { Say "   บริการ cloudflared สถานะ $($cf.Status) — ลอง: Start-Service cloudflared" Yellow }
else {
    Say '   บริการ cloudflared ทำงานอยู่' Green
    try {
        $r = Invoke-WebRequest "$public/healthz" -UseBasicParsing -TimeoutSec 10
        Say "   เปิดผ่านอินเทอร์เน็ตได้: $public" Green
    } catch { Say "   ยังเปิด $public ไม่ได้ ($($_.Exception.Message)) — ตรวจ route ใน Cloudflare (Service URL = http://localhost:8088)" Yellow }
}
Say ''
Say "ติดตั้งเสร็จ เปิด $public ในเบราว์เซอร์ เพื่อเข้าสู่ระบบ" Green
Say "ระบบโทร/ประชุม: $meetUrl (เสียงและภาพวิ่งตรงใน LAN)"
Say 'ดูสถานะเมื่อไรก็ได้:  powershell -ExecutionPolicy Bypass -File status.ps1'
