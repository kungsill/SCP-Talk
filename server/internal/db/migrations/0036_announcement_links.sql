-- Web links attached to an announcement: [{"url":"...","title":"..."}].
ALTER TABLE announcements ADD COLUMN links TEXT NOT NULL DEFAULT '[]';
