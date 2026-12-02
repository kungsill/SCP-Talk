-- ตารางใหม่สำหรับป้องกัน replay ของตัวเชื่อม ไม่เปลี่ยน users/bookings
CREATE TABLE scp_assistant_nonces (
 nonce VARCHAR(72) PRIMARY KEY,
 expires_at BIGINT NOT NULL,
 INDEX scp_assistant_nonce_expiry(expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
