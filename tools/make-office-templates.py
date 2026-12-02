"""Blank Word, Excel and PowerPoint files for "เอกสารใหม่" (DocsPage).

    pip install python-docx openpyxl python-pptx
    python tools/make-office-templates.py

Writes web/public/office-templates/blank.{docx,xlsx,pptx}. The page uploads a
copy into Drive and opens it in SCP Office. Thai text uses TH Sarabun New (the
fonts SCP Office ships in office/fonts/); Word starts at 16 pt, A4.
"""
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from openpyxl import Workbook
from openpyxl.styles import Font
from pptx import Presentation
from pptx.util import Inches

FONT = "TH Sarabun New"
OUT = Path(__file__).resolve().parent.parent / "web" / "public" / "office-templates"


def word(path: Path) -> None:
    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Cm(21), Cm(29.7)
    sec.left_margin, sec.right_margin = Cm(3), Cm(2)
    sec.top_margin, sec.bottom_margin = Cm(2.5), Cm(2)
    normal = doc.styles["Normal"]
    normal.font.name = FONT
    normal.font.size = Pt(16)
    fonts = normal.element.get_or_add_rPr().get_or_add_rFonts()
    for attr in ("w:ascii", "w:hAnsi", "w:cs", "w:eastAsia"):
        fonts.set(qn(attr), FONT)
    normal.element.get_or_add_rPr().append(normal.element.makeelement(qn("w:szCs"), {qn("w:val"): "32"}))
    doc.core_properties.author = ""
    doc.core_properties.title = ""
    doc.save(path)


def excel(path: Path) -> None:
    wb = Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws["A1"].font = Font(name=FONT, size=14)
    wb.properties.creator = ""
    wb.save(path)


def powerpoint(path: Path) -> None:
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)  # 16:9
    slide = prs.slides.add_slide(prs.slide_layouts[0])  # title slide
    for shape in slide.placeholders:
        shape.text_frame.text = ""
    prs.core_properties.author = ""
    prs.core_properties.title = ""
    prs.save(path)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    word(OUT / "blank.docx")
    excel(OUT / "blank.xlsx")
    powerpoint(OUT / "blank.pptx")
    for f in sorted(OUT.iterdir()):
        print(f.name, f.stat().st_size)
