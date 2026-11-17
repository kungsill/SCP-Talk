"""Download the two free sticker packs and write them to web/public/stickers.

Packs (both free to use, credited in web/public/stickers/LICENSES.md):
  noto  Google Noto Emoji Animation, CC BY 4.0 (animated WebP)
  work  Microsoft Fluent Emoji 3D, MIT, with Thai captions drawn by the app

Each sticker gets <id>.webp (what is sent and shown in chat) and <id>-t.webp
(a small still frame for the picker, so opening it stays light on 4G).
Run once when changing the packs:  python tools/stickers/fetch_stickers.py
"""
import io
import json
import os
import sys
import urllib.parse
import urllib.request

from PIL import Image, ImageSequence

OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'web', 'public', 'stickers')
SIZE, THUMB = 160, 96

# (code, Thai label) — label is the accessible name and the chat-list preview.
NOTO = [
    ('1f602', 'ขำน้ำตาไหล'), ('1f923', 'ขำกลิ้ง'), ('1f60a', 'ยิ้มเขิน'), ('1f60d', 'ตาเป็นหัวใจ'),
    ('1f970', 'รักเลย'), ('1f618', 'ส่งจูบ'), ('1f60e', 'เท่'), ('1f973', 'ปาร์ตี้'),
    ('1f917', 'กอด'), ('1fae1', 'รับทราบ'), ('1f914', 'คิดก่อน'), ('1f605', 'แหะๆ'),
    ('1f62d', 'ร้องไห้'), ('1f97a', 'อ้อนวอน'), ('1f631', 'ตกใจ'), ('1f621', 'โกรธ'),
    ('1f92f', 'หัวระเบิด'), ('1f634', 'ง่วง'), ('1f644', 'กลอกตา'), ('1f92d', 'ปิดปากขำ'),
    ('1fae0', 'ละลาย'), ('1f972', 'ยิ้มทั้งน้ำตา'), ('1f44d', 'เยี่ยม'), ('1f44f', 'ปรบมือ'),
    ('1f64f', 'ขอบคุณ'), ('1f4aa', 'สู้ๆ'), ('1f44b', 'สวัสดี'), ('2764_fe0f', 'หัวใจ'),
    ('1f525', 'ไฟลุก'), ('1f389', 'ยินดีด้วย'), ('2705', 'เรียบร้อย'), ('1f4af', 'ร้อยคะแนน'),
    ('2728', 'วิบวับ'), ('1f6a8', 'ด่วน'), ('2615', 'กาแฟ'), ('1f382', 'วันเกิด'),
]

# (id, Fluent folder name, Thai caption)
WORK = [
    ('salute', 'Saluting face', 'รับทราบ'), ('ok', 'Thumbs up', 'โอเค'), ('thanks', 'Folded hands', 'ขอบคุณ'),
    ('fight', 'Flexed biceps', 'สู้ๆ'), ('clap', 'Clapping hands', 'เยี่ยมมาก'), ('heart', 'Red heart', 'ขอบคุณจากใจ'),
    ('onduty', 'Health worker', 'เข้าเวรแล้ว'), ('onmyway', 'Ambulance', 'กำลังไป'), ('hospital', 'Hospital', 'ถึงแล้ว'),
    ('checked', 'Stethoscope', 'ตรวจแล้ว'), ('pill', 'Pill', 'ทานยาด้วยนะ'), ('vaccine', 'Syringe', 'ฉีดแล้ว'),
    ('sick', 'Face with medical mask', 'ไม่สบาย ขอลา'), ('fever', 'Thermometer', 'มีไข้'), ('urgent', 'Police car light', 'ด่วน!'),
    ('remind', 'Alarm clock', 'อย่าลืมนะ'), ('wait', 'Hourglass not done', 'รอสักครู่'), ('done', 'Check mark button', 'เรียบร้อย'),
    ('no', 'Cross mark', 'ไม่ได้'), ('noted', 'Memo', 'รับเรื่องแล้ว'), ('break', 'Hot beverage', 'พักก่อน'),
    ('night', 'Crescent moon', 'เวรดึก'), ('morning', 'Sun', 'อรุณสวัสดิ์'), ('goodnight', 'Sleeping face', 'ราตรีสวัสดิ์'),
    ('congrats', 'Party popper', 'ยินดีด้วย'), ('birthday', 'Birthday cake', 'สุขสันต์วันเกิด'), ('idea', 'Light bulb', 'มีไอเดีย'),
    ('hello', 'Waving hand', 'สวัสดี'), ('lol', 'Face with tears of joy', 'ขำ'), ('tired', 'Loudly crying face', 'เหนื่อย'),
    ('think', 'Thinking face', 'ขอคิดก่อน'), ('yay', 'Raising hands', 'ไชโย'),
]


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={'User-Agent': 'sticker-fetch'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def still(im: Image.Image, size: int) -> Image.Image:
    return im.convert('RGBA').resize((size, size), Image.LANCZOS)


def save_still(im: Image.Image, path: str, size: int) -> None:
    still(im, size).save(path, 'WEBP', quality=82, method=6)


def save_animated(data: bytes, path: str) -> Image.Image:
    im = Image.open(io.BytesIO(data))
    src = [(f.copy(), f.info.get('duration', 40)) for f in ImageSequence.Iterator(im)]
    frames, durs = [], []
    for i in range(0, len(src), 2):  # every other frame: half the size, still smooth
        frames.append(still(src[i][0], SIZE))
        durs.append(sum(d for _, d in src[i:i + 2]))
    frames[0].save(path, 'WEBP', save_all=True, append_images=frames[1:], duration=durs, loop=0, quality=60, method=4)
    return src[0][0]


def fluent_url(folder: str) -> list[str]:
    base = 'https://raw.githubusercontent.com/microsoft/fluentui-emoji/main/assets/' + urllib.parse.quote(folder)
    snake = folder.lower().replace(' ', '_').replace('-', '_')
    return [f'{base}/3D/{snake}_3d.png', f'{base}/Default/3D/{snake}_3d_default.png']


def main() -> int:
    only = set(sys.argv[1:])
    packs = []
    for pack in ('noto', 'work'):
        os.makedirs(os.path.join(OUT, pack), exist_ok=True)
    noto = []
    for code, label in NOTO:
        sid = code.replace('_fe0f', '')
        path = os.path.join(OUT, 'noto', sid + '.webp')
        if not os.path.exists(path) and (not only or 'noto' in only):
            try:
                first = save_animated(get(f'https://fonts.gstatic.com/s/e/notoemoji/latest/{code}/512.webp'), path)
                save_still(first, os.path.join(OUT, 'noto', sid + '-t.webp'), THUMB)
            except Exception as e:  # not every emoji is animated: skip it
                print('skip noto', code, e)
                continue
        if os.path.exists(path):
            noto.append({'id': sid, 'label': label})
    packs.append({'id': 'noto', 'name': 'ขยับได้', 'animated': True, 'credit': 'Noto Emoji Animation © Google, CC BY 4.0', 'stickers': noto})
    work = []
    for sid, folder, caption in WORK:
        path = os.path.join(OUT, 'work', sid + '.webp')
        if not os.path.exists(path):
            for url in fluent_url(folder):
                try:
                    im = Image.open(io.BytesIO(get(url)))
                    save_still(im, path, SIZE)
                    save_still(im, os.path.join(OUT, 'work', sid + '-t.webp'), THUMB)
                    break
                except Exception:
                    continue
            else:
                print('skip work', sid, folder)
                continue
        work.append({'id': sid, 'label': caption, 'caption': caption})
    packs.append({'id': 'work', 'name': 'งาน รพ.', 'animated': False, 'credit': 'Fluent Emoji © Microsoft, MIT', 'stickers': work})
    with open(os.path.join(OUT, 'catalog.json'), 'w', encoding='utf-8') as f:
        json.dump({'version': 1, 'packs': packs}, f, ensure_ascii=False, indent=1)
    total = sum(os.path.getsize(os.path.join(dp, n)) for dp, _, ns in os.walk(OUT) for n in ns)
    print(f'noto {len(noto)}/{len(NOTO)}, work {len(work)}/{len(WORK)}, {total/1e6:.1f} MB')
    return 0


if __name__ == '__main__':
    sys.exit(main())
