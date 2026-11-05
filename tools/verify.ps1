param([string]$FlutterRoot = 'C:/src/flutter')
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$dartExecutable = Join-Path $FlutterRoot 'bin/cache/dart-sdk/bin/dart.exe'
$flutterSnapshot = Join-Path $FlutterRoot 'bin/cache/flutter_tools.snapshot'
if (-not (Test-Path -LiteralPath $dartExecutable)) { throw 'Set -FlutterRoot to your Flutter SDK directory' }
Push-Location (Join-Path $projectRoot 'server')
try {
    & go test ./...; if ($LASTEXITCODE) { throw 'Go tests failed' }
    & go vet ./...; if ($LASTEXITCODE) { throw 'Go vet failed' }
    $verificationBinary = Join-Path ([System.IO.Path]::GetTempPath()) ('scptalk-verify-' + [guid]::NewGuid().ToString('N') + '.exe')
    try {
        & go build -o $verificationBinary ./cmd/scptalk-server; if ($LASTEXITCODE) { throw 'Server build failed' }
    } finally {
        if (Test-Path -LiteralPath $verificationBinary) { Remove-Item -LiteralPath $verificationBinary }
    }
} finally { Pop-Location }
Push-Location (Join-Path $projectRoot 'client_core')
try {
    & $dartExecutable analyze; if ($LASTEXITCODE) { throw 'Core analysis failed' }
    & $dartExecutable test; if ($LASTEXITCODE) { throw 'Core tests failed' }
} finally { Pop-Location }
Push-Location (Join-Path $projectRoot 'app')
try {
    & $dartExecutable analyze; if ($LASTEXITCODE) { throw 'App analysis failed' }
    & $dartExecutable $flutterSnapshot test; if ($LASTEXITCODE) { throw 'Widget tests failed' }
} finally { Pop-Location }
Push-Location (Join-Path $projectRoot 'web')
try {
    if (-not (Test-Path node_modules)) { & npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' } }
    & npm run typecheck; if ($LASTEXITCODE) { throw 'Web typecheck failed' }
    & npm test; if ($LASTEXITCODE) { throw 'Web unit tests failed' }
    & npx vite build; if ($LASTEXITCODE) { throw 'Web build failed' }
} finally { Pop-Location }
