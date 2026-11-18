# First setup of a server bundle's database, on the main machine before copying:
# the administrator account, the organization, the HR staff import and superadmin.
#
#   pwsh tools\bundle-bootstrap.ps1
#   pwsh tools\bundle-bootstrap.ps1 -Workbook D:\HR\INFOMATION_PERSON.xlsx
#
# It asks for the administrator's name, e-mail and password, the organization's
# name and the staff's temporary password (never pass passwords as arguments;
# SCP_BOOTSTRAP_ADMIN_PASSWORD and SCP_STAFF_INITIAL_PASSWORD are read if set).
# Staff data goes from the workbook to the database through a pipe, never a file;
# only counts are printed. Run it once; with an existing database it stops.
[CmdletBinding(PositionalBinding = $false)]
param(
    [string]$Bundle,
    [string]$Workbook,
    [string]$OrgName,
    [string]$AdminName,
    [string]$AdminEmail,
    [switch]$SkipStaff
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = Split-Path $PSScriptRoot -Parent
if (-not $Bundle) { $Bundle = Join-Path $root '.local\bundle\SCPTalk-Server' }
$Bundle = (Resolve-Path $Bundle).Path
$exe = Join-Path $Bundle 'bin\scptalk-server.exe'
if (-not (Test-Path $exe)) { throw "no bundle at $Bundle (run tools\make-server-bundle.ps1 first)" }
if (Test-Path (Join-Path $Bundle 'data\scptalk.db')) { throw 'this bundle already has a database; the bootstrap runs once (delete data\ to start over)' }

function Read-Secret([string]$prompt, [string]$envName) {
    $v = [Environment]::GetEnvironmentVariable($envName)
    if ($v) { return $v }
    $a = Read-Host $prompt -AsSecureString
    $b = Read-Host "$prompt (อีกครั้ง)" -AsSecureString
    $plain = { param($s) [Runtime.InteropServices.Marshal]::PtrToStringUni([Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($s)) }
    $x = & $plain $a; $y = & $plain $b
    if ($x -ne $y) { throw 'รหัสผ่านสองครั้งไม่ตรงกัน' }
    if ($x.Length -lt 8 -or $x -notmatch '[0-9]' -or $x -notmatch '[^0-9\s]') { throw 'รหัสผ่านต้องยาว 8 ตัวขึ้นไป มีทั้งตัวอักษรและตัวเลข' }
    return $x
}

if (-not $OrgName) { $OrgName = Read-Host 'ชื่อองค์กร [โรงพยาบาลสีชมพู]'; if (-not $OrgName) { $OrgName = 'โรงพยาบาลสีชมพู' } }
while (-not "$AdminName".Trim()) {
    $AdminName = Read-Host 'ชื่อผู้ดูแลระบบ (ที่แสดง เช่น ชื่อ-นามสกุล ห้ามเว้นว่าง)'
}
$AdminName = $AdminName.Trim()
while ("$AdminEmail".Trim() -notmatch '^[^@\s]+@[^@\s]+\.[^@\s]+$') {
    if ($AdminEmail) { Write-Host '   อีเมลไม่ถูกต้อง ลองใหม่' -ForegroundColor Yellow }
    $AdminEmail = Read-Host 'อีเมลผู้ดูแลระบบ (ใช้เข้าสู่ระบบ)'
}
$AdminEmail = $AdminEmail.Trim()
$adminPw = Read-Secret 'รหัสผ่านผู้ดูแลระบบ' 'SCP_BOOTSTRAP_ADMIN_PASSWORD'
if (-not $SkipStaff) {
    if (-not $Workbook) {
        $guess = Join-Path $root 'INFOMATION_PERSON.xlsx'
        $Workbook = Read-Host "ไฟล์รายชื่อพนักงานจาก HR [$guess]"
        if (-not $Workbook) { $Workbook = $guess }
    }
    $Workbook = (Resolve-Path $Workbook).Path
    $env:SCP_STAFF_INITIAL_PASSWORD = Read-Secret 'รหัสผ่านเริ่มต้นของพนักงาน (ต้องเปลี่ยนเมื่อเข้าครั้งแรก)' 'SCP_STAFF_INITIAL_PASSWORD'
}

# The website's error message, readable (the API sends Thai as \uXXXX escapes).
function Invoke-Api([string]$uri, [hashtable]$headers, [hashtable]$body) {
    try {
        Invoke-RestMethod $uri -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' `
            -Body ([Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json)))
    } catch {
        $msg = try { ($_.ErrorDetails.Message | ConvertFrom-Json).error.message } catch { $null }
        if ($msg) { throw "เซิร์ฟเวอร์ตอบว่า: $msg" }
        throw
    }
}

Push-Location $Bundle
$server = $null
$done = $false
try {
    # 1. The administrator and the organization, through the website API on a private
    #    port with sign-up open for this one account (the bundle itself is invite-only).
    Write-Host '== 1/3 ผู้ดูแลระบบและองค์กร'
    $port = 18088
    $env:SCP_ADDR = "127.0.0.1:$port"; $env:SCP_REGISTRATION_MODE = 'open'
    $server = Start-Process $exe -ArgumentList '-env', 'config\scptalk.env', 'serve' -PassThru -NoNewWindow -RedirectStandardOutput (Join-Path $Bundle 'logs\bootstrap.log') -RedirectStandardError (Join-Path $Bundle 'logs\bootstrap-err.log')
    Remove-Item Env:SCP_ADDR, Env:SCP_REGISTRATION_MODE
    $base = "http://127.0.0.1:$port"
    $deadline = (Get-Date).AddSeconds(30)
    while ($true) {
        try { if ((Invoke-WebRequest "$base/healthz" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { break } } catch {}
        if ($server.HasExited -or (Get-Date) -gt $deadline) { throw 'the server did not start; see logs\bootstrap-err.log' }
        Start-Sleep -Milliseconds 300
    }
    $reg = Invoke-Api "$base/api/v1/auth/register" @{} @{ email = $AdminEmail; password = $adminPw; displayName = $AdminName; platform = 'web' }
    $auth = @{ Authorization = "Bearer $($reg.accessToken)" }
    $org = Invoke-Api "$base/api/v1/orgs" $auth @{ name = $OrgName }
    Write-Host "   สร้างบัญชี $AdminEmail และองค์กร `"$($org.name)`" แล้ว"
    Stop-Process -Id $server.Id -Force; $server.WaitForExit(); $server = $null

    # 2. Staff from HR (counts only on screen).
    if (-not $SkipStaff) {
        Write-Host '== 2/3 นำเข้าพนักงานจากไฟล์ HR'
        python -I (Join-Path $root 'tools\staff_from_xlsx.py') $Workbook | & $exe -env config\scptalk.env import-staff $org.id -days 14 | Where-Object { $_ -notmatch '"msg":"migration applied"' }
        if ($LASTEXITCODE) { throw 'staff import failed' }
    } else { Write-Host '== 2/3 ข้ามการนำเข้าพนักงาน' }

    # 3. The administrator manages every account on the website (/admin).
    Write-Host '== 3/3 ตั้งเป็น superadmin'
    & $exe -env config\scptalk.env make-superadmin $AdminEmail | Where-Object { $_ -notmatch '"msg":"migration applied"' }
    if ($LASTEXITCODE) { throw 'make-superadmin failed' }
    $done = $true
} finally {
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force; $server.WaitForExit() }
    if (-not $done) {
        # Half a setup is worse than none: clear it so the next run starts clean.
        Get-ChildItem (Join-Path $Bundle 'data') -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host 'ไม่สำเร็จ ล้างข้อมูลที่สร้างไปครึ่งทางแล้ว แก้ตามข้อความด้านบนแล้วรันใหม่ได้เลย' -ForegroundColor Yellow
    }
    Remove-Item Env:SCP_STAFF_INITIAL_PASSWORD -ErrorAction SilentlyContinue
    Pop-Location
}
Write-Host ''
Write-Host "เสร็จแล้ว: คัดลอกโฟลเดอร์ $Bundle ไปที่เครื่องเซิร์ฟเวอร์ (C:\SCPTalk) แล้วทำตาม คู่มือติดตั้ง.md" -ForegroundColor Green
