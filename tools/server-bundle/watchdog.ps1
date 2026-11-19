# ตัวเฝ้าระบบ (Task Scheduler รันทุก 5 นาที): ถ้า SCP Talk หรือ LiveKit ดับ ให้เปิดใหม่ และจดไว้ใน logs\watchdog.log
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$log = Join-Path $root 'logs\watchdog.log'
$mediaOnVps = Test-Path (Join-Path $root 'config\media-on-vps.txt')  # use-media-vps.ps1: calls run on a VPS
function Note([string]$t) { Add-Content $log "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t" -Encoding UTF8 }

$healthy = $false
try { $healthy = (Invoke-WebRequest 'http://127.0.0.1:8088/healthz' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch {}
if (-not $healthy) {
    Note 'SCP Talk ไม่ตอบ: เปิดใหม่'
    # The server tells the admins it hung and was restarted.
    Set-Content -Path (Join-Path $root 'data\planned-stop.txt') -Value 'watchdog' -Encoding ASCII -ErrorAction SilentlyContinue
    Get-Process scptalk-server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server' -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Server'
}
if (-not $mediaOnVps -and -not (Get-Process livekit-server -ErrorAction SilentlyContinue)) {
    Note 'LiveKit ไม่ทำงาน: เปิดใหม่'
    Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit' -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk LiveKit'
}
if (Get-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face' -ErrorAction SilentlyContinue) {
    $faceOk = $false
    try { $faceOk = (Invoke-WebRequest 'http://127.0.0.1:8092/health' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch {}
    if (-not $faceOk) {
        Note 'ระบบสแกนใบหน้าไม่ตอบ: เปิดใหม่'
        Stop-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face' -ErrorAction SilentlyContinue
        Get-Process python -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$root\face\*" } | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-ScheduledTask -TaskPath '\SCP Talk\' -TaskName 'SCP Talk Face'
    }
}
# Keep this log small.
if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item $log "$log.old" -Force }
