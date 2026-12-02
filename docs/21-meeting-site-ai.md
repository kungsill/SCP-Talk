# เว็บประชุมแยก (SCP Meeting) และการเชื่อม AI ช่วยสรุป (MCP)

เขียนเมื่อ 2 ธันวาคม 2569

## ทำไมต้องมี

ผู้ใช้อยากให้แต่ละคนต่อแอป AI ของตัวเอง (เช่น Claude) เข้ามาช่วยสรุปการประชุมได้ โดยมีเงื่อนไขดังนี้:

- AI เห็นได้เฉพาะเรื่องประชุม ไม่เห็นแชต HR หรือการลงเวลา
- เปิดห้องประชุมได้เฉพาะเจ้าหน้าที่ รพ. ที่ล็อกอินด้วย ThaID หรือรหัสที่ผู้ดูแลสร้างให้
- คนนอกเข้าได้เฉพาะทางลิงก์แขก
- แต่ละคนเห็นเฉพาะประชุมของตัวเอง

## ภาพรวม

| ส่วน | ทำอะไร |
|---|---|
| `https://meeting.kpsnana.com` | เว็บเดียวกับ SCP Talk เซิร์ฟเวอร์และฐานข้อมูลเดียวกัน แต่เปิดที่อยู่นี้แล้วจะเห็นเฉพาะเมนูประชุม (`MeetingSiteApp.tsx`) เซิร์ฟเวอร์ดูจาก Host ว่าเป็นเว็บไหน (`server-info.site`) |
| ถอดเสียงในห้อง | เบราว์เซอร์ของแต่ละคน (Chrome/Edge บนคอมพิวเตอร์) ถอดเสียง**ไมค์ของตัวเอง**เป็นภาษาไทย เฉพาะตอนเปิดไมค์ ประโยคที่เสร็จแล้วส่งเข้า `meeting_transcripts` และขึ้นเป็นคำบรรยายให้ทุกคนในห้องเห็น (LiveKit data channel topic `scp-caption`) |
| สรุปการประชุม | `meeting_summaries` เขียนได้ 2 ทาง: โฮสต์เขียนเองบนหน้าการประชุม หรือ AI ของโฮสต์บันทึกผ่าน MCP ผู้เข้าร่วมทุกคนอ่านได้ |
| `https://meeting.kpsnana.com/mcp` | MCP server (Streamable HTTP ตอบเป็น JSON) มีเครื่องมือ `list_meetings`, `get_meeting`, `get_transcript`, `save_summary` |
| OAuth | แอป AI ลงทะเบียนตัวเองได้ (RFC 7591) ใช้ authorization code + PKCE S256 ผู้ใช้กด "อนุญาต" ที่ `/connect` ซึ่งต้องล็อกอินก่อน token ใช้ได้เฉพาะ `/mcp` |

## สิทธิ์และความเป็นส่วนตัว

- **AI เห็นแค่ประชุมของเจ้าของบัญชี:** เห็นเฉพาะประชุมที่เจ้าของบัญชีอยู่ในรายชื่อ (เช็กด้วย `loadMeeting` ตัวเดียวกับเว็บ) และเวลาเข้าห้องของแต่ละคนเห็นเฉพาะผู้จัด
- **บันทึกสรุปได้เฉพาะผู้จัดและโฮสต์ร่วม**
- **token ใช้ได้แค่ /mcp:** เก็บแยกในตาราง `mcp_tokens` (เก็บเป็นค่า hash) ใช้กับ API อื่นไม่ได้
  - access token อายุ 1 ชั่วโมง
  - refresh token อายุ 30 วัน และเปลี่ยนใหม่ทุกครั้งที่ใช้
  - ยกเลิกได้ทันทีที่เมนู "เชื่อม AI ช่วยสรุป"
- **บันทึกตรวจสอบ (audit):** `mcp.connect_approved`, `mcp.connection_revoked`, `mcp.transcript_read`, `meeting.summary_saved`, `meeting.transcript_deleted`
- **ปิดหรือลบการถอดเสียงได้:**
  - ผู้จัดหรือโฮสต์ร่วมปิดการถอดเสียงของห้องได้ ที่ ผู้เข้าร่วม › "ถอดเสียงเป็นข้อความ"
  - แต่ละคนหยุดถอดเสียงของตัวเองได้
  - ผู้จัดลบข้อความทั้งหมดได้
- **ข้อมูลที่ออกนอก รพ.:**
  - Chrome ส่งเสียงไปถอดที่บริการของ Google
  - ข้อความที่ AI อ่านไปที่บริษัท AI ของผู้ใช้
  - หน้าเชื่อม AI เตือนไว้แล้วว่าไม่ควรใช้กับประชุมที่มีข้อมูลผู้ป่วย

## ข้อจำกัด

- **มือถือไม่ถอดเสียง:** การถอดเสียงบนมือถือแย่งไมค์จากการประชุม คนที่เข้าจากมือถือฟังและพูดได้ตามปกติ แต่เสียงของเขาจะไม่เป็นข้อความ
- **ความแม่นยำ:** ชื่อคนและศัพท์แพทย์อาจถอดผิด หน้าการประชุมและคำอธิบายเครื่องมือ MCP บอกไว้แล้ว
- **ไมค์ที่ใช้ถอดเสียง:** Chrome ใช้ไมค์ค่าเริ่มต้นของเครื่อง ถ้าในห้องประชุมเลือกไมค์ตัวอื่นไว้ จะถอดจากไมค์ค่าเริ่มต้นแทน

## ตั้งค่าบนเครื่องจริง (ครั้งเดียว)

1. **Cloudflare:**
   - เปิด Zero Trust › Networks › Tunnels › "SCP - Server" › Public Hostname › Add
   - Subdomain `meeting`, Domain `kpsnana.com`, Service `HTTP` และ `localhost:8088` (เหมือน talk)
   - ระวัง: `meet.kpsnana.com` เป็นของ LiveKit บน VPS อย่าแตะ
2. **ไฟล์ตั้งค่า:** เพิ่มบรรทัด `SCP_MEETING_URL=https://meeting.kpsnana.com` ใน `C:\SCPTalk-Server\config\scptalk.env`
3. **อัปเดตเซิร์ฟเวอร์:** รัน `update.ps1` (migration `0049_meeting_transcripts_mcp.sql`)
4. **ThaID:** ไม่ต้องแก้ที่กรมการปกครอง
   - ThaID ยังส่งกลับมาที่ `talk.kpsnana.com/api/v1/auth/thaid/callback`
   - ถ้าเริ่มล็อกอินจากเว็บประชุม (`?site=meeting`) talk จะส่งต่อไปเว็บประชุมด้วยรหัสใช้ครั้งเดียว `/handoff#code=`

## วิธีใช้ (สำหรับเจ้าหน้าที่)

1. เปิด `meeting.kpsnana.com` หรือกด "เว็บประชุม + AI สรุป" ในหน้าการประชุมของ SCP Talk ซึ่งจะล็อกอินให้เลย
2. ไปที่เมนู "เชื่อม AI ช่วยสรุป" แล้วคัดลอกที่อยู่ `https://meeting.kpsnana.com/mcp`
3. เลือกแท็บแอปที่ใช้ในหน้านั้น แล้วทำตามตัวอย่าง:
   - **Claude:** Settings › Connectors › Add custom connector › วางที่อยู่ › Connect › ล็อกอิน › อนุญาต
   - **ChatGPT** (เสียเงิน บนเว็บ): Settings › Apps › Advanced settings › Developer mode › Create › วางที่อยู่ เลือก OAuth
   - **Gemini** (บนเว็บ ถ้าบัญชีมีเมนูนี้): Settings › Connected Apps › Add a custom app
   - **โปรแกรมสาย IT:** Claude Code, VS Code, Cursor, Gemini CLI มีคำสั่งหรือไฟล์ตั้งค่าให้คัดลอก
   - **AI ที่ต่อไม่ได้:** ที่หน้าการประชุมกด "คัดลอกพร้อมคำสั่งสรุป" แล้ววางใน AI ตัวไหนก็ได้
4. ถาม Claude เช่น "สรุปประชุมเมื่อวาน" หรือ "บันทึกสรุปนี้เข้าระบบ" (การบันทึกทำได้เฉพาะผู้จัดหรือโฮสต์ร่วม)

## ส่วนที่แก้หรือเพิ่ม

- **ฝั่งเซิร์ฟเวอร์:**
  - `server/internal/api/meeting_transcripts.go`, `oauth.go`, `mcp.go`
  - การส่งต่อล็อกอินใน `thaid.go`, `web_auth.go` (`site: "meeting"`)
  - `config.MeetingURL`
- **ฝั่งเว็บ:**
  - `web/src/lib/site.ts`, `MeetingSiteApp.tsx`
  - `pages/MeetingSiteLayout.tsx`, `AIConnectPage.tsx`, `Captions.tsx`, `MeetingRecord.tsx`
  - หน้าล็อกอินแสดงเป็น SCP Meeting ไม่มีสมัครสมาชิก และปุ่ม ThaID วิ่งผ่าน talk
- **เทสต์:**
  - `server/internal/app/meeting_ai_test.go`
  - กรณี ThaID ส่งต่อไปเว็บประชุมใน `thaid_test.go`
  - `web/e2e/meeting-ai.spec.ts` ใช้ LiveKit ในเครื่องและเซิร์ฟเวอร์ที่ตั้ง `SCP_MEETING_URL`
