"""Check actual WSS/relay and Windows-window publish/stop evidence."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
rows = [json.loads(line) for line in (root / '.local/media/telemetry.jsonl').read_text().splitlines()]
started = max(row['time'] for row in rows if row.get('identity') == 'windows' and row.get('event') == 'screen_started')
stopped = min(row['time'] for row in rows if row.get('identity') == 'windows' and row.get('event') == 'screen_stopped' and row['time'] > started)
video = [row for row in rows if row.get('identity') == 'android' and row.get('event') == 'video_stats' and row.get('source') == 'screenShareVideo' and started <= row['time'] <= stopped and row.get('frames', 0) > 0]
assert len(video) >= 2 and video[-1]['frames'] > video[0]['frames'], 'No increasing decoded screen frames'
unsubscribed = [row for row in rows if row.get('identity') == 'android' and row.get('event') == 'track_unsubscribed' and row.get('source') == 'screenShareVideo' and row['time'] >= stopped]
assert unsubscribed, 'Remote screen track was not removed after stop'
relay = {}
for identity in ('windows', 'android'):
    paths = [row for row in rows if row.get('identity') == identity and row.get('event') == 'ice_path' and row.get('relayOnly') and row.get('candidateType') == 'relay' and row.get('transport') == 'wss']
    relay[identity] = {'verified': bool(paths), 'samples': len(paths)}
    assert paths, f'{identity}: no verified WSS relay path'
    if paths:
        receipt = [row for row in rows if row.get('identity') == identity and row.get('event') == 'data_received' and row.get('relayOnly') and row['time'] >= paths[0]['time']]
        assert receipt, f'{identity}: relay selected without data receipt'
android_start = [row for row in rows if row.get('identity') == 'android' and row.get('event') == 'screen_started']
android_screen = {'verified': False, 'reason': 'Android MediaProjection publish/stop has not yet been observed'}
if android_start:
    start = android_start[-1]['time']
    frames = [row for row in rows if row.get('identity') == 'windows' and row.get('event') == 'video_stats' and row.get('source') == 'screenShareVideo' and row['time'] >= start and row.get('frames', 0) > 0]
    stops = [row for row in rows if row.get('identity') == 'android' and row.get('event') == 'screen_stopped' and row['time'] >= start]
    removed = [row for row in rows if row.get('identity') == 'windows' and row.get('event') == 'track_unsubscribed' and row.get('source') == 'screenShareVideo' and stops and row['time'] >= stops[0]['time']]
    if len(frames) >= 2 and frames[-1]['frames'] > frames[0]['frames']:
        android_screen = {'verified': bool(stops and removed), 'frames_first': frames[0]['frames'], 'frames_last': frames[-1]['frames'], 'stopped_and_remote_track_removed': bool(stops and removed)}
result = {'windows_window_to_android': {'frames_first': video[0]['frames'], 'frames_last': video[-1]['frames'], 'bytes_last': video[-1]['bytes'], 'stopped_and_remote_track_removed': True, 'remote_stop_delay_seconds': unsubscribed[0]['time']-stopped}, 'android_screen_to_windows': android_screen, 'wss_with_turn_udp': relay, 'scope': 'Local network and emulator only. Public CA, TURN/TLS, physical Android audio/video and cross-network acceptance remain unverified.'}
(root / 'docs/phase0-extended-results.json').write_text(json.dumps(result, indent=2)+'\n')
print(json.dumps(result, indent=2))
