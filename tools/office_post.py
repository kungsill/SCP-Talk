"""Prepare a trunk-built SCP Office web app for serving inside SCP Talk.

- Moves trunk's inline start-up script into boot.js (SCP Talk's CSP allows no
  inline scripts) and loads the SCP Talk bridge (tools/office/scp-office.js) first.
- Writes gzip copies of the .wasm and .js files (the server sends them to
  browsers that accept gzip: about a third of the size).

Usage: python tools/office_post.py <built app folder>   e.g. .local/office/word
"""
import gzip
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / 'tools/office/scp-office.js'


# Thai fonts for documents (SIPA national fonts and Noto Sans Thai, OFL), copied
# from the SCP Office kit into <office>/fonts/ under plain ASCII names.
FONTS = {
    'Font/THSarabunNew.ttf': 'THSarabunNew.ttf',
    'Font/THSarabunNew Bold.ttf': 'THSarabunNew-Bold.ttf',
    'Font/THSarabunNew Italic.ttf': 'THSarabunNew-Italic.ttf',
    'Font/THSarabunNew BoldItalic.ttf': 'THSarabunNew-BoldItalic.ttf',
    'Font/THSarabun.ttf': 'THSarabunPSK.ttf',
    'Font/THSarabun Bold.ttf': 'THSarabunPSK-Bold.ttf',
    'Font/THSarabun Italic.ttf': 'THSarabunPSK-Italic.ttf',
    'Font/THSarabun BoldItalic.ttf': 'THSarabunPSK-BoldItalic.ttf',
    'Font/THSarabunIT๙.ttf': 'THSarabunIT9.ttf',
    'Font/THSarabunIT๙ Bold.ttf': 'THSarabunIT9-Bold.ttf',
    'Font/THSarabunIT๙ Italic.ttf': 'THSarabunIT9-Italic.ttf',
    'Font/THSarabunIT๙ BoldItalic.ttf': 'THSarabunIT9-BoldItalic.ttf',
    'scp-fonts/fonts/noto-sans-thai/NotoSansThai.ttf': 'NotoSansThai.ttf',
}

BOOT_HEAD = "import { prepared } from './scp-office.js';\nawait prepared;\n"


def copy_fonts(kit: Path, out: Path):
    out.mkdir(parents=True, exist_ok=True)
    names = []
    for src, name in FONTS.items():
        f = kit / src
        if f.exists():
            shutil.copyfile(f, out / name)
            names.append(name)
        else:
            print(f'font missing, skipped: {f}')
    (out / 'list.json').write_text(json.dumps(names), encoding='utf-8')
    print(f'fonts: {len(names)}')


def main():
    if sys.argv[1] == '--fonts':  # office_post.py --fonts <SCP Office kit> <office out dir>
        copy_fonts(Path(sys.argv[2]), Path(sys.argv[3]) / 'fonts')
        return
    app = Path(sys.argv[1]).resolve()
    index = app / 'index.html'
    html = index.read_text(encoding='utf-8')
    m = re.search(r'<script type="module">(.*?)</script>', html, re.S)
    if m:
        body = m.group(1).strip() + '\n'
        html = html[: m.start()] + '<script type="module" src="./boot.js"></script>' + html[m.end():]
    elif 'src="./boot.js"' in html:  # run again on a prepared app: refresh boot.js only
        body = ''.join(l for l in (app / 'boot.js').read_text(encoding='utf-8').splitlines(True) if 'scp-office.js' not in l and l.strip() != 'await prepared;')
    else:
        raise SystemExit(f'{index}: no start-up script found')
    (app / 'boot.js').write_text(BOOT_HEAD + body, encoding='utf-8')
    html = html.replace('<html lang="en">', '<html lang="th">', 1)
    index.write_text(html, encoding='utf-8')
    shutil.copyfile(BRIDGE, app / 'scp-office.js')
    for f in list(app.glob('*.wasm')) + list(app.glob('*.js')):
        with f.open('rb') as src, gzip.open(f.with_name(f.name + '.gz'), 'wb', compresslevel=9) as dst:
            shutil.copyfileobj(src, dst)
    for old in app.glob('*.gz'):  # drop copies of files from an earlier build
        if not old.with_suffix('').exists():
            old.unlink()
    print(f'{app.name}: ready')


if __name__ == '__main__':
    main()
