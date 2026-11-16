"""Read HR's staff workbook and print the minimal SCP Talk staff rows as JSON.

    python -I tools/staff_from_xlsx.py INFOMATION_PERSON.xlsx | scptalk-server import-staff ORG

Only people whose สถานะปัจจุบัน is ทำงานปกติ are included, and only these
fields leave the workbook: national ID, คำนำหน้า, ชื่อ, นามสกุล, ตำแหน่ง,
หน่วยงาน, ฝ่าย/แผนก, กลุ่มภารกิจ, เบอร์โทรศัพท์, อีเมล. Salary, bank,
address, birthdate and the rest are never read.

The JSON is ASCII-only (Thai is \\u-escaped) so any shell pipe carries it
intact. Nothing personal is written to stderr: only counts.
"""
import json
import sys

import openpyxl

COLUMNS = {
    "nationalId": "เลขบัตรประชาชน",
    "prefix": "คำนำหน้า (ภาษาไทย)",
    "firstName": "ชื่อ (ภาษาไทย)",
    "lastName": "นามสกุล (ภาษาไทย)",
    "phone": "เบอร์โทรศัพท์",
    "email": "อีเมล",
    "position": "ตำแหน่ง",
    "unit": "หน่วยงาน",
    "division": "ฝ่าย/แผนก",
    "mission": "กลุ่มภารกิจ",
}
STATUS = "สถานะปัจจุบัน"
ACTIVE = "ทำงานปกติ"


def text(v, field=""):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    s = str(v).strip()
    if field == "phone" and isinstance(v, int) and len(s) == 9:
        s = "0" + s  # Excel dropped the leading zero
    return s


def read(path):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.active
    rows = ws.iter_rows(values_only=True)
    header = None
    for r in rows:
        names = [text(v) for v in r]
        if COLUMNS["firstName"] in names and STATUS in names:
            header = names
            break
    if header is None:
        raise SystemExit("header row not found (expected columns like %r)" % COLUMNS["firstName"])
    missing = [h for h in list(COLUMNS.values()) + [STATUS] if h not in header]
    if missing:
        raise SystemExit("missing columns: %s" % ", ".join(missing))
    # The first match wins: later columns reuse names (e.g. a second address block).
    idx = {k: header.index(h) for k, h in COLUMNS.items()}
    status = header.index(STATUS)
    out, total = [], 0
    for r in rows:
        if not any(v is not None for v in r):
            continue
        total += 1
        if text(r[status]) != ACTIVE:
            continue
        out.append({k: text(r[i], k) for k, i in idx.items()})
    return out, total


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: staff_from_xlsx.py WORKBOOK.xlsx")
    out, total = read(sys.argv[1])
    sys.stderr.write("rows: %d, working (%s): %d\n" % (total, "active", len(out)))
    json.dump(out, sys.stdout, ensure_ascii=True)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
