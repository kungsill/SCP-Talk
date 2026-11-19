"""Split manual.html (the full source) into the two manuals kept in the knowledge base:

  manual-staff.html  คู่มือการใช้งาน SCP Talk (everyone)
  manual-hrd.html    คู่มือสำหรับงาน HRD และผู้ดูแล (admins only)

Then print each to PDF:  node print.mjs
"""
import re
from pathlib import Path

here = Path(__file__).parent
src = (here / 'manual.html').read_text(encoding='utf-8')

COVER, TOC, P1, P2 = (f'<!-- ======================= {k} ======================= -->' for k in ('COVER', 'CONTENTS', 'PART 1', 'PART 2'))
FAQ = re.search(r'<section class="new">\s*<h2><span class="n">\d+</span>คำถามที่พบบ่อย', src).start()
head = src[: src.index(COVER)]
part1 = src[src.index(P1) + len(P1): src.index(P2)]
part2 = src[src.index(P2) + len(P2): FAQ]
faq = src[FAQ: src.index('</body>')]
part1 = re.sub(r'<div class="part">.*?</div>\s*', '', part1, count=1)
part2 = re.sub(r'<div class="part">.*?</div>\s*', '', part2, count=1)


def renumber(body: str) -> tuple[str, list[str]]:
    """Number the sections 1, 2, 3... and return their titles for the contents."""
    titles: list[str] = []

    def one(m: re.Match) -> str:
        titles.append(m.group(2).strip())
        return f'{m.group(1)}{len(titles)}</span>{m.group(2)}'

    return re.sub(r'(<h2><span class="n">)\d+</span>([^<]*)', one, body), titles


def page(title: str, sub: str, scope: str, extra_meta: str, body: str, nav: str) -> str:
    body, titles = renumber(body)
    toc = ''.join(f'    <li><span>{i}</span>{t}</li>\n' for i, t in enumerate(titles, 1))
    return (
        head.replace('<title>คู่มือการใช้งาน SCP Talk</title>', f'<title>{title}</title>')
        + f'''<div class="cover">
  <div class="band"></div>
  <div class="org">โรงพยาบาลสีชมพู</div>
  <h1>{title}</h1>
  <div class="sub">{sub}</div>
  <div class="meta">
    <div><b>เข้าใช้งาน:</b> https://talk.kpsnana.com (มือถือหรือคอมพิวเตอร์)</div>
    <div><b>ฉบับ:</b> 19 พฤศจิกายน 2569</div>
    {extra_meta}
    <div><b>ติดปัญหา:</b> ติดต่องาน HRD หรือผู้ดูแลระบบของโรงพยาบาล</div>
  </div>
  <div class="who"><div style="width:auto"><b>คู่มือนี้ครอบคลุม</b>{scope}</div></div>
</div>

<div class="toc">
  <h2>สารบัญ</h2>
  <ol>
{toc}  </ol>
{nav}
  <p class="note" style="margin-top:6mm">ชื่อบุคคลและข้อมูลในภาพประกอบทั้งหมดเป็นข้อมูลตัวอย่าง หน้าจอจริงอาจต่างเล็กน้อยตามขนาดจอและสิทธิ์ของแต่ละคน</p>
</div>
'''
        + body
        + '\n</body>\n</html>\n'
    )


NAV = '''  <div class="nav-box">
    <div><b>บนมือถือ</b>เมนูอยู่แถบล่าง 5 ปุ่ม: <span class="k">แชต</span> <span class="k">เอกสาร</span> <span class="k">พื้นที่ทำงาน</span> <span class="k">รายชื่อ</span> <span class="k">ฉัน</span><br>ลงเวลา ประกาศ การประชุม อยู่ใน <span class="k">พื้นที่ทำงาน</span> · คลังความรู้อยู่ใน <span class="k">เอกสาร</span></div>
    <div><b>บนคอมพิวเตอร์</b>เมนูอยู่ด้านซ้าย แบ่งเป็น สื่อสาร · งานสำนักงาน · เอกสารและความรู้ · จัดการ<br>เมนู "จัดการ" จะเห็นเฉพาะผู้ที่มีสิทธิ์</div>
  </div>'''

(here / 'manual-staff.html').write_text(page(
    'คู่มือการใช้งาน SCP Talk',
    'สำหรับเจ้าหน้าที่ทุกคน · แชต · ลงเวลา · ประกาศ · คลังความรู้',
    'เข้าสู่ระบบครั้งแรก การแชต ส่งรูปและไฟล์ ข้อความเสียง ลงเวลาเข้า-ออกงาน อ่านประกาศ ตั้งค่าบัญชี และการหาคู่มือในคลังความรู้',
    '',
    part1 + faq,
    NAV,
), encoding='utf-8', newline='\n')

(here / 'manual-hrd.html').write_text(page(
    'คู่มือสำหรับงาน HRD และผู้ดูแล',
    'SCP Talk · สมาชิก · ลงเวลา · ประกาศ · สถิติ · การประชุม · คลังความรู้',
    'จัดการสมาชิกและ BACKoffice ID รายงานลงเวลา ตั้งค่าเวลาทำงาน วันหยุด พื้นที่ลงเวลา สร้างประกาศ สถิติ ลิงก์ประชุมสำหรับแขก และการกำหนดสิทธิ์คลังความรู้',
    '<div><b>คู่มือเจ้าหน้าที่ทั่วไป:</b> คลังความรู้ › คู่มือการใช้งาน SCP Talk</div>',
    part2,
    NAV,
), encoding='utf-8', newline='\n')
print('wrote manual-staff.html and manual-hrd.html')
