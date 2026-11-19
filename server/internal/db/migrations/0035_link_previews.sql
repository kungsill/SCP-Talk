-- Title, description and picture of web pages sent in chats (cached).
CREATE TABLE link_previews (
    url        TEXT PRIMARY KEY,
    data       TEXT NOT NULL DEFAULT '',
    fetched_at BIGINT NOT NULL
);
