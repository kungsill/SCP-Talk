param([switch]$WithDemo)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
function Install-LabBinary([string]$Repository, [string]$Version, [string]$Asset, [string]$Folder) {
    $target = Join-Path $root ('.local/media/' + $Folder)
    New-Item -ItemType Directory -Force $target | Out-Null
    $base = "https://github.com/livekit/$Repository/releases/download/v$Version"
    $archive = Join-Path $target $Asset
    $manifest = Join-Path $target 'checksums.txt'
    Invoke-WebRequest -UseBasicParsing "$base/$Asset" -OutFile $archive
    Invoke-WebRequest -UseBasicParsing "$base/checksums.txt" -OutFile $manifest
    $entry = Get-Content -LiteralPath $manifest | Where-Object { $_ -match ('\s+' + [regex]::Escape($Asset) + '$') }
    if (@($entry).Count -ne 1) { throw 'Release manifest entry missing or ambiguous' }
    $expected = ($entry -split '\s+')[0]
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) { throw 'Release checksum mismatch' }
    Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $target 'bin') -Force
    Write-Host "$Repository $Version checksum verified"
}
Install-LabBinary 'livekit' '1.13.11' 'livekit_1.13.11_windows_amd64.zip' 'server'
if ($WithDemo) { Install-LabBinary 'livekit-cli' '2.19.3' 'lk_2.19.3_windows_amd64.zip' 'cli' }
