"""Local meeting spike: loopback signaling, local RTC, synthetic identities."""
import base64
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import socket
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
LAB = ROOT / '.local/media'

def encoded(value):
    return base64.urlsafe_b64encode(json.dumps(value, separators=(',', ':')).encode()).rstrip(b'=')

def main():
    with socket.socket() as probe:
        if probe.connect_ex(('127.0.0.1', 18781)) == 0:
            raise SystemExit('Meeting lab already running; stop it before restarting.')
    LAB.mkdir(parents=True, exist_ok=True)
    key, secret = 'local-spike', secrets.token_urlsafe(40)
    config = LAB / 'server.yaml'
    config.write_text('port: 17880\nbind_addresses: ["127.0.0.1"]\nrtc:\n  tcp_port: 17881\n  udp_port: 17882\n  node_ip: 10.0.2.2\n  advertise_internal_ip: true\n  use_external_ip: false\n  enable_loopback_candidate: true\nkeys:\n  '+key+': '+secret+'\n', encoding='utf-8')
    log = (LAB / 'server.log').open('a', encoding='utf-8')
    server = subprocess.Popen([str(LAB / 'server/bin/livekit-server.exe'), '--config', str(config)], stdout=log, stderr=log)
    time.sleep(0.5)
    if server.poll() is not None:
        log.close()
        raise SystemExit('Media server failed to start; inspect .local/media/server.log')
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass
        def do_GET(self):
            url = urlparse(self.path)
            identity = parse_qs(url.query).get('identity', [''])[0]
            if url.path != '/join' or identity not in ('windows', 'android'):
                self.send_error(404)
                return
            now = int(time.time())
            claims = {'iss': key, 'sub': identity, 'nbf': now-5, 'exp': now+300, 'video': {'roomJoin': True, 'room': 'phase0-lab', 'canPublish': True, 'canSubscribe': True, 'canPublishData': True}}
            unsigned = encoded({'alg': 'HS256', 'typ': 'JWT'})+b'.'+encoded(claims)
            signature = base64.urlsafe_b64encode(hmac.new(secret.encode(), unsigned, hashlib.sha256).digest()).rstrip(b'=')
            data = json.dumps({'url': 'ws://127.0.0.1:17880', 'token': (unsigned+b'.'+signature).decode()}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)
        def do_POST(self):
            if self.path != '/telemetry':
                self.send_error(404)
                return
            size = int(self.headers.get('Content-Length', '0'))
            if size > 4096:
                self.send_error(413)
                return
            try:
                payload = json.loads(self.rfile.read(size))
                record = {k: payload[k] for k in ('identity', 'event', 'peers', 'received', 'frames', 'bytes', 'sources') if k in payload}
                record['time'] = int(time.time())
                with (LAB / 'telemetry.jsonl').open('a', encoding='utf-8') as stream:
                    stream.write(json.dumps(record)+'\n')
                self.send_response(204)
                self.end_headers()
            except (ValueError, TypeError):
                self.send_error(400)
    try:
        print('Local meeting lab: 127.0.0.1:18781', flush=True)
        ThreadingHTTPServer(('127.0.0.1', 18781), Handler).serve_forever()
    finally:
        server.terminate()
        server.wait(timeout=10)
        log.close()

if __name__ == '__main__':
    main()
