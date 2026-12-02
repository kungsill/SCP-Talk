<?php
// ใช้กับ worker ส่วนตัวเท่านั้น; route ในเว็บควรส่ง PDO เดิมจาก config ของเว็บ
require_once __DIR__ . '/integration.php';
foreach (['SCP_PDO_DSN','SCP_PDO_USER','SCP_PDO_PASSWORD','SCP_NOTIFY_URL','SCP_NOTIFY_TOKEN'] as $key) {
    if (getenv($key) === false) throw new RuntimeException('ยังไม่ได้ตั้งค่า ' . $key);
}
$pdo = new PDO(getenv('SCP_PDO_DSN'), getenv('SCP_PDO_USER'), getenv('SCP_PDO_PASSWORD'), [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_EMULATE_PREPARES => false,
]);
$client = new SCPNotify(getenv('SCP_NOTIFY_URL'), getenv('SCP_NOTIFY_TOKEN'));
$notify = new SCPNotifyIntegration($pdo, $client);
