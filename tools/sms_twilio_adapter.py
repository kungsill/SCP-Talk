"""Optional local adapter. Sends SMS only when explicitly configured and called.

Required environment: SCP_SMS_TOKEN, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
TWILIO_FROM. The SCP Talk server uses http://127.0.0.1:8091/sms.
"""
import base64
import hmac
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class SmsHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass  # Never log phone numbers, OTPs, request headers or provider responses.

    def do_POST(self):
        if self.path != "/sms":
            self.send_error(404)
            return
        expected = "Bearer " + os.environ["SCP_SMS_TOKEN"]
        if not hmac.compare_digest(self.headers.get("Authorization", ""), expected):
            self.send_error(401)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 4096:
                raise ValueError("Invalid request length")
            body = json.loads(self.rfile.read(length))
            to, message = body["to"], body["message"]
            if not isinstance(to, str) or not re.fullmatch(r"\+[1-9]\d{7,14}", to):
                raise ValueError("Invalid phone")
            if not isinstance(message, str) or not 1 <= len(message) <= 1000:
                raise ValueError("Invalid message")
            sid = os.environ["TWILIO_ACCOUNT_SID"]
            token = os.environ["TWILIO_AUTH_TOKEN"]
            payload = urllib.parse.urlencode(
                {"To": to, "From": os.environ["TWILIO_FROM"], "Body": message}
            ).encode()
            request = urllib.request.Request(
                f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
                data=payload,
                headers={
                    "Authorization": "Basic " + base64.b64encode(f"{sid}:{token}".encode()).decode(),
                    "Content-Type": "application/x-www-form-urlencoded",
                },
            )
            with urllib.request.urlopen(request, timeout=8) as response:
                if not 200 <= response.status < 300:
                    raise OSError("Provider rejected request")
            self.send_response(202)
            self.end_headers()
        except (ValueError, KeyError, TypeError, json.JSONDecodeError):
            self.send_error(400, "Invalid request")
        except (urllib.error.URLError, OSError):
            self.send_error(502, "SMS provider unavailable")


if __name__ == "__main__":
    required = ("SCP_SMS_TOKEN", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM")
    if any(not os.environ.get(key) for key in required):
        raise SystemExit("Configure SCP_SMS_TOKEN and Twilio credentials before starting.")
    if not re.fullmatch(r"AC[0-9a-fA-F]{32}", os.environ["TWILIO_ACCOUNT_SID"]):
        raise SystemExit("Invalid TWILIO_ACCOUNT_SID")
    server = ThreadingHTTPServer(("127.0.0.1", 8091), SmsHandler)
    print("SMS adapter listening on loopback port 8091. Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
