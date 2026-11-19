#Requires -RunAsAdministrator
# เริ่มระบบ SCP Talk ใหม่ (เช่น หลังแก้ config\scptalk.env หรือ config\livekit.yaml)
#   powershell -ExecutionPolicy Bypass -File C:\SCPTalk\restart.ps1        เริ่มใหม่
#   powershell -ExecutionPolicy Bypass -File C:\SCPTalk\restart.ps1 -Stop  หยุดอย่างเดียว
param([switch]$Stop)
$root = $PSScriptRoot
$mediaOnVps = Test-Path (Join-Path $root 'config\media-on-vps.txt')  # use-media-vps.ps1: calls run on a VPS
# Tell the server this stop is planned (no "system down" alert to the admins).
Set-Content -Path (Join-Path $root 'data\planned-stop.txt') -Value 'restart' -Encoding ASCII -ErrorAction SilentlyContinue
Get-ScheduledTask -TaskPath '\SCP Talk\' -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -in 'SCP Talk Server', 'SCP Talk LiveKit' } | Stop-ScheduledTask -ErrorAction SilentlyContinue
Get-Process scptalk-server, livekit-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face' -ErrorAction SilentlyContinue
Get-Process python -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$root\face\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
if ($Stop) {
    # The watchdog would start it again within 5 minutes; pause it too.
    Disable-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Watchdog' -ErrorAction SilentlyContinue | Out-Null
    Write-Host 'หยุดระบบแล้ว (ตัวเฝ้าระบบหยุดด้วย) เริ่มใหม่ด้วย restart.ps1' -ForegroundColor Yellow
    return
}
Enable-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Watchdog' -ErrorAction SilentlyContinue | Out-Null
Start-Sleep -Seconds 2
if (-not $mediaOnVps) { Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' }
Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face' -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server'
for ($i = 0; $i -lt 60; $i++) {
    try { if ((Invoke-WebRequest 'http://127.0.0.1:8088/healthz' -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { Write-Host 'ระบบทำงานแล้ว' -ForegroundColor Green; exit 0 } } catch {}
    Start-Sleep -Seconds 1
}
Write-Host 'เซิร์ฟเวอร์ยังไม่ตอบ — ดู logs\server-(วันนี้).log หรือ logs\console.log' -ForegroundColor Red
exit 1
