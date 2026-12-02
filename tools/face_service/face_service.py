"""SCP Talk face service: measures a face in one picture for clock-in checks.

Runs on the SCP Talk server machine only (127.0.0.1) and answers the Go
server, which makes every decision. It keeps nothing: no pictures, no logs of
faces. Each POST /analyze (JPEG body, Bearer token) returns numbers:

  faces       how many faces (YuNet)
  yaw         head turn, + = the person's left, - = their right (MediaPipe)
  blink       0..1 both eyes closed (MediaPipe blendshapes)
  smile       0..1 (MediaPipe blendshapes)
  mask        lower face colour far from the forehead's (face covering)
  embedding   128 numbers for 1:1 matching (OpenCV SFace)
  brightness, sharpness   picture quality (whole picture)
  face_brightness, face_sharpness   the same, on the face only
  enhanced    a dim face was brightened before matching (evening, indoor light)

  python face_service.py --env ..\\config\\scptalk.env
"""

from __future__ import annotations

import argparse
import hmac
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
MODELS = HERE / "models"
MAX_BYTES = 2 * 1024 * 1024

# The same landmark indices and formula are used by the browser (web/src/lib/face.ts)
# so its guidance matches what the server decides.
NOSE, EDGE_IMAGE_LEFT, EDGE_IMAGE_RIGHT = 1, 234, 454
FOREHEAD = (151, 9, 108, 337)
LOWER_FACE = (199, 175, 207, 427)


def yaw_score(points: np.ndarray) -> float:
    """Nose offset from the face's middle, as a share of face width (raw, unmirrored image)."""
    left, right, nose = points[EDGE_IMAGE_LEFT], points[EDGE_IMAGE_RIGHT], points[NOSE]
    width = right[0] - left[0]
    if abs(width) < 1e-6:
        return 0.0
    return float((nose[0] - (left[0] + right[0]) / 2) / width)


def patch_mean(lab: np.ndarray, pts: np.ndarray, idx: tuple[int, ...], radius: int) -> np.ndarray:
    h, w = lab.shape[:2]
    vals = []
    for i in idx:
        x, y = int(pts[i][0]), int(pts[i][1])
        x0, x1, y0, y1 = max(0, x - radius), min(w, x + radius + 1), max(0, y - radius), min(h, y + radius + 1)
        if x1 > x0 and y1 > y0:
            vals.append(lab[y0:y1, x0:x1].reshape(-1, 3))
    if not vals:
        return np.zeros(3)
    return np.concatenate(vals).astype(np.float64).mean(axis=0)


def mask_score(bgr: np.ndarray, pts: np.ndarray) -> float:
    """Colour distance (CIELAB) between forehead skin and the chin/lower cheeks."""
    face_w = float(np.linalg.norm(pts[EDGE_IMAGE_RIGHT] - pts[EDGE_IMAGE_LEFT]))
    radius = max(2, int(face_w * 0.04))
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float64)
    lab[..., 0] *= 100 / 255  # OpenCV 8-bit L is 0..255
    lab[..., 1:] -= 128
    top = patch_mean(lab, pts, FOREHEAD, radius)
    low = patch_mean(lab, pts, LOWER_FACE, radius)
    return float(np.linalg.norm(top - low))


# A face darker than this (mean grey 0..255) is brightened toward TARGET_LIGHT
# before detection and matching: evening light and phone front cameras give
# dim, flat faces that the models read poorly.
LOW_LIGHT = 90.0
TARGET_LIGHT = 125.0


def brighten(bgr: np.ndarray, mean: float) -> np.ndarray:
    """Gamma curve that lifts a dim picture whose face measures `mean` toward TARGET_LIGHT."""
    m = min(max(mean, 2.0), 254.0) / 255
    gamma = float(np.clip(np.log(TARGET_LIGHT / 255) / np.log(m), 0.3, 1.0))
    lut = (np.power(np.arange(256) / 255.0, gamma) * 255).clip(0, 255).astype(np.uint8)
    return cv2.LUT(bgr, lut)


def region(gray: np.ndarray, box) -> np.ndarray:
    h, w = gray.shape[:2]
    x, y, bw, bh = (int(round(float(v))) for v in box[:4])
    x0, y0, x1, y1 = max(0, x), max(0, y), min(w, x + bw), min(h, y + bh)
    return gray[y0:y1, x0:x1] if x1 > x0 + 4 and y1 > y0 + 4 else gray


class Analyzer:
    def __init__(self) -> None:
        from mediapipe.tasks.python import BaseOptions
        from mediapipe.tasks.python.vision import FaceLandmarker, FaceLandmarkerOptions, RunningMode

        self.lock = threading.Lock()
        self.detector = cv2.FaceDetectorYN.create(str(MODELS / "face_detection_yunet_2023mar.onnx"), "", (320, 320), 0.8, 0.3, 5000)
        self.recognizer = cv2.FaceRecognizerSF.create(str(MODELS / "face_recognition_sface_2021dec.onnx"), "")
        self.landmarker = FaceLandmarker.create_from_options(
            FaceLandmarkerOptions(
                base_options=BaseOptions(model_asset_path=str(MODELS / "face_landmarker.task")),
                running_mode=RunningMode.IMAGE,
                num_faces=2,
                output_face_blendshapes=True,
            )
        )

    def analyze(self, data: bytes) -> dict:
        import mediapipe as mp

        bgr = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if bgr is None:
            return {"error": "not_an_image"}
        h, w = bgr.shape[:2]
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        out: dict = {
            "width": w,
            "height": h,
            "brightness": round(float(gray.mean()), 1),
            "sharpness": round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 1),
        }
        with self.lock:
            self.detector.setInputSize((w, h))
            _, faces = self.detector.detect(bgr)
            faces = [] if faces is None else faces
            work = bgr
            if len(faces) == 0 and gray.mean() < LOW_LIGHT:
                # Too dark to find the face: look again in a brightened copy.
                work = brighten(bgr, float(gray.mean()))
                _, faces = self.detector.detect(work)
                faces = [] if faces is None else faces
            out["faces"] = len(faces)
            if len(faces) != 1:
                return out
            face = faces[0]
            out["box"] = [round(float(v), 1) for v in face[:4]]
            skin = region(gray, face)
            face_light = float(skin.mean())
            out["face_brightness"] = round(face_light, 1)
            out["face_sharpness"] = round(float(cv2.Laplacian(skin, cv2.CV_64F).var()), 1)
            if face_light < LOW_LIGHT:
                work = brighten(bgr, face_light)
            out["enhanced"] = work is not bgr
            bgr = work
            crop = self.recognizer.alignCrop(bgr, face)
            feature = self.recognizer.feature(crop).flatten()
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            result = self.landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
        norm = np.linalg.norm(feature)
        out["embedding"] = [round(float(v), 5) for v in (feature / norm if norm else feature)]
        if not result.face_landmarks:
            out["landmarks"] = False
            return out
        pts = np.array([[p.x * w, p.y * h] for p in result.face_landmarks[0]])
        shapes = {c.category_name: c.score for c in result.face_blendshapes[0]} if result.face_blendshapes else {}
        out["landmarks"] = True
        out["yaw"] = round(yaw_score(pts), 4)
        out["blink"] = round(min(shapes.get("eyeBlinkLeft", 0.0), shapes.get("eyeBlinkRight", 0.0)), 4)
        out["smile"] = round((shapes.get("mouthSmileLeft", 0.0) + shapes.get("mouthSmileRight", 0.0)) / 2, 4)
        out["mask"] = round(mask_score(bgr, pts), 2)
        return out


def read_env(path: str) -> dict[str, str]:
    env: dict[str, str] = {}
    if path and os.path.exists(path):
        for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def make_handler(analyzer: Analyzer, token: str):
    class Handler(BaseHTTPRequestHandler):
        server_version = "scp-face"

        def log_message(self, *_args) -> None:  # no request logs: they are not needed
            pass

        def reply(self, status: int, body: dict) -> None:
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def authorized(self) -> bool:
            got = self.headers.get("Authorization", "")
            return hmac.compare_digest(got.encode(), f"Bearer {token}".encode())

        def do_GET(self) -> None:
            if self.path == "/health":
                return self.reply(200, {"ok": True})
            self.reply(404, {"error": "not_found"})

        def do_POST(self) -> None:
            if self.path != "/analyze":
                return self.reply(404, {"error": "not_found"})
            if not self.authorized():
                return self.reply(401, {"error": "unauthorized"})
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BYTES:
                return self.reply(413, {"error": "too_large"})
            data = self.rfile.read(length)
            try:
                self.reply(200, analyzer.analyze(data))
            except Exception as exc:  # keep running; the Go server treats this as "not ready"
                self.reply(500, {"error": type(exc).__name__})

    return Handler


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--env", default="", help="SCP Talk env file holding SCP_FACE_TOKEN and SCP_FACE_URL")
    ap.add_argument("--port", type=int, default=0)
    args = ap.parse_args()
    env = {**read_env(args.env), **{k: v for k, v in os.environ.items() if k.startswith("SCP_FACE_")}}
    token = env.get("SCP_FACE_TOKEN", "")
    if len(token) < 24:
        print("SCP_FACE_TOKEN (24+ characters) is required", file=sys.stderr)
        return 2
    port = args.port or int(env.get("SCP_FACE_URL", "http://127.0.0.1:8092").rsplit(":", 1)[-1].strip("/") or 8092)
    analyzer = Analyzer()
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(analyzer, token))
    print(f"face service on 127.0.0.1:{port}", flush=True)
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
