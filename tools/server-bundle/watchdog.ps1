# ตัวเฝ้าระบบ (Task Scheduler รันทุก 5 นาที): ถ้า SCP Talk หรือ LiveKit ดับ ให้เปิดใหม่ และจดไว้ใน logs\watchdog.log
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$log = Join-Path $root 'logs\watchdog.log'
function Note([string]$t) { Add-Content $log "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t" -Encoding UTF8 }

$healthy = $false
try { $healthy = (Invoke-WebRequest 'http://127.0.0.1:8088/healthz' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch {}
if (-not $healthy) {
    Note 'SCP Talk ไม่ตอบ: เปิดใหม่'
    Get-Process scptalk-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server' -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server'
}
if (-not (Get-Process livekit-server -ErrorAction SilentlyContinue)) {
    Note 'LiveKit ไม่ทำงาน: เปิดใหม่'
    Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit'
}
# Keep this log small.
if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
