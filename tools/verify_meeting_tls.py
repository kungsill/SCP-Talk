"""Verify local TLS trust/hostname failures as well as positive HTTPS/WSS."""
import base64
import json
import hashlib
import hmac
import os
from pathlib import Path
import socket
import ssl
import time

root = Path(__file__).resolve().parents[1]
context = ssl.create_default_context(cafile=str(root / '.local/media/tls/server-cert.pem'))
def connect(ctx, hostname):
    return ctx.wrap_socket(socket.create_connection(('127.0.0.1', 17885), timeout=5), server_hostname=hostname)

with connect(context, '127.0.0.1') as connection:
    version = connection.version()
    assert version in ('TLSv1.2', 'TLSv1.3')
    connection.sendall(b'GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n')
    assert connection.recv(4096).startswith(b'HTTP/1.1 200')
for ctx, hostname in ((ssl.create_default_context(), '127.0.0.1'), (context, 'incorrect.invalid')):
    try:
        connect(ctx, hostname)
        raise AssertionError('Untrusted certificate or incorrect hostname was accepted')
    except ssl.SSLCertVerificationError:
        pass
secret = (root / '.local/media/server.yaml').read_text().split('  local-spike: ', 1)[1].strip().encode()
encode = lambda value: base64.urlsafe_b64encode(json.dumps(value, separators=(',', ':')).encode()).rstrip(b'=')
unsigned = encode({'alg': 'HS256', 'typ': 'JWT'})+b'.'+encode({'iss': 'local-spike', 'sub': 'tls-probe', 'exp': int(time.time())+30, 'video': {'roomJoin': True, 'room': 'phase0-tls-probe'}})
token = (unsigned+b'.'+base64.urlsafe_b64encode(hmac.new(secret, unsigned, hashlib.sha256).digest()).rstrip(b'=')).decode()
with connect(context, '127.0.0.1') as connection:
    key = base64.b64encode(os.urandom(16)).decode()
    request = f'GET /rtc?access_token={token}&auto_subscribe=1&protocol=12&sdk=python-lab HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n'
    connection.sendall(request.encode())
    assert b'101 Switching Protocols' in connection.recv(4096)
result = {'tls': version, 'trusted_chain': 'passed', 'untrusted_certificate_rejected': True, 'incorrect_hostname_rejected': True, 'websocket_upgrade': 101, 'scope': 'local app-specific trust only; not public CA or cross-network validation'}
(root / 'docs/phase0-tls-results.json').write_text(json.dumps(result, indent=2)+'\n')
print(json.dumps(result))
