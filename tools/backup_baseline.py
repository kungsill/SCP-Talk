"""Create an online SQLite backup and private filesystem snapshot, without logging records/secrets."""
import hashlib
import json
import pathlib
import shutil
import sqlite3
import os
import subprocess
from datetime import datetime, timedelta, timezone
from contextlib import closing

ROOT = pathlib.Path(__file__).resolve().parent.parent


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    stamp = datetime.now(timezone(timedelta(hours=7))).strftime("%Y%m%d-%H%M%S")
    target = ROOT / ".local" / "backups" / ("phase0-" + stamp)
    target.mkdir(parents=True, exist_ok=False)
    if os.name == 'nt':
        user = subprocess.check_output(['whoami'], text=True).strip()
        # Apply inheritable rights to the new directory before creating files.
        # Do not apply inheritance-only directory ACEs to individual files.
        subprocess.run(['icacls', str(target), '/inheritance:r', '/grant:r', user+':(OI)(CI)F', 'SYSTEM:(OI)(CI)F', '/Q'], check=True, stdout=subprocess.DEVNULL)
    # This directory is ignored by Git and may contain encrypted auth material.
    config = ROOT / "server" / ".env.local"
    values = {}
    if config.exists():
        for line in config.read_text(encoding="utf-8-sig").splitlines():
            key, sep, value = line.partition("=")
            if sep and not key.lstrip().startswith("#"):
                values[key.strip()] = value.strip().strip("\"'")
    if values.get("SCP_DB_DRIVER", "sqlite") != "sqlite":
        raise RuntimeError("Use a PostgreSQL-aware backup for this configuration")
    server = ROOT / "server"
    source_db = pathlib.Path(values.get("SCP_DATABASE_URL", "./data/scptalk.db"))
    if not source_db.is_absolute():
        source_db = server / source_db
    source_storage = pathlib.Path(values.get("SCP_STORAGE_DIR", "./data/files"))
    if not source_storage.is_absolute():
        source_storage = server / source_storage
    copied_db = target / "data" / "scptalk.db"
    copied_db.parent.mkdir()
    with closing(sqlite3.connect(source_db.resolve().as_uri() + "?mode=ro", uri=True)) as src:
        with closing(sqlite3.connect(copied_db)) as dst:
            src.backup(dst)
            integrity = dst.execute("PRAGMA integrity_check").fetchone()[0]
            tables = [row[0] for row in dst.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
            counts = {name: dst.execute('SELECT count(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0] for name in tables}
    if integrity != "ok":
        raise RuntimeError("Backup integrity check did not pass")
    if source_storage.exists():
        shutil.copytree(source_storage, target / "data" / "files")
    if config.exists():
        shutil.copy2(config, target / ".env.local")
    snapshots = target / "artifacts"
    snapshots.mkdir()
    for name in ("SCP-Talk-Windows.zip", "SCP-Talk-Android-debug.apk", "SCP-Talk-Server.zip", "SHA256SUMS.txt"):
        source = ROOT / "dist" / name
        if source.exists():
            shutil.copy2(source, snapshots / name)
    manifest = {
        "createdAt": datetime.now(timezone(timedelta(hours=7))).isoformat(),
        "sqliteIntegrity": integrity,
        "tableCounts": counts,
        "scope": "workspace server configured by server/.env.local; Android app data is not modified",
        "files": {str(p.relative_to(target)): digest(p) for p in target.rglob("*") if p.is_file()},
    }
    (target / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps({"backup": str(target.relative_to(ROOT)), "integrity": integrity, "tables": len(tables), "users": counts.get("users"), "artifacts": len(list(snapshots.iterdir()))}))


if __name__ == "__main__":
    main()
