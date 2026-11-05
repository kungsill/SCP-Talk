# Media network configuration checklist

สถานะ: WSS/TLS 1.3 และ TURN/UDP ในแล็บผ่านแล้ว ยังไม่ได้ deploy หรือทดสอบข้ามเครือข่ายภายนอก/TURN-TLS

## ห้องทดลองปัจจุบัน

| จุดเชื่อมต่อ | ค่า |
|---|---|
| Token/telemetry broker | HTTP `127.0.0.1:18781` |
| LiveKit signaling | WS `127.0.0.1:17880` |
| TLS/WSS proxy | WSS `127.0.0.1:17885`; certificate 7 วัน เชื่อถือเฉพาะในแอปทดลอง |
| RTC | TCP 17881, UDP 17882 บน local interfaces |
| TURN/UDP | UDP 17883; relay ports 17900–17950; อนุญาต peer restricted CIDR เฉพาะ IP ของแล็บและ loopback |
| Android emulator host alias | `10.0.2.2` สำหรับเข้าถึง host; SFU/relay ประกาศ IP ภายในที่ตรวจจาก route |
| adb reverse | TCP 17880, 17881, 17885, 18781 |

นี่เป็น lab บนเครื่องพัฒนา ไม่มีการเพิ่มกฎ firewall และไม่มีผลทดสอบจากอินเทอร์เน็ต API key/secret สุ่มใหม่อยู่ใน `.local/media/server.yaml` ซึ่งถูก ignore และจำกัด ACL แล้ว ไม่ใช่ secret สำหรับองค์กร

ทดสอบ certificate chain/hostname ทั้งกรณีผ่านและปฏิเสธแล้ว ไม่มี badCertificateCallback หรือการเพิ่ม CA ลง OS trust store ส่วน TURN ตรวจ selected candidate type=relay และรับข้อมูลจริงทั้งสองฝั่ง การบังคับ relay ในรอบแรกพบ IP ที่ประกาศไม่เหมาะกับ Windows และนโยบาย TURN ปฏิเสธ private peers; แก้ด้วย IP ภายในและ allow list แบบ /32 เฉพาะแล็บ ไม่ใช้ allow list นี้กับ deployment ภายนอก

ไฟล์สำหรับเตรียมเครื่องภายนอกอยู่ใน [deploy/](../experiments/meeting_spike/deploy/README.md) เป็น template ที่ยังต้องใส่ค่าจริงและตรวจรับ ไม่ใช่บริการที่ deploy แล้ว

## สิ่งที่ต้องมีสำหรับทดสอบภายนอก

1. เครื่อง Linux หรือ media server สำหรับทดสอบที่เข้าถึงได้จากสองเครือข่าย ไม่ใช้เครื่อง Windows นี้เป็นข้อสรุปเรื่อง capacity (native server แจ้งว่า Windows ไม่มี capacity management)
2. DNS สำหรับ signaling เช่น `meet.<domain>` และ TURN เช่น `turn.<domain>` พร้อม certificate ที่เชื่อถือได้
3. Reverse proxy TLS/WSS 443 ไปยัง signaling ภายใน 7880 และเปิด RTC TCP 7881 / UDP ตามที่กำหนด (เลือก UDP mux 7882 หรือช่วงพอร์ตตาม deployment)
4. ตั้ง TURN/UDP และ TURN/TLS ตามเครือข่ายทดสอบ หากต้องใช้ TURN/TLS 443 ต้องออกแบบ IP/การรับส่งร่วมกับ HTTPS ให้ถูกต้องก่อน ไม่สมมติว่าผูก TLS สองบริการบน IP/port เดียวกันได้ทันที
5. เก็บ API secret ฝั่ง server; client รับเพียง token อายุสั้นหลังตรวจ SCP Talk session/องค์กร/สมาชิก/บทบาท และตรวจการเพิกถอนระหว่างประชุม
6. เปิดใช้ด้วย config สำหรับ test แยกจาก production ไม่ใช้ local broker ที่ไม่มีระบบบัญชีเป็นตัวออกสิทธิ์ภายนอก

## หลักฐานที่ต้องเก็บ

- certificate chain/hostname ถูกต้อง ไม่มีการข้ามคำเตือน TLS
- Windows ↔ Android บนคนละเครือข่าย รับส่งเสียง/ภาพจริงได้
- ตรวจ selected candidate pair: direct UDP, ICE/TCP และ relay ผ่าน TURN ตามแต่ละกรณี
- เมื่อปิด UDP ยังเชื่อมต่อผ่านเส้นทาง fallback ที่กำหนดได้จริง
- token ผิดห้อง/หมดอายุ/สมาชิกถูกถอด ถูกปฏิเสธ และไม่มี secret อยู่ใน client/log

อ้างอิงหลัก: [LiveKit deployment](https://docs.livekit.io/transport/self-hosting/deployment/), [ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/), [server config sample v1.13.11](https://github.com/livekit/livekit/blob/v1.13.11/config-sample.yaml)
