param([string]$Config = '')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$serverRoot = Join-Path $projectRoot 'server'
if (-not $Config) {
    $Config = Join-Path $serverRoot '.env.local'
    if (-not (Test-Path -LiteralPath $Config)) {
        $randomBytes = New-Object byte[] 48
        $randomSource = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        try { $randomSource.GetBytes($randomBytes) } finally { $randomSource.Dispose() }
        $jwtSecret = [Convert]::ToBase64String($randomBytes)
        @"
SCP_ADDR=127.0.0.1:8080
SCP_JWT_SECRET=$jwtSecret
SCP_DB_DRIVER=sqlite
SCP_DATABASE_URL=./data/scptalk.db
SCP_STORAGE_DIR=./data/files
SCP_REGISTRATION_MODE=open
"@ | Set-Content -LiteralPath $Config -Encoding ASCII
        Write-Host 'Created local development configuration (loopback only).'
    }
} else {
    $Config = (Resolve-Path -LiteralPath $Config).Path
}
$serverBinary = Join-Path $serverRoot 'bin/scptalk-server.exe'
Push-Location $serverRoot
try {
    if (-not (Test-Path -LiteralPath $serverBinary)) {
        & go build -o bin/ ./cmd/scptalk-server
        if ($LASTEXITCODE) { throw 'Server build failed' }
    }
    Write-Host 'Starting SCP Talk; press Ctrl+C to stop. Keep the environment file private.'
    & $serverBinary -env $Config
    if ($LASTEXITCODE) { throw "Server exited with code $LASTEXITCODE" }
} finally { Pop-Location }
