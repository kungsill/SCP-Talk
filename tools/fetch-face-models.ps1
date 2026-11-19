# Downloads the face models (checked by SHA-256) for the face service and the
# web page, and copies MediaPipe's WebAssembly files next to the web page.
# Run before building the web (make-server-bundle.ps1 runs it). Models are not
# kept in git.
#   powershell -ExecutionPolicy Bypass -File tools\fetch-face-models.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$models = Join-Path $root 'tools\face_service\models'
$webFace = Join-Path $root 'web\public\face'
New-Item -ItemType Directory -Force $models, (Join-Path $webFace 'wasm') | Out-Null

$files = @(
    @{ Name = 'face_landmarker.task'; Sha = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
       Url = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task' },
    @{ Name = 'face_detection_yunet_2023mar.onnx'; Sha = '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'
       Url = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx' },
    @{ Name = 'face_recognition_sface_2021dec.onnx'; Sha = '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79'
       Url = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx' }
)
foreach ($f in $files) {
    $dst = Join-Path $models $f.Name
    if (-not ((Test-Path $dst) -and (Get-FileHash $dst -Algorithm SHA256).Hash -eq $f.Sha)) {
        Write-Host "== downloading $($f.Name)"
        $tmp = "$dst.part"
        Invoke-WebRequest $f.Url -OutFile $tmp -UseBasicParsing
        $got = (Get-FileHash $tmp -Algorithm SHA256).Hash
        if ($got -ne $f.Sha) { Remove-Item $tmp; throw "SHA-256 mismatch for $($f.Name): $got" }
        Move-Item $tmp $dst -Force
    }
}
Copy-Item (Join-Path $models 'face_landmarker.task') $webFace -Force

$wasm = Join-Path $root 'web\node_modules\@mediapipe\tasks-vision\wasm'
if (-not (Test-Path $wasm)) { throw 'run "npm ci" in web\ first (MediaPipe WebAssembly files come from node_modules)' }
foreach ($n in 'vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm') {
    Copy-Item (Join-Path $wasm $n) (Join-Path $webFace 'wasm') -Force
}
Write-Host 'face models ready' -ForegroundColor Green
