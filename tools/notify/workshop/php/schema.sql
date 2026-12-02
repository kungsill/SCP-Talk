-- รันในฐานข้อมูล MySQL/MariaDB ของต้นทางผ่านเครื่องมือผู้ดูแล ก่อนเรียก integration.php
-- ไม่เปลี่ยนตาราง users เดิม: เก็บ mapping แยกตามรหัสบัญชีต้นทาง
CREATE TABLE scp_notify_links (
  user_id VARCHAR(160) PRIMARY KEY,
  connection_id VARCHAR(100) NULL,
  recipient_id VARCHAR(100) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE scp_notify_outbox (
  event_id VARCHAR(190) PRIMARY KEY,
  payload LONGTEXT NOT NULL,
  state VARCHAR(30) NOT NULL DEFAULT 'waiting',
  attempts INT NOT NULL DEFAULT 0,
  next_try BIGINT NOT NULL DEFAULT 0,
  claimed_at BIGINT NOT NULL DEFAULT 0,
  last_status VARCHAR(30) NULL,
  INDEX scp_outbox_state (state, next_try)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
