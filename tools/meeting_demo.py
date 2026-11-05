"""Publish the official CLI's bundled demo video, without capturing devices."""
import os
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
lab = root / '.local/media'
config = (lab / 'server.yaml').read_text(encoding='utf-8')
secret = config.split('  local-spike: ', 1)[1].strip()
environment = dict(os.environ, LIVEKIT_URL='ws://127.0.0.1:17880',
                   LIVEKIT_API_KEY='local-spike', LIVEKIT_API_SECRET=secret)
subprocess.run([str(lab / 'cli/bin/lk.exe'), 'room', 'join', '--identity',
                'synthetic-video', '--publish-demo', 'phase0-lab'], env=environment, check=True)
