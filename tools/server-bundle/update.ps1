#Requires -RunAsAdministrator
# อัปเดตโปรแกรม SCP Talk จากชุดใหม่ โดยเก็บการตั้งค่า (config) และข้อมูล (data, backups) ไว้เหมือนเดิม
#   1. บนเครื่องหลัก: pwsh tools\make-server-bundle.ps1   (ได้ชุดใหม่ใน .local\bundle\SCPTalk-Server)
#   2. คัดลอกชุดใหม่มาไว้ที่อื่นบนเครื่องนี้ เช่น C:\SCPTalk-new  (ไม่ต้องทับโฟลเดอร์เดิม)
#   3. รัน (Run as administrator):  powershell -ExecutionPolicy Bypass -File C:\SCPTalk\update.ps1 -From C:\SCPTalk-new
param([Parameter(Mandatory)][string]$From)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$mediaOnVps = Test-Path (Join-Path $root 'config\media-on-vps.txt')  # use-media-vps.ps1: calls run on a VPS
$From = (Resolve-Path $From).Path
if ($From -eq $root) { throw 'ใส่โฟลเดอร์ชุดใหม่ ไม่ใช่โฟลเดอร์ที่ติดตั้งอยู่' }
if (-not (Test-Path (Join-Path $From 'bin\scptalk-server.exe'))) { throw "ไม่พบชุดใหม่ที่ $From" }

Write-Host '== สำรองข้อมูลก่อนอัปเดต' -ForegroundColor Cyan
& (Join-Path $root 'backup.ps1')

Write-Host '== หยุดระบบ' -ForegroundColor Cyan
# The watchdog would start the server again in the middle of the copy.
Disable-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Watchdog' -ErrorAction SilentlyContinue | Out-Null
# Tell the server this stop is planned (no "system down" alert to the admins).
Set-Content -Path (Join-Path $root 'data\planned-stop.txt') -Value 'update' -Encoding ASCII -ErrorAction SilentlyContinue
Get-ScheduledTask -TaskPath '\SCP Talk\' -ErrorAction SilentlyContinue | Stop-ScheduledTask -ErrorAction SilentlyContinue
Get-Process scptalk-server, livekit-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 2

Write-Host '== คัดลอกโปรแกรมใหม่ (config, data, backups, logs ไม่ถูกแตะ)' -ForegroundColor Cyan
Get-Process python -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$root\face\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
foreach ($d in 'bin', 'web', 'office', 'app', 'face') {
    if (Test-Path (Join-Path $From $d)) {
        # app holds the published Android APK (tools/publish-android.ps1), which the bundle
        # does not carry: add to it, never mirror it empty.
        $mode = if ($d -eq 'app') { '/E' } else { '/MIR' }
        robocopy (Join-Path $From $d) (Join-Path $root $d) $mode /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "คัดลอก $d ไม่สำเร็จ" }
    }
}
foreach ($f in Get-ChildItem $From -File) { Copy-Item $f.FullName (Join-Path $root $f.Name) -Force }

Write-Host '== เริ่มระบบ' -ForegroundColor Cyan
if ((Test-Path (Join-Path $root 'face\python\python.exe')) -and -not (Get-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face' -ErrorAction SilentlyContinue)) {
    # A new part (face scan) came with this update: the installer sets it up and starts everything.
    Write-Host '   มีระบบสแกนใบหน้ามาใหม่: ตั้งค่าด้วย install.ps1' -ForegroundColor Cyan
    & (Join-Path $root 'install.ps1')
    exit $LASTEXITCODE
}
Enable-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Watchdog' -ErrorAction SilentlyContinue | Out-Null
Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face' -ErrorAction SilentlyContinue
if (-not $mediaOnVps) { Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' }
Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server'
for ($i = 0; $i -lt 60; $i++) {
    try { if ((Invoke-WebRequest 'http://127.0.0.1:8088/healthz' -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { Write-Host "อัปเดตเสร็จ: $(Get-Content (Join-Path $root 'VERSION.txt'))" -ForegroundColor Green; exit 0 } } catch {}
    Start-Sleep -Seconds 1
}
Write-Host 'เซิร์ฟเวอร์ยังไม่ตอบ — ดู logs\server-(วันนี้).log หรือ logs\console.log (ถ้าจำเป็น คืนค่าจาก backups ตามคู่มือ)' -ForegroundColor Red
exit 1
