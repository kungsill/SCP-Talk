"""Smoke checks for the running local-only synthetic token broker."""
import base64
import hashlib
import hmac
import json
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

root = Path(__file__).resolve().parents[1]
secret = (root / '.local/media/server.yaml').read_text().split('  local-spike: ', 1)[1].strip().encode()
with urlopen('http://127.0.0.1:18781/join?identity=windows', timeout=3) as response:
    assert response.headers['Cache-Control'] == 'no-store'
    result = json.load(response)
header, payload, signature = result['token'].split('.')
decode = lambda value: base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))
assert json.loads(decode(header))['alg'] == 'HS256'
expected = hmac.new(secret, (header+'.'+payload).encode(), hashlib.sha256).digest()
assert hmac.compare_digest(expected, decode(signature))
claims = json.loads(decode(payload))
assert claims['sub'] == 'windows' and claims['video']['room'] == 'phase0-lab'
assert 0 < claims['exp']-int(time.time()) <= 300
assert not claims['video'].get('roomAdmin', False)
for request, expected_status in [
    (Request('http://127.0.0.1:18781/join?identity=unknown'), 404),
    (Request('http://127.0.0.1:18781/telemetry', data=b'invalid'), 400),
    (Request('http://127.0.0.1:18781/telemetry', data=b'x'*4097), 413),
]:
    try:
        urlopen(request, timeout=3)
        raise AssertionError('Unexpected successful request')
    except HTTPError as error:
        assert error.code == expected_status
print('Broker smoke passed: signature, room scope, expiry, identity allowlist, invalid and oversized payloads.')
