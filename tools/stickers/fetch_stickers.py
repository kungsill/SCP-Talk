"""Download the free sticker packs and write them to web/public/stickers.

Packs (free to use, credited in web/public/stickers/LICENSES.md):
  noto, face, hands, things  Google Noto Emoji Animation, CC BY 4.0 (animated WebP)
  work                       Microsoft Fluent Emoji 3D, MIT, with Thai captions drawn by the app

Each sticker gets <id>.webp (what is sent and shown in chat) and <id>-t.webp
(a small still frame for the picker, so opening it stays light on 4G).
Files already downloaded are kept. Ids already sent in chats must never be
renamed or removed.
Run when changing the packs:  python tools/stickers/fetch_stickers.py
"""
import io
import json
import os
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageSequence

OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'web', 'public', 'stickers')
SIZE, THUMB = 160, 96

# Animated packs: (pack id, name, [(Noto code, Thai label)]). The label is the
# accessible name and the tooltip.
NOTO_PACKS = [
    ('noto', 'ขยับได้', [
        ('1f602', 'ขำน้ำตาไหล'), ('1f923', 'ขำกลิ้ง'), ('1f60a', 'ยิ้มเขิน'), ('1f60d', 'ตาเป็นหัวใจ'),
        ('1f970', 'รักเลย'), ('1f618', 'ส่งจูบ'), ('1f60e', 'เท่'), ('1f973', 'ปาร์ตี้'),
        ('1f917', 'กอด'), ('1fae1', 'รับทราบ'), ('1f914', 'คิดก่อน'), ('1f605', 'แหะๆ'),
        ('1f62d', 'ร้องไห้'), ('1f97a', 'อ้อนวอน'), ('1f631', 'ตกใจ'), ('1f621', 'โกรธ'),
        ('1f92f', 'หัวระเบิด'), ('1f634', 'ง่วง'), ('1f644', 'กลอกตา'), ('1f92d', 'ปิดปากขำ'),
        ('1fae0', 'ละลาย'), ('1f972', 'ยิ้มทั้งน้ำตา'), ('1f44d', 'เยี่ยม'), ('1f44f', 'ปรบมือ'),
        ('1f64f', 'ขอบคุณ'), ('1f4aa', 'สู้ๆ'), ('1f44b', 'สวัสดี'), ('2764_fe0f', 'หัวใจ'),
        ('1f525', 'ไฟลุก'), ('1f389', 'ยินดีด้วย'), ('2705', 'เรียบร้อย'), ('1f4af', 'ร้อยคะแนน'),
        ('2728', 'วิบวับ'), ('1f6a8', 'ด่วน'), ('2615', 'กาแฟ'), ('1f382', 'วันเกิด'),
    ]),
    ('face', 'หน้าตา', [
        ('1f600', 'ยิ้มกว้าง'), ('1f604', 'ยิ้มตาหยี'), ('1f601', 'ยิ้มแฉ่ง'), ('1f606', 'หัวเราะ'),
        ('1f609', 'ขยิบตา'), ('1f607', 'คนดี'), ('1f929', 'ตาเป็นดาว'), ('1f60b', 'อร่อย'),
        ('1f61c', 'แลบลิ้น'), ('1f92a', 'บ้าบอ'), ('1f911', 'ตาเป็นเงิน'), ('1f92b', 'ชู่ว'),
        ('1f910', 'รูดซิปปาก'), ('1f928', 'สงสัย'), ('1f610', 'เฉยๆ'), ('1f611', 'หน้านิ่ง'),
        ('1f636', 'พูดไม่ออก'), ('1f60f', 'ยิ้มมุมปาก'), ('1f612', 'เซ็ง'), ('1f62c', 'แหยะ'),
        ('1f60c', 'โล่งใจ'), ('1f614', 'เศร้าซึม'), ('1f62a', 'ง่วงงุน'), ('1f924', 'น้ำลายไหล'),
        ('1f637', 'ใส่หน้ากาก'), ('1f912', 'ไม่สบาย'), ('1f915', 'บาดเจ็บ'), ('1f922', 'คลื่นไส้'),
        ('1f975', 'ร้อน'), ('1f976', 'หนาว'), ('1f974', 'มึนๆ'), ('1f635', 'เวียนหัว'),
        ('1f920', 'คาวบอย'), ('1f978', 'ปลอมตัว'), ('1f913', 'เนิร์ด'), ('1f9d0', 'พินิจ'),
        ('1f615', 'งง'), ('1f61f', 'กังวล'), ('1f62e', 'อ้าปากค้าง'), ('1f633', 'หน้าแดง'),
        ('1f979', 'กลั้นน้ำตา'), ('1f628', 'กลัว'), ('1f630', 'เหงื่อตก'), ('1f622', 'น้ำตาซึม'),
        ('1f62b', 'เหนื่อยมาก'), ('1f971', 'หาว'), ('1f624', 'ฮึดฮัด'), ('1f92c', 'ด่า'),
        ('1f608', 'แผนร้าย'), ('1f47b', 'ผี'), ('1f480', 'ตายแล้ว'), ('1f921', 'ตัวตลก'),
    ]),
    ('hands', 'ท่าทางและหัวใจ', [
        ('1f44c', 'โอเค'), ('270c_fe0f', 'ชูสองนิ้ว'), ('1f91e', 'ขอให้โชคดี'), ('1f919', 'โทรมานะ'),
        ('1f44a', 'ชนหมัด'), ('1f64c', 'ไชโย'), ('1f450', 'เปิดใจ'), ('1f932', 'ขอร้อง'),
        ('1f91d', 'จับมือ'), ('1faf6', 'มือหัวใจ'), ('1f485', 'ชิลๆ'), ('1f440', 'จ้องมอง'),
        ('1f496', 'หัวใจวิบวับ'), ('1f495', 'รักกัน'), ('1f494', 'อกหัก'), ('2764_fe0f_200d_1f525', 'หัวใจลุกเป็นไฟ'),
        ('1f49d', 'มอบหัวใจ'), ('1f48b', 'จุ๊บ'), ('1f4a5', 'ตูม'), ('1f4ab', 'มึนหัว'),
        ('1f4a8', 'วิ่งไวมาก'), ('1f4a6', 'เหงื่อ'), ('1f4a4', 'หลับ'), ('1f4a9', 'อึ'),
        ('1f916', 'หุ่นยนต์'), ('1f47d', 'เอเลี่ยน'), ('1f44e', 'ไม่เอา'),
    ]),
    ('things', 'สัตว์และสิ่งของ', [
        ('1f415', 'น้องหมา'), ('1f408', 'น้องแมว'), ('1f437', 'หมูน้อย'), ('1f981', 'สิงโต'),
        ('1f984', 'ยูนิคอร์น'), ('1f40c', 'ช้าแต่ชัวร์'), ('1f422', 'เต่า'), ('1f419', 'ปลาหมึก'),
        ('1f98b', 'ผีเสื้อ'), ('1f41d', 'ผึ้งขยัน'), ('1f427', 'เพนกวิน'), ('1f423', 'ลูกเจี๊ยบ'),
        ('1f996', 'ไดโนเสาร์'), ('1f433', 'วาฬ'), ('1f42c', 'โลมา'), ('1f339', 'กุหลาบ'),
        ('1f33b', 'ทานตะวัน'), ('1f308', 'สายรุ้ง'), ('2600_fe0f', 'แดดจ้า'), ('26a1', 'สายฟ้า'),
        ('2744_fe0f', 'หิมะ'), ('1f381', 'ของขวัญ'), ('1f388', 'ลูกโป่ง'), ('1f38a', 'ฉลอง'),
        ('1f3c6', 'ถ้วยรางวัล'), ('1f947', 'ที่หนึ่ง'), ('1f680', 'พุ่งทะยาน'), ('23f0', 'นาฬิกาปลุก'),
        ('1f37f', 'ป๊อปคอร์น'), ('1f355', 'พิซซ่า'), ('1f4b8', 'เงินบิน'), ('1f4f8', 'ถ่ายรูป'),
    ]),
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


def save_animated(data: bytes, path: str) -> None:
    im = Image.open(io.BytesIO(data))
    src = [(f.copy(), f.info.get('duration', 40)) for f in ImageSequence.Iterator(im)]
    frames, durs = [], []
    for i in range(0, len(src), 2):  # every other frame: half the size, still smooth
        frames.append(still(src[i][0], SIZE))
        durs.append(sum(d for _, d in src[i:i + 2]))
    frames[0].save(path, 'WEBP', save_all=True, append_images=frames[1:], duration=durs, loop=0, quality=60, method=4)


def fluent_url(folder: str) -> list[str]:
    base = 'https://raw.githubusercontent.com/microsoft/fluentui-emoji/main/assets/' + urllib.parse.quote(folder)
    snake = folder.lower().replace(' ', '_').replace('-', '_')
    return [f'{base}/3D/{snake}_3d.png', f'{base}/Default/3D/{snake}_3d_default.png']


def fetch_noto(pack: str, code: str) -> str | None:
    sid = code.replace('_fe0f', '').replace('_200d_', '-')
    path = os.path.join(OUT, pack, sid + '.webp')
    thumb = os.path.join(OUT, pack, sid + '-t.webp')
    base = f'https://fonts.gstatic.com/s/e/notoemoji/latest/{code}'
    try:
        if not os.path.exists(path):
            save_animated(get(base + '/512.webp'), path)
        if not os.path.exists(thumb):
            # The still emoji, not the animation's first frame (often mid-motion).
            save_still(Image.open(io.BytesIO(get(base + '/512.png'))), thumb, THUMB)
    except Exception as e:  # not every emoji is animated: skip it
        print('skip', pack, code, e)
        return None
    return sid


def fetch_work(sid: str, folder: str) -> bool:
    path = os.path.join(OUT, 'work', sid + '.webp')
    if os.path.exists(path):
        return True
    for url in fluent_url(folder):
        try:
            im = Image.open(io.BytesIO(get(url)))
            save_still(im, path, SIZE)
            save_still(im, os.path.join(OUT, 'work', sid + '-t.webp'), THUMB)
            return True
        except Exception:
            continue
    print('skip work', sid, folder)
    return False


def main() -> int:
    for pack, _, _ in NOTO_PACKS:
        os.makedirs(os.path.join(OUT, pack), exist_ok=True)
    os.makedirs(os.path.join(OUT, 'work'), exist_ok=True)
    packs = []
    with ThreadPoolExecutor(6) as pool:
        for pack, name, items in NOTO_PACKS:
            ids = list(pool.map(lambda it, pack=pack: fetch_noto(pack, it[0]), items))
            stickers = [{'id': sid, 'label': label} for sid, (_, label) in zip(ids, items) if sid]
            packs.append({'id': pack, 'name': name, 'animated': True, 'credit': 'Noto Emoji Animation © Google, CC BY 4.0', 'stickers': stickers})
            print(f'{pack} {len(stickers)}/{len(items)}')
    work = [{'id': sid, 'label': caption, 'caption': caption} for sid, folder, caption in WORK if fetch_work(sid, folder)]
    # The captioned work pack comes second, right after the first animated pack.
    packs.insert(1, {'id': 'work', 'name': 'งาน รพ.', 'animated': False, 'credit': 'Fluent Emoji © Microsoft, MIT', 'stickers': work})
    with open(os.path.join(OUT, 'catalog.json'), 'w', encoding='utf-8') as f:
        json.dump({'version': 1, 'packs': packs}, f, ensure_ascii=False, indent=1)
    total = sum(os.path.getsize(os.path.join(dp, n)) for dp, _, ns in os.walk(OUT) for n in ns)
    print(f'{sum(len(p["stickers"]) for p in packs)} stickers, {total / 1e6:.1f} MB')
    return 0


if __name__ == '__main__':
    sys.exit(main())
