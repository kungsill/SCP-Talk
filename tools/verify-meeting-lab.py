"""Check local spike evidence without reading tokens or user accounts."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
rows = [json.loads(line) for line in (root / '.local/media/telemetry.jsonl').read_text().splitlines()]
summary = {}
for identity in ('windows', 'android'):
    selected = [row for row in rows if row.get('identity') == identity]
    start = max(i for i, row in enumerate(selected) if row.get('event') == 'connected')
    selected = selected[start:]
    data = [row for row in selected if row.get('event') == 'data_received']
    video = [row for row in selected if row.get('event') == 'video_stats' and row.get('frames', 0) > 0]
    assert len(data) >= 2, f'{identity}: no sustained data receipt'
    assert len(video) >= 2 and video[-1]['frames'] > video[0]['frames'], f'{identity}: no increasing decoded video frames'
    summary[identity] = {'data_received': max(row['received'] for row in data),
                         'video_frames_first': video[0]['frames'], 'video_frames_last': video[-1]['frames'],
                         'video_bytes_last': video[-1]['bytes'], 'video_interval_seconds': video[-1]['time']-video[0]['time']}
summary['scope'] = 'Windows + Android emulator; synthetic video, bidirectional data. No real microphone/camera, screen publication, TLS or TURN acceptance.'
output = root / 'docs/phase0-lab-results.json'
output.write_text(json.dumps(summary, indent=2)+'\n', encoding='utf-8')
print(json.dumps(summary, indent=2))
