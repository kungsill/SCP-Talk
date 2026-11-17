# ติดตั้ง SCP Talk บนโดเมนของเรา (เซิร์ฟเวอร์ 1 เครื่อง)

สำหรับคนที่ตั้งเซิร์ฟเวอร์ ทำตามลำดับได้เลย ไฟล์ตั้งค่าอยู่ในโฟลเดอร์ `deploy/`

ผลลัพธ์: พนักงานเปิด `https://talk.โดเมน` ได้ทั้งจาก LAN โรงพยาบาลและ 4G, โทรเสียง/วิดีโอคอลและประชุมได้ข้ามเครือข่าย, iPhone ใช้ไมค์/กล้องได้ (ต้องมี HTTPS)

## 1. เครื่องที่ต้องมี

- เครื่อง Linux (Ubuntu 24.04) มี **IP สาธารณะ** 1 ตัว — VPS ข้างนอก หรือเครื่องในโรงพยาบาลที่ฝ่ายไอทีเปิดพอร์ตจากอินเทอร์เน็ตให้
- ขนาดเริ่มต้นสำหรับ ~300 คน: 4 vCPU, 8 GB RAM, ดิสก์ 100 GB ขึ้นไป (ไฟล์แชตเก็บที่นี่)
- เน็ต: วิดีโอคอล 1 คู่ใช้ประมาณ 2–4 Mbps ผ่านเซิร์ฟเวอร์ ถ้าคาดว่ามีโทรพร้อมกัน 20 คู่ ควรมีอย่างน้อย 100 Mbps

## 2. DNS (ที่ผู้ให้บริการโดเมน)

เพิ่ม A record 3 ชื่อ ชี้ไปที่ IP สาธารณะของเครื่อง:

| ชื่อ | ใช้ทำอะไร |
|---|---|
| `talk` | เว็บ แอป API แชต |
| `meet` | สัญญาณโทรและประชุม |
| `turn` | ส่งต่อเสียง/ภาพให้คนที่อยู่หลังเราเตอร์หรือบน 4G |

## 3. พอร์ตที่ต้องเปิด (firewall / router)

| พอร์ต | โปรโตคอล | ใช้ทำอะไร |
|---|---|---|
| 80, 443 | TCP | HTTPS (Caddy ขอใบรับรองอัตโนมัติ) |
| 7881 | TCP | เสียง/ภาพ แบบ TCP |
| 7882 | UDP | เสียง/ภาพ แบบ UDP (ทางหลัก) |
| 3478 | UDP | TURN |
| 5349 | TCP | TURN แบบเข้ารหัส (ทางสำรองเมื่อเครือข่ายเข้มงวด) |

**ห้ามเปิด** 7880 และ 8080 ออกอินเทอร์เน็ต (ใช้ภายในเครื่อง ผ่าน Caddy เท่านั้น)

ถ้าเครื่องอยู่ในโรงพยาบาล: เปิดพอร์ตเหล่านี้จากอินเทอร์เน็ตเข้ามาที่เครื่อง (port forward) และให้เครื่องในโรงพยาบาลเรียกชื่อ `talk.โดเมน` ได้ตามปกติ (DNS ภายในหรือ NAT loopback)

## 4. ติดตั้งโปรแกรม

```bash
sudo apt install -y caddy
curl -sSL https://get.livekit.io | bash          # LiveKit server
sudo mkdir -p /opt/scptalk/{web,data} /etc/scptalk /etc/livekit
```

จากเครื่องพัฒนา (Windows) สร้างไฟล์สำหรับ Linux แล้วคัดลอกขึ้นเครื่อง:

```powershell
cd server; $env:GOOS='linux'; $env:GOARCH='amd64'; go build -o scptalk-server ./cmd/scptalk-server
cd ..\web; npm run build      # ได้โฟลเดอร์ web/dist
```

- `scptalk-server` → `/opt/scptalk/scptalk-server`
- `web/dist/*` → `/opt/scptalk/web/`

## 5. ตั้งค่า

1. `deploy/Caddyfile` → `/etc/caddy/Caddyfile` เปลี่ยน `example.com` เป็นโดเมนจริง แล้ว `sudo systemctl reload caddy` (Caddy จะขอใบรับรองของทั้ง 3 ชื่อ)
2. `deploy/livekit.yaml` → `/etc/livekit/livekit.yaml` เปลี่ยนโดเมน ตั้ง `REPLACE_KEY` และ secret ใหม่ (`openssl rand -hex 32`) แล้ว `chmod 600`
   คัดลอกใบรับรอง TURN ของ Caddy ให้ LiveKit (รอ Caddy ขอใบรับรองเสร็จก่อน ประมาณ 1 นาทีหลังข้อ 1):
   ```bash
   sudo tee /usr/local/bin/turn-cert.sh >/dev/null <<'EOF'
   #!/bin/sh
   D=/var/lib/caddy/.local/share/caddy/certificates/acme-v02.api.letsencrypt.org-directory/turn.example.com
   install -D -m 640 -o root -g livekit $D/turn.example.com.crt /etc/livekit/certs/turn.crt
   install -D -m 640 -o root -g livekit $D/turn.example.com.key /etc/livekit/certs/turn.key
   systemctl restart livekit
   EOF
   sudo chmod 755 /usr/local/bin/turn-cert.sh
   echo '0 4 * * 0 root /usr/local/bin/turn-cert.sh' | sudo tee /etc/cron.d/turn-cert   # ทุกวันอาทิตย์ ตี 4
   ```
3. `deploy/scptalk.env.example` → `/etc/scptalk/scptalk.env` ใส่ค่าให้ครบ (key/secret ต้องตรงกับ livekit.yaml) แล้ว `chmod 600`

## 6. ให้ทำงานอัตโนมัติ (systemd)

`/etc/systemd/system/scptalk.service`

```ini
[Unit]
Description=SCP Talk
After=network-online.target
[Service]
EnvironmentFile=/etc/scptalk/scptalk.env
WorkingDirectory=/opt/scptalk
ExecStart=/opt/scptalk/scptalk-server
Restart=always
User=scptalk
[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/livekit.service`

```ini
[Unit]
Description=LiveKit
After=network-online.target
[Service]
ExecStart=/usr/local/bin/livekit-server --config /etc/livekit/livekit.yaml
Restart=always
User=livekit
[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd -r scptalk; sudo useradd -r livekit; sudo chown -R scptalk /opt/scptalk/data
sudo chown root:livekit /etc/livekit/livekit.yaml
sudo systemctl daemon-reload && sudo systemctl enable livekit scptalk
sudo /usr/local/bin/turn-cert.sh && sudo systemctl start scptalk
```

ใบรับรองต่ออายุเองทุก ~60 วัน สคริปต์ในข้อ 5 คัดลอกใบใหม่ให้ LiveKit ทุกสัปดาห์

## 7. ย้ายข้อมูลพนักงาน

- นำเข้าพนักงานใหม่บนเครื่องจริงด้วย `tools/import-staff.ps1` (ชี้ไปที่เซิร์ฟเวอร์ใหม่) — เลขบัตรถูกเก็บแบบเข้ารหัสด้วย `SCP_ID_KEY` ของเครื่องนั้น
- ตั้ง superadmin: `scptalk-server make-superadmin อีเมล`
- แอป Android: ใส่ที่อยู่ `https://talk.โดเมน` ตอนเข้าสู่ระบบครั้งแรก แล้วเผยแพร่รุ่นใหม่ด้วย `publish-android.ps1 -AppDir` ไปที่ `/opt/scptalk/data/app`

## 8. ให้แอป Android ดังเมื่อปิดแอปอยู่ (ทำทีหลังได้)

ต้องมีโปรเจกต์ Firebase (ฟรี, ใช้บัญชี Google ของโรงพยาบาล):

1. สร้างโปรเจกต์ที่ console.firebase.google.com → เพิ่มแอป Android ชื่อแพ็กเกจ `th.scp.scp_talk`
2. ฝั่งเซิร์ฟเวอร์: สร้าง Service account key (JSON) → วางที่ `/etc/scptalk/firebase-service-account.json` แล้วเปิด 2 บรรทัด `SCP_FCM_…` ใน env
3. ฝั่งแอป: ส่ง apiKey, appId, senderId, projectId ให้ผู้พัฒนาใส่ตอน build แอป

ก่อนตั้ง Firebase: สายเข้าจะดังเมื่อเปิดแอปอยู่หรือเพิ่งสลับออกไม่นาน

## 9. ตรวจหลังติดตั้ง

- [ ] เปิด `https://talk.โดเมน` ได้ ไม่มีเตือนใบรับรอง
- [ ] เข้าสู่ระบบด้วยเลขบัตรประชาชนได้
- [ ] โทรเสียง: คอม (LAN) ↔ มือถือ (4G) ได้ยินกันทั้งสองทาง
- [ ] วิดีโอคอล: iPhone (Safari) ↔ Android เห็นภาพกัน
- [ ] ปิด Wi-Fi มือถือ ใช้ 4G แล้วโทรอีกครั้ง
- [ ] สายที่ไม่รับ 30 วินาที ขึ้น "ไม่มีผู้รับสาย" ในแชต
