# Makes the portable Python for the face service in .local\face-python:
# python.org's embeddable Python 3.13.17 (checked by SHA-256) with pip and
# MediaPipe 1.2.0 (which brings OpenCV with the face detector and recognizer).
# make-server-bundle.ps1 copies it into the server folder (face\python).
#   powershell -ExecutionPolicy Bypass -File tools\setup-face-python.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $root '.local\face-python'
$zipSha = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
if (Test-Path (Join-Path $dir 'python.exe')) { Write-Host "already there: $dir (delete it to make it again)"; return }
New-Item -ItemType Directory -Force $dir | Out-Null
$tmp = Join-Path $env:TEMP ('scp-face-' + [guid]::NewGuid())
New-Item -ItemType Directory -Force $tmp | Out-Null
try {
    $zip = Join-Path $tmp 'python.zip'
    Invoke-WebRequest 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip' -OutFile $zip -UseBasicParsing
    if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $zipSha) { throw 'SHA-256 mismatch for the Python download' }
    Expand-Archive $zip $dir -Force
    # Let the embedded Python use site-packages (pip installs there).
    $pth = Join-Path $dir 'python313._pth'
    (Get-Content $pth) -replace '^#import site', 'import site' | Set-Content $pth -Encoding ascii
    Invoke-WebRequest 'https://bootstrap.pypa.io/get-pip.py' -OutFile (Join-Path $tmp 'get-pip.py') -UseBasicParsing
    & (Join-Path $dir 'python.exe') -I (Join-Path $tmp 'get-pip.py') --no-warn-script-location -q
    if ($LASTEXITCODE) { throw 'pip setup failed' }
    & (Join-Path $dir 'python.exe') -m pip install -q --no-warn-script-location 'mediapipe==1.2.0'
    if ($LASTEXITCODE) { throw 'installing mediapipe failed' }
    & (Join-Path $dir 'python.exe') -c "import mediapipe, cv2; print('mediapipe', mediapipe.__version__, 'opencv', cv2.__version__)"
} finally { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host "face Python ready: $dir" -ForegroundColor Green
