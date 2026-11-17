"""Write the private config for the demo instance (ignored .local/demo).

The demo has its own database and files, made-up staff only, and listens on
the LAN so phones and computers on the same Wi-Fi can try it. It uses the
running Meeting Lab LiveKit server (key local-spike) for calls and meetings.
Usage: python tools/demo_env.py [--port 8095]   (prints the LAN address)
"""
import secrets
import socket
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / '.local/demo'


def lan_ip() -> str:
    """The address other devices on this network reach us at (sends no packet)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(('192.0.2.1', 9))  # TEST-NET address: only picks the outgoing interface
            return s.getsockname()[0]
        except OSError:
            return '127.0.0.1'


def main():
    port = sys.argv[sys.argv.index('--port') + 1] if '--port' in sys.argv else '8095'
    # --seeding: this computer only, sign-up open, while the made-up accounts are created.
    seeding = '--seeding' in sys.argv
    lab = (ROOT / '.local/media/server.yaml').read_text()
    lk_secret = lab.split('  local-spike: ', 1)[1].strip()
    DEMO.mkdir(parents=True, exist_ok=True)
    env = DEMO / '.env'
    jwt = secrets.token_urlsafe(48)
    if env.exists():  # keep sessions valid across restarts
        for line in env.read_text().splitlines():
            if line.startswith('SCP_JWT_SECRET='):
                jwt = line.split('=', 1)[1]
    ip = lan_ip()
    env.write_text('\n'.join([
        f'SCP_ADDR={"127.0.0.1" if seeding else "0.0.0.0"}:{port}',
        f'SCP_JWT_SECRET={jwt}',
        'SCP_DB_DRIVER=sqlite',
        f'SCP_DATABASE_URL={(DEMO / "demo.db").as_posix()}',
        f'SCP_STORAGE_DIR={(DEMO / "files").as_posix()}',
        f'SCP_APP_DIR={(DEMO / "app").as_posix()}',  # the Android app, downloadable from the demo
        # Demo accounts only: nobody signs up without an invite code (the demo may be on the internet).
        f'SCP_REGISTRATION_MODE={"open" if seeding else "invite"}',
        # No SCP_PUBLIC_URL: it must be https off localhost; links then use the address each device opened.
        f'SCP_WEB_DIR={(ROOT / "web/dist").as_posix()}',
        f'SCP_OFFICE_DIR={(ROOT / ".local/office").as_posix()}',  # SCP Office web apps (tools/build-office.ps1)
        'SCP_LIVEKIT_URL=ws://127.0.0.1:17880',
        'SCP_LIVEKIT_KEY=local-spike',
        f'SCP_LIVEKIT_SECRET={lk_secret}',
        '',
    ]), encoding='utf-8')
    print(f'http://{ip}:{port}')


if __name__ == '__main__':
    main()
