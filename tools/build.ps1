param(
    [ValidateSet('windows', 'android', 'all')][string]$Target = 'all',
    [string]$FlutterRoot = 'C:/src/flutter',
    [string]$FirebaseConfig = ''
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$dartExecutable = Join-Path $FlutterRoot 'bin/cache/dart-sdk/bin/dart.exe'
$flutterSnapshot = Join-Path $FlutterRoot 'bin/cache/flutter_tools.snapshot'
$originalPath = $env:PATH
$env:PATH = ($env:PATH -split ';' | Where-Object { $_ -notlike '*Microsoft\WindowsApps*' }) -join ';'
$buildStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$distributionRoot = Join-Path $projectRoot "dist/$buildStamp"
if ($FirebaseConfig) { $FirebaseConfig = (Resolve-Path -LiteralPath $FirebaseConfig).Path }
function Invoke-FlutterBuild {
    param([string[]]$BuildArguments)
    # Windows PowerShell represents native stderr warnings as error records.
    # The process exit code determines whether the build actually failed.
    $ErrorActionPreference = 'Continue'
    & $dartExecutable $flutterSnapshot @BuildArguments
    if ($LASTEXITCODE) { throw "Flutter build failed (exit $LASTEXITCODE)" }
}
New-Item -ItemType Directory -Path $distributionRoot -Force | Out-Null
Push-Location (Join-Path $projectRoot 'app')
try {
    if ($Target -in @('windows', 'all')) {
        Invoke-FlutterBuild -BuildArguments @('build', 'windows', '--release')
        $windowsFolder = Join-Path $distributionRoot 'SCP-Talk-Windows'
        New-Item -ItemType Directory -Path $windowsFolder | Out-Null
        Copy-Item -Path 'build/windows/x64/runner/Release/*' -Destination $windowsFolder -Recurse
        Compress-Archive -Path "$windowsFolder/*" -DestinationPath (Join-Path $distributionRoot 'SCP-Talk-Windows.zip')
    }
    if ($Target -in @('android', 'all')) {
        $buildArguments = @('build', 'apk', '--debug')
        if ($FirebaseConfig) { $buildArguments += "--dart-define-from-file=$FirebaseConfig" }
        Invoke-FlutterBuild -BuildArguments $buildArguments
        Copy-Item -LiteralPath 'build/app/outputs/flutter-apk/app-debug.apk' -Destination (Join-Path $distributionRoot 'SCP-Talk-Android-debug.apk')
    }
    Write-Host "Artifacts: $distributionRoot"
} finally { Pop-Location; $env:PATH = $originalPath }
