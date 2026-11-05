"""Read/hash and restore a snapshot to a temporary DB, leaving live data alone."""
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from contextlib import closing

root = Path(__file__).resolve().parents[1]
backup = (Path(sys.argv[1]) if len(sys.argv) > 1 else root / '.local/backups/phase0-20261104-200855').resolve()
manifest = json.loads((backup / 'manifest.json').read_text())
for name, expected in manifest['files'].items():
    file = (backup / name).resolve()
    assert backup in file.parents, 'Manifest path outside backup'
    digest = hashlib.sha256()
    with file.open('rb') as stream:
        while chunk := stream.read(1024*1024):
            digest.update(chunk)
    assert digest.hexdigest() == expected, 'Snapshot file hash mismatch'
with tempfile.TemporaryDirectory(prefix='scptalk-restore-check-') as temporary:
    with closing(sqlite3.connect((backup / 'data/scptalk.db').as_uri()+'?mode=ro', uri=True)) as source:
        with closing(sqlite3.connect(str(Path(temporary) / 'restored.db'))) as restored:
            source.backup(restored)
            assert restored.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
            for name, expected in manifest['tableCounts'].items():
                actual = restored.execute('SELECT count(*) FROM "'+name.replace('"', '""')+'"').fetchone()[0]
                assert actual == expected, 'Restored table count mismatch'
result = {'snapshot_files_verified': len(manifest['files']), 'restored_tables_verified': len(manifest['tableCounts']), 'restored_integrity': 'ok', 'scope': 'Temporary restore only; live database untouched'}
(root / 'docs/phase0-backup-results.json').write_text(json.dumps(result, indent=2)+'\n')
print(json.dumps(result))
