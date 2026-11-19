# ดูสถานะ SCP Talk บนเครื่องนี้: ระบบทำงานไหม, ใช้ CPU/หน่วยความจำ/ดิสก์เท่าไร (ใช้ประกอบการเลือกขนาด VPS),
# Cloudflare Tunnel, สำรองข้อมูลล่าสุด
#   powershell -ExecutionPolicy Bypass -File C:\SCPTalk\status.ps1
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$mediaOnVps = Test-Path (Join-Path $root 'config\media-on-vps.txt')  # use-media-vps.ps1: calls run on a VPS
function Say([string]$t, [string]$c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Mark([bool]$ok) { if ($ok) { return 'ทำงาน' } else { return 'ไม่ทำงาน' } }
$public = ''
$line = Get-Content (Join-Path $root 'config\scptalk.env') -ErrorAction SilentlyContinue | Where-Object { $_ -match '^SCP_PUBLIC_URL=' } | Select-Object -First 1
if ($line) { $public = $line.Substring(15) }

Say "SCP Talk — $(Get-Content (Join-Path $root 'VERSION.txt') -ErrorAction SilentlyContinue)" Cyan
$health = $false
try { $health = (Invoke-WebRequest 'http://127.0.0.1:8088/healthz' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch {}
Say ("SCP Talk server ..... {0}" -f (Mark $health)) ($(if ($health) { 'Green' } else { 'Red' }))
if ($mediaOnVps) {
    $meetLine = Get-Content (Join-Path $root 'config\scptalk.env') -ErrorAction SilentlyContinue | Where-Object { $_ -match '^SCP_LIVEKIT_URL=' } | Select-Object -First 1
    $meetHttps = if ($meetLine) { $meetLine.Substring(16).Trim() -replace '^wss://', 'https://' } else { '' }
    $vpsOk = $false
    try { $vpsOk = (Invoke-WebRequest "$meetHttps/" -UseBasicParsing -TimeoutSec 10).Content.Trim() -eq 'OK' } catch {}
    Say ("LiveKit (โทร/ประชุม) .. {0}  บน VPS {1}" -f (Mark $vpsOk), $meetHttps) ($(if ($vpsOk) { 'Green' } else { 'Red' }))
} else {
    $lk = Get-Process livekit-server -ErrorAction SilentlyContinue
    Say ("LiveKit (โทร/ประชุม) .. {0}" -f (Mark ([bool]$lk))) ($(if ($lk) { 'Green' } else { 'Red' }))
}
if (Test-Path (Join-Path $root 'face\python\python.exe')) {
    $faceOk = $false
    try { $faceOk = (Invoke-WebRequest 'http://127.0.0.1:8092/health' -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch {}
    Say ("สแกนใบหน้า .......... {0}" -f (Mark $faceOk)) ($(if ($faceOk) { 'Green' } else { 'Red' }))
}
$cf = Get-Service cloudflared -ErrorAction SilentlyContinue
$cfOk = $cf -and $cf.Status -eq 'Running'
Say ("Cloudflare Tunnel ... {0}" -f $(if ($cf) { $cf.Status } else { 'ยังไม่ได้ติดตั้ง' })) ($(if ($cfOk) { 'Green' } else { 'Yellow' }))
if ($public) {
    $pub = $false
    try { $pub = (Invoke-WebRequest "$public/healthz" -UseBasicParsing -TimeoutSec 10).StatusCode -eq 200 } catch {}
    Say ("เปิดจากอินเทอร์เน็ต .... {0}  {1}" -f $(if ($pub) { 'ได้' } else { 'ไม่ได้' }), $public) ($(if ($pub) { 'Green' } else { 'Yellow' }))
}

Say ''
Say 'การใช้ทรัพยากร (ดูตอนคนใช้เยอะ เพื่อเลือกขนาด VPS)' Cyan
foreach ($p in Get-Process scptalk-server, livekit-server, cloudflared -ErrorAction SilentlyContinue) {
    $cpu = [math]::Round($p.CPU, 0)
    Say ("  {0,-16} หน่วยความจำ {1,6} MB   เวลา CPU สะสม {2} วินาที   เริ่มเมื่อ {3:dd/MM HH:mm}" -f $p.ProcessName, [math]::Round($p.WorkingSet64 / 1MB), $cpu, $p.StartTime)
}
$os = Get-CimInstance Win32_OperatingSystem
$load = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average
Say ("  ทั้งเครื่อง: CPU {0}%   หน่วยความจำว่าง {1:N1} จาก {2:N1} GB" -f $load, ($os.FreePhysicalMemory / 1MB), ($os.TotalVisibleMemorySize / 1MB))
function SizeOf([string]$p) { if (Test-Path $p) { return [math]::Round(((Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB, 1) } else { return 0 } }
Say ("  ฐานข้อมูล {0} MB   ไฟล์แนบ {1} MB   สำรอง {2} MB   log {3} MB" -f (SizeOf "$root\data\scptalk.db"), (SizeOf "$root\data\files"), (SizeOf "$root\backups"), (SizeOf "$root\logs"))
$disk = Get-PSDrive ((Get-Item $root).PSDrive.Name)
Say ("  ดิสก์ {0}: ว่าง {1:N0} GB" -f $disk.Name, ($disk.Free / 1GB))
$today = (Get-Date).ToString('yyyy-MM-dd')
$todayLog = "$root\logs\server-$today.log"
if (-not (Test-Path $todayLog)) { $todayLog = "$root\logs\server.log" }
if (Test-Path $todayLog) {
    $req = (Select-String -Path $todayLog -Pattern ('"time":"' + $today) -SimpleMatch -ErrorAction SilentlyContinue | Measure-Object).Count
    Say ("  คำขอวันนี้ (จาก log) ประมาณ {0:N0} ครั้ง" -f $req)
}

Say ''
$last = Get-ChildItem "$root\backups\db" -Filter 'scptalk-*.db' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Say ("สำรองข้อมูลล่าสุด: {0}" -f $(if ($last) { "$($last.Name) ($($last.LastWriteTime.ToString('dd/MM/yyyy HH:mm')))" } else { 'ยังไม่มี' }))
foreach ($t in Get-ScheduledTask -TaskPath '\SCP Talk\' -ErrorAction SilentlyContinue) {
    $i = $t | Get-ScheduledTaskInfo
    Say ("  งาน {0,-18} {1,-8} ล่าสุด {2}" -f $t.TaskName, $t.State, $i.LastRunTime)
}
