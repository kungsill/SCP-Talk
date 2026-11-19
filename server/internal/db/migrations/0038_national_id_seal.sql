-- The national ID, encrypted with a key that is not in the database, for
-- hospital systems keyed by it (online-training records). Logins still use
-- only users.login_key (an HMAC).
ALTER TABLE users ADD COLUMN national_id_enc TEXT;
