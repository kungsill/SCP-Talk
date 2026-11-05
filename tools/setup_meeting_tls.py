"""Create a seven-day lab certificate; trust is scoped to the spike app only."""
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
tls = root / '.local/media/tls'
tls.mkdir(parents=True, exist_ok=True)
openssl = shutil.which('openssl') or 'C:/Program Files/Git/usr/bin/openssl.exe'
subprocess.run([openssl, 'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '7', '-nodes',
                '-keyout', str(tls / 'server-key.pem'), '-out', str(tls / 'server-cert.pem'),
                '-subj', '/CN=SCP Meeting Local Lab',
                '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:10.0.2.2',
                '-addext', 'basicConstraints=critical,CA:TRUE',
                '-addext', 'extendedKeyUsage=serverAuth'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
asset = root / 'experiments/meeting_spike/assets/lab-cert.pem'
asset.parent.mkdir(parents=True, exist_ok=True)
shutil.copyfile(tls / 'server-cert.pem', asset)
user = subprocess.check_output(['whoami'], text=True).strip()
subprocess.run(['icacls', str(tls), '/inheritance:r', '/grant:r', user+':(OI)(CI)F', 'SYSTEM:(OI)(CI)F', '/Q'], check=True)
for file in tls.iterdir():
    subprocess.run(['icacls', str(file), '/inheritance:r', '/grant:r', user+':F', 'SYSTEM:F', '/Q'], check=True)
print('Lab certificate generated; no OS trust store changes. Rebuild the spike app after regeneration.')
