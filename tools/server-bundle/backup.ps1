# สำรองข้อมูล SCP Talk (Task Scheduler รันทุกคืน 02:30 หรือรันเองได้ทุกเมื่อ)
#   ฐานข้อมูล: backups\db\scptalk-ปปปป-ดด-วว-ชชนน.db  (สำเนาที่สมบูรณ์ ทำได้ขณะระบบทำงาน, เก็บ 14 วัน)
#   ไฟล์แนบ/ไฟล์องค์กร: backups\files  (สำเนาล่าสุดแบบตรงกัน)
# สำเนานอกเครื่อง: ใส่ SCP_BACKUP_COPY_TO=<โฟลเดอร์> ใน config\scptalk.env (เช่น \nas\scptalk-backup หรือไดรฟ์ USB)
#   แล้วทุกครั้งที่สำรอง จะคัดลอกฐานข้อมูลและไฟล์แนบไปที่นั่นด้วย ถ้าดิสก์เครื่องนี้เสีย ข้อมูลยังอยู่
#   งานตามเวลารันเป็น SYSTEM: โฟลเดอร์แชร์ต้องให้สิทธิ์บัญชีเครื่องนี้ (ชื่อเครื่อง$) เขียนได้
param([int]$KeepDays = 14)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Set-Location $root
$log = Join-Path $root 'logs\backup.log'
function Note([string]$t) { Add-Content $log "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $t" -Encoding UTF8; Write-Host $t }

New-Item -ItemType Directory -Force (Join-Path $root 'backups\db') | Out-Null
$dest = Join-Path $root ("backups\db\scptalk-{0}.db" -f (Get-Date -Format 'yyyy-MM-dd-HHmm'))
try {
    & (Join-Path $root 'bin\scptalk-server.exe') -env 'config\scptalk.env' backup $dest 2>&1 | Where-Object { $_ -notmatch 'migration applied' } | Out-Null
    if ($LASTEXITCODE) { throw "exit $LASTEXITCODE" }
    Note "ฐานข้อมูล: $dest ($([math]::Round((Get-Item $dest).Length / 1MB, 1)) MB)"
} catch { Note "สำรองฐานข้อมูลไม่สำเร็จ: $_"; exit 1 }

if (Test-Path (Join-Path $root 'data\files')) {
    robocopy (Join-Path $root 'data\files') (Join-Path $root 'backups\files') /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { Note "สำรองไฟล์ไม่สำเร็จ (robocopy $LASTEXITCODE)" } else { Note 'ไฟล์แนบ: backups\files ตรงกับ data\files แล้ว' }
}

Get-ChildItem (Join-Path $root 'backups\db') -Filter 'scptalk-*.db' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item -Force

$copyLine = Get-Content (Join-Path $root 'config\scptalk.env') -ErrorAction SilentlyContinue | Where-Object { $_ -match '^SCP_BACKUP_COPY_TO=' } | Select-Object -First 1
if ($copyLine) {
    $copyTo = ($copyLine -replace '^SCP_BACKUP_COPY_TO=', '').Trim().Trim('"')
    if ($copyTo) {
        try {
            if (-not (Test-Path $copyTo)) { throw "เข้าไม่ถึง $copyTo" }
            $copyDb = Join-Path $copyTo 'db'
            New-Item -ItemType Directory -Force $copyDb | Out-Null
            Copy-Item $dest $copyDb -Force
            Get-ChildItem $copyDb -Filter 'scptalk-*.db' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item -Force
            if (Test-Path (Join-Path $root 'backups\files')) {
                robocopy (Join-Path $root 'backups\files') (Join-Path $copyTo 'files') /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
                if ($LASTEXITCODE -ge 8) { throw "คัดลอกไฟล์แนบไม่สำเร็จ (robocopy $LASTEXITCODE)" }
            }
            Note "สำเนานอกเครื่อง: $copyTo"
        } catch { Note "ส่งสำเนานอกเครื่องไม่สำเร็จ: $_"; exit 2 }
    }
}
