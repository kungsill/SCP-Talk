"""Synthesize the Thai narration (narration.json) into out/voice/s01.mp3 ... with edge-tts.

edge-tts sends each line of the script to Microsoft's online speech service; the script is
public promo text only. Needs: python -m pip install --user edge-tts
Usage: python make-voice.py
"""
import asyncio
import json
from pathlib import Path

import edge_tts

HERE = Path(__file__).resolve().parent
OUT = HERE / 'out' / 'voice'


async def main():
    n = json.loads((HERE / 'narration.json').read_text(encoding='utf-8'))
    OUT.mkdir(parents=True, exist_ok=True)
    for i, scene in enumerate(n['scenes'], 1):
        path = OUT / f's{i:02d}.mp3'
        await edge_tts.Communicate(scene['say'], n['voice'], rate=n.get('rate', '+0%')).save(str(path))
        print(path.name)


asyncio.run(main())
