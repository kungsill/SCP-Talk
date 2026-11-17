"""Write a private dev config for the web-first stack (ignored .local/webdev).

Uses a separate SQLite database so tests never touch accounts in server/data,
and the running Meeting Lab LiveKit server (key local-spike) for media.
Usage: python tools/web_dev_env.py [--port 8088]
"""
import secrets
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEV = ROOT / '.local/webdev'


def main():
    port = sys.argv[sys.argv.index('--port') + 1] if '--port' in sys.argv else '8088'
    lab = (ROOT / '.local/media/server.yaml').read_text()
    lk_secret = lab.split('  local-spike: ', 1)[1].strip()
    DEV.mkdir(parents=True, exist_ok=True)
    env = DEV / '.env'
    jwt = secrets.token_urlsafe(48)
    if env.exists():  # keep sessions valid across restarts
        for line in env.read_text().splitlines():
            if line.startswith('SCP_JWT_SECRET='):
                jwt = line.split('=', 1)[1]
    env.write_text('\n'.join([
        f'SCP_ADDR=127.0.0.1:{port}',
        f'SCP_JWT_SECRET={jwt}',
        'SCP_DB_DRIVER=sqlite',
        f'SCP_DATABASE_URL={(DEV / "scptalk-web.db").as_posix()}',
        f'SCP_STORAGE_DIR={(DEV / "files").as_posix()}',
        'SCP_REGISTRATION_MODE=open',
        f'SCP_PUBLIC_URL=http://localhost:{port}',
        f'SCP_WEB_DIR={(ROOT / "web/dist").as_posix()}',
        f'SCP_OFFICE_DIR={(ROOT / ".local/office").as_posix()}',  # SCP Office web apps (tools/build-office.ps1)
        'SCP_LIVEKIT_URL=ws://127.0.0.1:17880',
        'SCP_LIVEKIT_KEY=local-spike',
        f'SCP_LIVEKIT_SECRET={lk_secret}',
        '',
    ]), encoding='utf-8')
    print(f'Wrote {env.relative_to(ROOT)} (secrets not printed); open http://localhost:{port}/')


if __name__ == '__main__':
    main()
