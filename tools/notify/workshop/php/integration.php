<?php
// วางอยู่นอก public webroot หรือใน includes ที่ปิด direct access แล้ว
require_once __DIR__ . '/SCPNotify.php'; // คัดลอกตัวเชื่อมมาวางข้างไฟล์นี้

final class SCPNotifyIntegration
{
    public function __construct(private PDO $db, private SCPNotify $client) {}

    public function begin(string $authenticatedUserId): string
    {
        // รหัสมาจาก session ที่ตรวจเจ้าของแล้ว ไม่อ่าน $_POST['user_id'] ตรง ๆ
        $result = $this->client->connect($authenticatedUserId);
        $find = $this->db->prepare('SELECT user_id FROM scp_notify_links WHERE user_id=?');
        $find->execute([$authenticatedUserId]);
        if ($find->fetchColumn() !== false) {
            $stmt = $this->db->prepare('UPDATE scp_notify_links SET connection_id=? WHERE user_id=?');
            $stmt->execute([$result['id'], $authenticatedUserId]);
        } else {
            $stmt = $this->db->prepare('INSERT INTO scp_notify_links(user_id,connection_id) VALUES(?,?)');
            $stmt->execute([$authenticatedUserId, $result['id']]);
        }
        return $result['connectUrl']; // ส่งลิงก์ให้เจ้าของบัญชีเปิด
    }

    public function confirm(string $authenticatedUserId): void
    {
        $stmt = $this->db->prepare('SELECT connection_id FROM scp_notify_links WHERE user_id=?');
        $stmt->execute([$authenticatedUserId]);
        $id = $stmt->fetchColumn();
        if (!$id) throw new RuntimeException('สร้างลิงก์ก่อน');
        $state = $this->client->status($id);
        if ($state['status'] !== 'connected' || $state['externalId'] !== $authenticatedUserId || empty($state['recipientId'])) {
            throw new RuntimeException('ยังไม่ยืนยัน/ลิงก์หมดอายุ/รหัสบัญชีไม่ตรง');
        }
        $stmt = $this->db->prepare('UPDATE scp_notify_links SET recipient_id=?,connection_id=NULL WHERE user_id=? AND connection_id=?');
        $stmt->execute([$state['recipientId'], $authenticatedUserId, $id]);
        if ($stmt->rowCount() !== 1) throw new RuntimeException('มีการสร้างลิงก์ใหม่ กรุณาตรวจลิงก์ล่าสุด');
    }

    // เรียกใน transaction เดียวกับ INSERT การจอง ก่อน commit เท่านั้น
    public function enqueue(string $ownerId, string $eventId, string $name, string $detail, string $url = ''): bool
    {
        if (!$this->db->inTransaction()) throw new RuntimeException('บันทึก outbox ใน transaction ของรายการจริง');
        if ($eventId === '' || strlen($eventId) > 190) throw new RuntimeException('eventId ไม่ถูกต้อง');
        $stmt = $this->db->prepare('SELECT recipient_id FROM scp_notify_links WHERE user_id=?');
        $stmt->execute([$ownerId]);
        $recipient = $stmt->fetchColumn();
        if (!$recipient) return false; // ผู้ยังไม่เชื่อม: ไม่ส่งแทนไปผู้ดูแล
        $name = trim(str_replace(["\r", "\n"], ' ', $name));
        $body = implode("\n", [
            'สวัสดีครับ คุณ' . ($name ?: 'ผู้ใช้งาน'), // บรรทัด 1
            'บันทึกการจองเวรของคุณแล้ว',              // บรรทัด 2
            '',                                      // เว้นบรรทัด
            $detail,                                 // หลายบรรทัดจากต้นทางได้
            'ขอบคุณครับ',                             // บรรทัดท้าย
        ]);
        $payload = json_encode([
            'recipientId' => $recipient, 'eventId' => $eventId,
            'title' => 'จองเวรสำเร็จ', 'body' => $body, 'url' => $url,
        ], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        // eventId เป็น PRIMARY KEY: การยิงซ้ำไม่สร้างงานใหม่
        $stmt = $this->db->prepare('SELECT payload FROM scp_notify_outbox WHERE event_id=?');
        $stmt->execute([$eventId]);
        $previous = $stmt->fetchColumn();
        if ($previous !== false) {
            if ($previous !== $payload) throw new RuntimeException('eventId เดิมมีข้อมูลต่างกัน');
            return true;
        }
        $stmt = $this->db->prepare('INSERT INTO scp_notify_outbox(event_id,payload) VALUES(?,?)');
        $stmt->execute([$eventId, $payload]);
        return true;
    }

    // เรียกจาก cron หลังรายการจริง commit แล้ว จำกัด 10 งาน/ครั้ง
    public function flush(): int
    {
        if ($this->db->inTransaction()) throw new RuntimeException('อย่าส่ง HTTP ระหว่าง transaction การจอง');
        $now = time();
        $reset = $this->db->prepare("UPDATE scp_notify_outbox SET state='waiting' WHERE state='sending' AND claimed_at<?");
        $reset->execute([$now - 90]); // กู้ worker ที่ดับ ใช้ payload/eventId เดิม
        $stmt = $this->db->prepare("SELECT event_id,payload,attempts FROM scp_notify_outbox WHERE state='waiting' AND next_try<=? ORDER BY next_try LIMIT 10");
        $stmt->execute([$now]);
        $jobs = $stmt->fetchAll(PDO::FETCH_ASSOC);
        $sent = 0;
        foreach ($jobs as $job) {
            $claim = $this->db->prepare("UPDATE scp_notify_outbox SET state='sending',claimed_at=?,attempts=attempts+1 WHERE event_id=? AND state='waiting'");
            $claim->execute([$now, $job['event_id']]);
            if ($claim->rowCount() !== 1) continue;
            $status = null; $next = 0;
            try {
                $p = json_decode($job['payload'], true, 512, JSON_THROW_ON_ERROR);
                $this->client->send($p['recipientId'], $p['eventId'], $p['title'], $p['body'], $p['url']);
                $state = 'sent'; $sent++;
            } catch (Throwable $error) {
                $status = (string) $error->getCode();
                if ((int)$status === 404) {
                    // ผู้รับยกเลิกการเชื่อมแล้ว: ลบ recipient เดิม ให้เจ้าของบัญชีเชื่อมใหม่ ไม่ส่งซ้ำไปลิงก์ที่ตาย
                    $state = 'needs-link';
                    $forget = $this->db->prepare('UPDATE scp_notify_links SET recipient_id=NULL WHERE recipient_id=?');
                    $forget->execute([$p['recipientId'] ?? '']);
                } else {
                    $state = in_array((int)$status, [400,401,403,409], true) ? 'needs-review' : 'waiting';
                }
                $next = time() + min(300, 5 * (2 ** min((int)$job['attempts'] + 1, 6)));
            }
            $update = $this->db->prepare('UPDATE scp_notify_outbox SET state=?,next_try=?,last_status=? WHERE event_id=?');
            $update->execute([$state, $next, $status, $job['event_id']]);
        }
        return $sent;
    }
}
