#!/usr/bin/env bash
# SCP Talk: run LiveKit (calls and meetings) on a VPS with a public IP, so calls
# work over 4G and from anywhere. The main SCP Talk server stays on the hospital
# machine behind the Cloudflare Tunnel; only call/meeting media comes here.
#
# On a fresh Ubuntu 22.04/24.04 VPS, in the folder holding this file and the
# media.env that use-media-vps.ps1 -Prepare made on the hospital server:
#   sed -i 's/\r$//' setup-media-vps.sh media.env && sudo bash setup-media-vps.sh
#
# Before running it, meet.<domain> and turn.<domain> must be DNS-only A records
# (grey cloud) pointing at this VPS. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1;36m%s\033[0m\n' "$*"; }
ok() { printf '   \033[32m%s\033[0m\n' "$*"; }
warn() { printf '   \033[33m%s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die 'รันด้วย sudo:  sudo bash setup-media-vps.sh'
ENV_FILE=${1:-media.env}
[ -f "$ENV_FILE" ] || die "ไม่พบ $ENV_FILE — สร้างบนเครื่องเซิร์ฟเวอร์ รพ. ด้วย use-media-vps.ps1 -Prepare แล้วคัดลอกมาไว้ข้างไฟล์นี้"
sed -i 's/\r$//' "$ENV_FILE"
# shellcheck disable=SC1090
. "$(readlink -f "$ENV_FILE")"
for v in MEET_HOST TURN_HOST TALK_URL LK_KEY LK_SECRET; do
	[ -n "${!v:-}" ] || die "$ENV_FILE ไม่มีค่า $v"
done
[ ${#LK_SECRET} -ge 32 ] || die 'LK_SECRET สั้นเกินไป (ต้อง 32 ตัวขึ้นไป)'
TALK_URL=${TALK_URL%/}

say '== 1/7 ตรวจ DNS'
PUBLIC_IP=$(curl -4 -fsS --max-time 10 https://api.ipify.org 2>/dev/null || true)
[ -n "$PUBLIC_IP" ] && ok "IP สาธารณะของเครื่องนี้: $PUBLIC_IP" || warn 'หา IP สาธารณะของเครื่องนี้ไม่ได้ (ข้ามการเทียบ DNS)'
if [ -n "$PUBLIC_IP" ] && ! ip -4 addr | grep -q "inet $PUBLIC_IP/"; then
	warn "IP $PUBLIC_IP ไม่ได้อยู่บนการ์ดเครือข่ายของเครื่องนี้ (ผู้ให้บริการใช้ NAT)"
	warn 'ส่วนใหญ่ใช้ได้ แต่ต้องเปิดพอร์ตใน firewall ของผู้ให้บริการ (Security group) ด้วย'
fi
for h in "$MEET_HOST" "$TURN_HOST"; do
	got=$(getent ahostsv4 "$h" | awk 'NR==1 {print $1}' || true)
	[ -n "$got" ] || die "ยังไม่มี DNS ของ $h — เพิ่ม A record ใน Cloudflare (DNS only) ชี้มาที่ ${PUBLIC_IP:-IP ของ VPS} แล้วรอ 1–2 นาที"
	if [ -n "$PUBLIC_IP" ] && [ "$got" != "$PUBLIC_IP" ]; then
		die "$h ชี้ไปที่ $got ไม่ใช่เครื่องนี้ ($PUBLIC_IP)
   ตรวจใน Cloudflare: ลบ route \"${h%%.*}\" ออกจาก Tunnel, A record ต้องเป็น ${PUBLIC_IP} และเป็น DNS only (เมฆสีเทา ไม่ใช่สีส้ม)"
	fi
	ok "$h → $got"
done

say '== 2/7 ติดตั้งโปรแกรม (Caddy, LiveKit, firewall)'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates ufw gnupg debian-keyring debian-archive-keyring apt-transport-https >/dev/null
if ! command -v caddy >/dev/null; then
	if ! apt-get install -y -qq caddy >/dev/null 2>&1; then
		# Ubuntu 22.04 has no caddy package: use Caddy's own repository.
		curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
		curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' >/etc/apt/sources.list.d/caddy-stable.list
		apt-get update -qq
		apt-get install -y -qq caddy >/dev/null
	fi
fi
ok "Caddy $(caddy version | awk '{print $1}')"
if ! command -v livekit-server >/dev/null; then
	curl -sSL https://get.livekit.io | bash
fi
ok "LiveKit $(livekit-server --version 2>/dev/null | awk '{print $NF}' || true)"
id livekit >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin livekit

say '== 3/7 Caddy (HTTPS ของ meet และใบรับรองของ turn)'
if [ -f /etc/caddy/Caddyfile ] && ! grep -q 'SCP Talk media' /etc/caddy/Caddyfile; then
	cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-scptalk.$(date +%Y%m%d%H%M%S)"
fi
cat >/etc/caddy/Caddyfile <<EOF
# SCP Talk media (made by setup-media-vps.sh)
$MEET_HOST {
	# Call and meeting signalling (LiveKit)
	reverse_proxy 127.0.0.1:7880
}

$TURN_HOST {
	# Only here so Caddy keeps a certificate for LiveKit's TURN/TLS (port 5349).
	respond "SCP Talk TURN" 200
}
EOF
systemctl enable --now caddy >/dev/null
systemctl reload-or-restart caddy
ok 'ตั้งแล้ว'

say '== 4/7 Firewall'
ssh_ports=$(ss -tlnpH 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]}' | sort -u)
for p in ${ssh_ports:-22}; do ufw allow "$p/tcp" comment 'SSH' >/dev/null; done
ufw allow 80/tcp comment 'HTTPS certificates' >/dev/null
ufw allow 443/tcp comment 'meet (signalling)' >/dev/null
ufw allow 7881/tcp comment 'LiveKit media TCP' >/dev/null
ufw allow 7882/udp comment 'LiveKit media UDP' >/dev/null
ufw allow 3478/udp comment 'TURN UDP' >/dev/null
ufw allow 5349/tcp comment 'TURN TLS' >/dev/null
# Oracle Cloud's Ubuntu images block every port but SSH with their own iptables rule.
if iptables -S INPUT 2>/dev/null | grep -q 'icmp-host-prohibited'; then
	iptables -D INPUT -j REJECT --reject-with icmp-host-prohibited 2>/dev/null || true
	iptables -D FORWARD -j REJECT --reject-with icmp-host-prohibited 2>/dev/null || true
	[ -f /etc/iptables/rules.v4 ] && sed -i '/icmp-host-prohibited/d' /etc/iptables/rules.v4
	ok 'เอากฎบล็อกพอร์ตของ Oracle Cloud ออกแล้ว (อย่าลืมเปิดพอร์ตใน Security List ของ Oracle ด้วย)'
fi
ufw --force enable >/dev/null
ok "เปิด SSH (${ssh_ports:-22}), 80, 443, 7881/tcp, 7882/udp, 3478/udp, 5349/tcp — 7880 ไม่เปิด (ผ่าน Caddy เท่านั้น)"

say '== 5/7 ตั้งค่า LiveKit'
install -d -m 750 -o root -g livekit /etc/livekit /etc/livekit/certs
umask 027
cat >/etc/livekit/livekit.yaml <<EOF
# LiveKit for SCP Talk (made by setup-media-vps.sh). Holds the API secret: keep private.
port: 7880                      # only Caddy ($MEET_HOST) uses it; closed in the firewall
rtc:
  tcp_port: 7881                # media over TCP when UDP is blocked
  udp_port: 7882                # all media over one UDP port
  use_external_ip: true
turn:
  enabled: true
  domain: $TURN_HOST
  tls_port: 5349                # TURN over TLS: strict 4G / hotel / hospital Wi-Fi
  udp_port: 3478
  cert_file: /etc/livekit/certs/turn.crt
  key_file: /etc/livekit/certs/turn.key
keys:
  $LK_KEY: "$LK_SECRET"
webhook:
  api_key: $LK_KEY
  urls:
    - $TALK_URL/api/v1/media/webhook   # tells SCP Talk (through the Cloudflare Tunnel) who joined/left
logging:
  level: info
EOF
umask 022
chown root:livekit /etc/livekit/livekit.yaml
chmod 640 /etc/livekit/livekit.yaml
cat >/etc/systemd/system/livekit.service <<'EOF'
[Unit]
Description=LiveKit (SCP Talk calls and meetings)
After=network-online.target
Wants=network-online.target
[Service]
ExecStart=/usr/local/bin/livekit-server --config /etc/livekit/livekit.yaml
User=livekit
Restart=always
RestartSec=3
LimitNOFILE=65536
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
ok 'ตั้งแล้ว'

say '== 6/7 ใบรับรอง TURN (Caddy ขอให้ แล้วคัดลอกให้ LiveKit)'
cat >/usr/local/sbin/scptalk-turn-cert <<EOF
#!/bin/sh
# Copies Caddy's certificate for $TURN_HOST to LiveKit; restarts LiveKit only when it changed.
C=\$(find /var/lib/caddy/.local/share/caddy/certificates -type f -name '$TURN_HOST.crt' 2>/dev/null | head -n 1)
[ -n "\$C" ] || exit 1
if ! cmp -s "\$C" /etc/livekit/certs/turn.crt; then
	install -m 640 -o root -g livekit "\$C" /etc/livekit/certs/turn.crt
	install -m 640 -o root -g livekit "\${C%.crt}.key" /etc/livekit/certs/turn.key
	systemctl restart livekit
fi
EOF
chmod 755 /usr/local/sbin/scptalk-turn-cert
echo '17 4 * * * root /usr/local/sbin/scptalk-turn-cert' >/etc/cron.d/scptalk-turn-cert
for i in $(seq 1 90); do
	/usr/local/sbin/scptalk-turn-cert 2>/dev/null && break
	[ "$i" = 1 ] && printf '   รอ Caddy ขอใบรับรอง'
	printf '.'
	sleep 2
done
echo
[ -f /etc/livekit/certs/turn.crt ] || die "Caddy ยังขอใบรับรองของ $TURN_HOST ไม่ได้ — ดู: journalctl -u caddy -n 50 (มักเป็นเพราะ DNS ยังเป็นเมฆสีส้ม หรือพอร์ต 80/443 ปิดใน firewall ของผู้ให้บริการ)"
ok 'ได้ใบรับรองแล้ว (ตรวจต่ออายุทุกวัน 04:17)'

say '== 7/7 เริ่ม LiveKit และตรวจ'
systemctl enable livekit >/dev/null
systemctl restart livekit
sleep 3
systemctl is-active --quiet livekit || die 'LiveKit ไม่ทำงาน — ดู: journalctl -u livekit -n 50'
ok 'LiveKit ทำงาน'
meet_ok=
for i in $(seq 1 30); do
	if [ "$(curl -fsS --max-time 5 "https://$MEET_HOST/" 2>/dev/null)" = OK ]; then meet_ok=1; break; fi
	sleep 2
done
[ -n "$meet_ok" ] && ok "https://$MEET_HOST ตอบแล้ว" || warn "https://$MEET_HOST ยังไม่ตอบ — ดู: journalctl -u caddy -n 50"
ss -ltnH | grep -q ':5349 ' && ok 'TURN/TLS 5349 พร้อม' || warn 'TURN/TLS 5349 ยังไม่เปิด — ดู: journalctl -u livekit -n 50'
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -X POST -H 'Content-Type: application/webhook+json' --data '{}' "$TALK_URL/api/v1/media/webhook" || true)
case "$code" in
	401) ok "ส่งข่าวการโทรกลับไปที่ $TALK_URL ได้ (ตอบ 401 = เซิร์ฟเวอร์ รพ. รับและตรวจลายเซ็น ถูกต้อง)" ;;
	403) warn "Cloudflare บล็อกเครื่องนี้ (403) — ปิด Bot Fight Mode / ดู Security › Events ใน Cloudflare" ;;
	404) warn "เซิร์ฟเวอร์ รพ. ตอบ 404 — config\\scptalk.env ไม่มี SCP_LIVEKIT_URL/KEY/SECRET" ;;
	*) warn "เรียก $TALK_URL ไม่ได้ (รหัส ${code:-ไม่มี}) — ตรวจว่าเซิร์ฟเวอร์ รพ. และ Tunnel ทำงาน" ;;
esac

rm -f "$ENV_FILE"
say 'เสร็จแล้ว'
echo "   ลบ $ENV_FILE (มีรหัสลับ) ออกแล้ว — การตั้งค่าอยู่ที่ /etc/livekit/livekit.yaml"
echo '   ขั้นต่อไป: บนเครื่องเซิร์ฟเวอร์ รพ. รัน use-media-vps.ps1 (ไม่ต้องใส่ -Prepare) ในโฟลเดอร์ SCP Talk'
echo '   ดู log: journalctl -u livekit -f'
