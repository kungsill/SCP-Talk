<#
.SYNOPSIS
  Import HR's staff workbook into an SCP Talk organization.

.DESCRIPTION
  Only staff with สถานะปัจจุบัน = ทำงานปกติ are imported, with name, position,
  department, phone and email. They log in with their national ID and the
  temporary password you type here, must change it at first login, and the
  temporary password stops working after -Days days (HRD can reset it).

  Nothing personal is printed. The data goes straight from the workbook to the
  database through a pipe, never through a file. The temporary password is
  read from SCP_STAFF_INITIAL_PASSWORD or asked for; never pass it as an
  argument.

.EXAMPLE
  ./tools/import-staff.ps1 -Workbook INFOMATION_PERSON.xlsx -Org "โรงพยาบาล..." -DryRun
  ./tools/import-staff.ps1 -Workbook INFOMATION_PERSON.xlsx -Org "โรงพยาบาล..."
#>
param(
  [Parameter(Mandatory)] [string] $Workbook,
  [Parameter(Mandatory)] [string] $Org,
  # The server's .env (database and secrets). The dev server's by default.
  [string] $EnvFile = (Join-Path $PSScriptRoot '..\.local\webdev\.env'),
  [int] $Days = 14,
  [switch] $DryRun
)
$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$Workbook = (Resolve-Path $Workbook).Path
$EnvFile = (Resolve-Path $EnvFile).Path

if (-not $env:SCP_STAFF_INITIAL_PASSWORD) {
  $s = Read-Host 'รหัสผ่านเริ่มต้นสำหรับพนักงาน' -AsSecureString
  $env:SCP_STAFF_INITIAL_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringUni([Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($s))
}

$bin = Join-Path ([IO.Path]::GetTempPath()) 'scptalk-import.exe'
Push-Location (Join-Path $root 'server')
try { go build -o $bin ./cmd/scptalk-server; if ($LASTEXITCODE) { throw 'build failed' } } finally { Pop-Location }

$flags = @('-days', $Days)
if ($DryRun) { $flags += '-dry-run' }
# The ASCII-only JSON survives any PowerShell pipe encoding.
python -I (Join-Path $root 'tools\staff_from_xlsx.py') $Workbook | & $bin -env $EnvFile import-staff $Org @flags | Where-Object { $_ -notmatch '"msg":"migration applied"' }
if ($LASTEXITCODE) { throw 'import failed' }
