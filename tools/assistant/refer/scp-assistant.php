<?php
// วาง api/scp-assistant.php ใน Refer; ตั้ง env SCP_ASSISTANT_BRIDGE_REFER ฝั่ง PHP
// endpoint นี้อ่านเฉพาะการจองของเจ้าของบัญชีที่ผู้ดูแล SCP ยืนยันแล้ว ไม่รับคำสั่งเขียน
header('Content-Type: application/json; charset=utf-8');
function bridgeReject(int $status): void { http_response_code($status); echo json_encode(['error'=>'bridge request rejected']); exit; }
if ($_SERVER['REQUEST_METHOD'] !== 'POST') bridgeReject(405);
$secret = getenv('SCP_ASSISTANT_BRIDGE_REFER') ?: '';
// Optional private file outside the document root for PHP hosts without per-site environment support.
if ($secret === '') {
 $private = dirname(__DIR__,2).'/scp-assistant-private.php';
 if (is_file($private)) { $value=require $private; if(is_string($value))$secret=$value; }
}
if (strlen($secret) < 32) bridgeReject(503);
$raw = file_get_contents('php://input', false, null, 0, 16385);
if ($raw === false || strlen($raw) > 16384) bridgeReject(413);
$stamp = $_SERVER['HTTP_X_SCP_TIMESTAMP'] ?? '';
$nonce = $_SERVER['HTTP_X_SCP_NONCE'] ?? '';
$signature = $_SERVER['HTTP_X_SCP_SIGNATURE'] ?? '';
if (!preg_match('/^\d{10}$/D', $stamp) || abs(time()-(int)$stamp)>120 || !preg_match('/^[a-f0-9-]{36}$/D',$nonce) || !preg_match('/^[a-f0-9]{64}$/D',$signature)) bridgeReject(403);
if (!hash_equals(hash_hmac('sha256', $stamp."\n".$nonce."\n".$raw, $secret), $signature)) bridgeReject(403);
try {
 $input = json_decode($raw,true,32,JSON_THROW_ON_ERROR);
 if (($input['version']??0)!==1 || ($input['operation']??'')!=='roster' || !is_string($input['actor']??null) || !preg_match('/^[1-9]\d{0,15}$/D',$input['actor'])) bridgeReject(400);
 $from = (string)($input['from']??''); $to=(string)($input['to']??'');
 $start=DateTimeImmutable::createFromFormat('!Y-m-d',$from,new DateTimeZone('UTC'));
 $end=DateTimeImmutable::createFromFormat('!Y-m-d',$to,new DateTimeZone('UTC'));
 if (!$start||!$end||$start->format('Y-m-d')!==$from||$end->format('Y-m-d')!==$to||$to<$from||$end->getTimestamp()-$start->getTimestamp()>31*86400) bridgeReject(400);
 require_once __DIR__.'/../includes/db.php';
 ini_set('display_errors','0');
 $pdo->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
 $clear=$pdo->prepare('DELETE FROM scp_assistant_nonces WHERE expires_at<?');$clear->execute([time()]);
 try{$claim=$pdo->prepare('INSERT INTO scp_assistant_nonces(nonce,expires_at) VALUES(?,?)');$claim->execute([$nonce,time()+300]);}catch(PDOException $error){bridgeReject(409);}
 $user=$pdo->prepare('SELECT id FROM users WHERE id=? AND is_active=1');$user->execute([(int)$input['actor']]);if(!$user->fetchColumn())bridgeReject(403);
 // วันในฐานเดิมอาจเก็บปี ค.ศ./พ.ศ. ปรับเฉพาะตัวกรองวันที่ ไม่มีการแก้ข้อมูลเดิม
 $date="STR_TO_DATE(CONCAT(CASE WHEN booking_year>2400 THEN booking_year-543 ELSE booking_year END,'-',LPAD(booking_month,2,'0'),'-',LPAD(booking_day,2,'0')),'%Y-%m-%d')";
 $stmt=$pdo->prepare("SELECT booking_year,booking_month,booking_day,time_slot FROM bookings WHERE user_id=? AND $date BETWEEN ? AND ? ORDER BY $date,time_slot LIMIT 124");
 $stmt->execute([(int)$input['actor'],$from,$to]);$items=[];
 $hours=['เช้า'=>['08:30','16:30'],'บ่าย'=>['16:30','00:30'],'ดึก'=>['00:30','08:30']];
 foreach($stmt->fetchAll(PDO::FETCH_ASSOC) as $row){$year=(int)$row['booking_year'];if($year>2400)$year-=543;$slot=(string)$row['time_slot'];$clock=$hours[$slot]??['',''];$items[]=['date'=>sprintf('%04d-%02d-%02d',$year,$row['booking_month'],$row['booking_day']),'label'=>'เวรรีเฟอร์ '.$slot,'start'=>$clock[0],'end'=>$clock[1],'status'=>'การจองใน Refer'];}
 echo json_encode(['actor'=>$input['actor'],'items'=>$items],JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR);
} catch(Throwable $error){ bridgeReject(503); }
