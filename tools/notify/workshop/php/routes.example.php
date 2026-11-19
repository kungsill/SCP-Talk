<?php
// นี่เป็นตัวอย่างจุดต่อ ไม่ใช่ route สาธารณะที่เปิดใช้ได้ทันที
// 1. require config/session/CSRF/auth ของเว็บไซต์คุณก่อน
// 2. สร้าง $pdo และ $currentUserId จากบัญชีที่ยืนยันเจ้าของแล้ว
// 3. ใน Refer อย่าให้ผู้ใช้เลือกชื่อคนอื่นเพื่อสร้าง $currentUserId
require_once __DIR__ . '/integration.php';

// หยุดไว้ถ้าผู้พัฒนายังไม่ได้เชื่อมตัวแปรจากเว็บจริง
if (!isset($pdo, $currentUserId)) throw new RuntimeException('เชื่อม PDO และผู้ใช้ที่ตรวจแล้วก่อน');
$client = new SCPNotify(getenv('SCP_NOTIFY_URL'), getenv('SCP_NOTIFY_TOKEN'));
$notify = new SCPNotifyIntegration($pdo, $client);

// ใน route POST /scp/connect ที่ตรวจ session/CSRF:
// $url = $notify->begin((string)$currentUserId);
// ส่ง $url ให้ frontend เปิด แล้วกลับมากดปุ่มตรวจสถานะ

// ใน route POST /scp/confirm ที่ตรวจ session/CSRF:
// $notify->confirm((string)$currentUserId);

// ใน transaction เดิมของ api/book.php หลัง INSERT การจองและได้ $bookingId:
// $notify->enqueue((string)$userId, 'booking:' . $bookingId . ':created:' . $userId,
//     $user['display_name'], implode("\n", ['วันที่: 25 พฤศจิกายน', 'เวร: เช้า']),
//     'https://refer.kpsnana.com/my.php');
// $pdo->commit(); // commit ของรายการจริง แล้วให้ cron ส่งภายหลัง

// ในไฟล์ cron แยก ซึ่ง require config + สร้าง PDO/client/integration แล้ว:
// $notify->flush();
