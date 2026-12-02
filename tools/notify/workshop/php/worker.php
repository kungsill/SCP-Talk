<?php
// รันโดย cron/Task Scheduler เท่านั้น ไม่เปิด URL ให้บุคคลทั่วไปสั่งส่ง
if (PHP_SAPI !== 'cli') { http_response_code(403); exit('CLI only'); }
try {
    require_once __DIR__ . '/bootstrap.example.php';
    echo 'Accepted messages: ' . $notify->flush() . PHP_EOL;
} catch (Throwable $error) {
    // ไม่พิมพ์ DSN/รหัสผ่าน/token หรือ payload ส่วนบุคคลลง output
    fwrite(STDERR, 'Notify worker failed; check server configuration and database.' . PHP_EOL);
    exit(1);
}
