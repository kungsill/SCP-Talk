# ชุดประชาสัมพันธ์ SCP Talk (วิดีโอและโพสต์ Facebook)

ภาพทุกภาพมาจาก **ระบบสาธิต** (`tools/start-demo.ps1`) ซึ่งใช้ข้อมูลโรงพยาบาลสมมติ ไม่มีข้อมูลบุคลากรจริง และไม่มีที่อยู่ระบบหรือ QR

| ไฟล์ | คืออะไร |
|---|---|
| `out/SCP-Talk-presentation-th.mp4` | วิดีโอนำเสนอ 16:9 1920×1080 พร้อมเสียงพากย์ไทย (ชาย) ~114 วินาที |
| `out/SCP-Talk-presentation-th.th_TH.srt` | ซับไตเติลไทย อัปโหลดคู่กับวิดีโอใน Facebook |
| `out/SCP-Talk-presentation.mp4` | ฉบับไม่มีเสียง 90 วินาที (ใส่เพลงเองตอนโพสต์) |
| `narration.json` | บทพากย์ เสียง และจังหวะ แก้บทแล้วสร้างเสียงใหม่ได้ |
| `out/posts/*.png` | โพสต์ภาพ 13 ชิ้น 1080×1350 |
| `captions.md` | แคปชันวิดีโอ อัลบั้ม และรายภาพ |
| `posts.html`, `video.html` | ต้นฉบับงานออกแบบ แก้ข้อความหรือตำแหน่งได้ที่นี่ (เปิด `video.html?play` ในเบราว์เซอร์เพื่อดูตัวอย่าง) |
| `shots/` | ภาพหน้าจอจากระบบสาธิต |

## สร้างใหม่ทั้งหมด

```powershell
python tools\meeting_lab.py                   # หน้าต่างที่ 1
pwsh tools\start-demo.ps1 -Reset               # หน้าต่างที่ 2 (รอจนขึ้นรหัสผ่าน)
cd docs\promo
node setup-ai.mjs        # เปิดน้องชมพูในระบบสาธิต (ใช้ Ollama/Typhoon ในเครื่อง) + คู่มือสมมติ
node setup-notify.mjs    # ข้อความ SCP Notify สมมติ
node capture.mjs         # ถ่ายหน้าจอ -> shots/  (ระบุชื่อภาพเพื่อถ่ายเฉพาะภาพ เช่น node capture.mjs m-ai)
copy shots\m-ai.png shots\m-ai-answer.png
node render-posts.mjs    # -> out/posts/
node render-video.mjs    # -> out/SCP-Talk-presentation.mp4  (--stills = ภาพนิ่งฉากละภาพไว้ตรวจ)
```

ฉบับพากย์ไทย: `python make-voice.py` (ต้อง `pip install --user edge-tts`; ส่งบทพากย์ไปบริการเสียงออนไลน์ของ Microsoft) แล้ว `node render-voiced.mjs`
ถ้าจะใช้เสียงคนจริง ให้อัดเป็น `out/voice/s01.mp3` … `s15.mp3` ตามบทใน `narration.json` แล้วรัน `node render-voiced.mjs` (ฉากจะยืดตามความยาวเสียงเอง)

สคริปต์ใช้ Playwright จาก `web/node_modules` และต้องมี `ffmpeg` ใน PATH
