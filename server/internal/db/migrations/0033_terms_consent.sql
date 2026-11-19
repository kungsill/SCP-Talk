-- Which version of the terms and privacy notice each person accepted, and when.
ALTER TABLE users ADD COLUMN terms_version TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN terms_accepted_at BIGINT;
