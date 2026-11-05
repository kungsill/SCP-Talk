# ผลการทำระยะ 0

วันที่: 5 พฤศจิกายน 2569 (Asia/Bangkok)

สถานะ: ทำส่วนที่ทดสอบในเครื่องและตัวจำลองสำเร็จแล้ว แต่ระยะ 0 ยังไม่ผ่านการตรวจรับครบ ผู้ใช้ยืนยันให้ใช้ตัวจำลองก่อน เพราะยังไม่มีโทรศัพท์ Android จริง

## สิ่งที่เสร็จแล้ว

| งาน | ผลและหลักฐาน |
|---|---|
| สำรองฐานระบบ | `.local/backups/phase0-20261104-200855` มี SQLite แบบ online backup, storage, config และ build เดิม 4 ไฟล์ พร้อม SHA256 manifest; integrity_check = ok, 23 ตาราง, 1 บัญชี |
| จุดย้อนกลับโค้ด | local Git commit `6e6d905`, tag `phase0-baseline`; ไม่ push; ข้อมูลจริงและ credentials อยู่ใน ignored paths |
| Regression | Go test/vet/build ผ่าน; client core analyze และ 12 tests ผ่าน; app analyze และ 10 widget tests ผ่าน |
| แก้ตัวตรวจสอบ | `tools/verify.ps1` build เซิร์ฟเวอร์ไปยังชื่อชั่วคราว ไม่ชน executable ที่กำลังรัน |
| แบบร่างหน้าจอ | [ก่อนเข้าห้อง ห้องประชุม รายชื่อ และสายเรียกเข้า](phase0-meeting-wireframes.md) สำหรับ Windows/มือถือ |
| SDK spike | แยกแอป `experiments/meeting_spike`; Windows Release และ Android debug APK สร้างผ่าน; Dart analyze ไม่พบปัญหา |
| Server ทดสอบ | LiveKit native Windows บนเครื่องพัฒนา; HTTP/WS และ token broker ผูก loopback; RTC ใช้ local interfaces และ emulator alias `10.0.2.2`; ไม่เพิ่ม firewall rules |
| เชื่อมต่อสองฝั่ง | Windows และ Android API 36 emulator เข้าห้องเดียวกันและรับ data-channel ping จากกันได้ทั้งสองทิศทาง |
| ตรวจ broker ทดสอบ | ลายเซ็น JWT, สิทธิ์ห้องและอายุ 5 นาทีผ่าน; identity นอก allowlist, payload ผิดรูป และ payload เกินขนาดถูกปฏิเสธ |
| รับวิดีโอ | ทั้งสองฝั่งแสดงวิดีโอสังเคราะห์จาก LiveKit CLI ได้ มี decoded frames เพิ่มขึ้นจริง ดู [ผลตัวเลข](phase0-lab-results.json) |
| แชร์หน้าต่าง Windows → Android | เลือกหน้าต่าง SCP Share Test Card และส่งภาพเคลื่อนไหวจริงผ่าน TURN; Android decoded frames เพิ่มจาก 20 เป็น 539; หยุดแชร์แล้ว remote track ถูกนำออก |
| แชร์จอ Android → Windows | ตัวจำลองเลือก Share entire screen ผ่าน MediaProjection; Windows decoded frames เพิ่มจาก 5 เป็น 96 และภาพหน้าจอ Android แสดงในแอป Windows จริง; กด Stop sharing แล้ว Windows ได้ track_unsubscribed ในวินาทีเดียวกัน และ foreground service หยุด การยินยอมของระบบกดผ่าน adb ตามคำสั่งของผู้ใช้ในตัวจำลองที่ไม่มีข้อมูลจริง |
| TLS ในแล็บ | TLS 1.3 และ WebSocket upgrade 101 ผ่าน; ปฏิเสธ certificate ที่ไม่เชื่อถือและ hostname ที่ไม่ตรง; trust จำกัดเฉพาะแอปทดลอง ไม่เพิ่ม CA ลงระบบ |
| TURN ในแล็บ | บังคับ relay ทั้ง Windows และ Android ได้; selected candidate และ server log ยืนยัน TURN/UDP พร้อมรับ data จริงทั้งสองทิศทาง |
| กู้คืนสำรอง | ตรวจ SHA256 และกู้ลง SQLite ชั่วคราวผ่านครบ 23 ตาราง; แก้ ACL ของสำรองเก่าที่อ่านไม่ได้ และสร้างสำรองใหม่ `.local/backups/phase0-20261105-094523` พร้อมตรวจการกู้คืนผ่าน |
| ชุดตั้งค่าภายนอก | เตรียม LiveKit YAML, Caddyfile และขั้นตอนติดตั้ง/ตรวจรับใน `experiments/meeting_spike/deploy/`; ยังไม่ได้ deploy |

หลักฐาน regression และ build อยู่ที่ `tools/logs/phase0-baseline-tests.log`, `phase0-windows.log`, `phase0-android.log` ส่วนรายละเอียด RTC และ telemetry สังเคราะห์อยู่ใน `.local/media/` ไม่รวมไว้ใน Git

ผลรอบขยาย: [แชร์จอและ TURN](phase0-extended-results.json), [TLS](phase0-tls-results.json), [กู้คืนสำรอง](phase0-backup-results.json) รุ่นที่เพิ่มแชร์จอ/TLS สร้างผ่านใน `phase0-windows-extended.log` และ `phase0-android-extended.log` ตรวจ APK ว่ามี certificate asset และโค้ด TLS รุ่นใหม่ก่อนติดตั้งแล้ว

## เวอร์ชันที่ทดสอบ

- Flutter 3.32.5 / Dart 3.8.1 / VS2019 พร้อม C++ ATL
- livekit_client 2.5.4 / flutter_webrtc 1.2.1 (pin สำหรับพิสูจน์ compatibility กับ toolchain ปัจจุบัน)
- LiveKit server 1.13.11 / CLI 2.19.3; ดาวน์โหลด official GitHub release และตรวจ SHA256 กับ manifest ของ release แล้ว
- Android API 36 x86_64 emulator, compileSdk 36 / NDK 27.0.12077973

SDK รุ่นใหม่กว่ามี dependency ที่ไม่เข้ากับชุด Flutter ปัจจุบัน การทดลองนี้จึงยังไม่ตัดสินใช้ SDK รุ่นที่ pin ไว้ใน production ต้องทบทวนการอัปเกรดและอัปเดตความปลอดภัยก่อนผนวกรวม

Android emulator ใช้เวลาตั้งต้น WebRTC/ถอดรหัสวิดีโอนานและมี skipped frames ผลนี้ยืนยันการเชื่อมต่อและการรับภาพเท่านั้น ไม่ยืนยันคุณภาพ ความหน่วง หรือความลื่นไหลบนโทรศัพท์จริง ในรอบแรกพบ signaling ผ่านแต่ ICE ไม่ผ่าน; แก้ config ให้ประกาศ emulator host alias พร้อม IP ภายในแล้วทดสอบรับส่งสำเร็จ

รอบตรวจ Android ส่งจอกลับพบ System UI ANR บนหน้าจอเลือกแอปแชร์จอ: ตัวจำลอง RAM 2 GB เหลือ available ประมาณ 240 MB และสลับหน่วยความจำหนัก เปิดใหม่ด้วย RAM 4 GB / 4 cores โดยใช้ userdata เดิมแล้ว available เพิ่มเป็นประมาณ 2.9 GB และเชื่อมต่อห้องได้อีกครั้ง จากนั้นเลือก Share entire screen เพื่อข้าม single-app picker และตรวจ publication/รับภาพ/หยุดผ่านแล้ว

## สิ่งที่ยังเหลือเพื่อปิดระยะ 0

1. โทรศัพท์ Android จริง + Windows: ทดลองไมค์/กล้องจริงทั้งสองทิศทาง ตรวจเสียงสะท้อน เปิดปิดอุปกรณ์ ไม่อนุญาตอุปกรณ์ และหลุด/ต่อใหม่ งานนี้รออุปกรณ์จริง
2. ทดสอบภายนอกด้วยเครื่อง/โดเมน/certificate จริงบนคนละเครือข่าย รวม Wi-Fi/เครือข่ายมือถือ และ TURN/TLS เมื่อ UDP ใช้ไม่ได้ การผ่าน WSS และ TURN/UDP ในแล็บยังไม่ใช่หลักฐานของเงื่อนไขนี้ ยังไม่มีบริการภายนอกขององค์กรพร้อม ดู [ชุดตั้งค่าที่เตรียมไว้](../experiments/meeting_spike/deploy/README.md)

## ข้อสรุปสำหรับระยะถัดไป

LiveKit เป็นตัวเลือกที่สร้างแอปบน toolchain ปัจจุบันและเชื่อมต่อสองแพลตฟอร์มได้แล้ว ให้ใช้เป็นต้นแบบต่อได้ แต่ยังไม่ยืนยันใช้จริงจนผ่านรายการค้างด้านบน

ระยะ 1 ถัดไปคือผนวกห้องประชุมใน SCP Talk: ตรวจสมาชิก/องค์กร/สิทธิ์ฝั่ง Go ก่อนออก token อายุสั้น, หน้าเตรียมอุปกรณ์, หน้าห้อง และการเข้าออก/หลุดต่อใหม่ เดโมปัจจุบันใช้ identity สังเคราะห์ ไม่ได้เชื่อมกับบัญชีหรือองค์กรจริง และไม่ใช่ฟีเจอร์ประชุมที่เปิดใช้ใน SCP Talk หลัก

แอปหลักและไฟล์เผยแพร่เดิมใน `dist/` ยังเป็นรุ่นเดิม แอปทดลองติดตั้งแยก package `th.scp.scp_meeting_spike` คู่กับ `th.scp.talk` ไม่ล้างข้อมูลการสมัครของผู้ใช้

## ทดลองซ้ำ

ดู [คู่มือ Meeting Lab](../experiments/meeting_spike/README.md) และรัน `python tools/verify-meeting-lab.py` หลังเปิดเดโมครบสองฝั่ง เพื่อตรวจรับ data receipt และ decoded frames ที่เพิ่มขึ้น ไมค์/กล้องเริ่มปิดเสมอ การเปิดอุปกรณ์และการตอบ permission ต้องทำด้วยตนเอง

ใช้ `python tools/verify_meeting_extended.py` สำหรับแชร์หน้าต่าง/หยุดแชร์และ TURN, `python tools/verify_meeting_tls.py` สำหรับ TLS, และ `python tools/verify_phase0_backup.py <snapshot-directory>` สำหรับการกู้คืนสำรองชั่วคราว ผล Android ส่งจอกลับตรวจจาก screen_started, decoded frames ฝั่ง Windows, screen_stopped และ track_unsubscribed
