-- Shuttle D1 schema, version 1 (docs/contracts.md section 11). Every query binds its values.
PRAGMA foreign_keys = ON;

CREATE TABLE videos (
  id               TEXT PRIMARY KEY CHECK (id GLOB 'v_*' AND length(id) = 24),
  slug             TEXT NOT NULL UNIQUE CHECK (length(slug) = 22),
  kind             TEXT NOT NULL CHECK (kind IN ('video', 'steps')),
  title            TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  status           TEXT NOT NULL CHECK (status IN ('recording', 'processing', 'ready')),
  media_key        TEXT,
  media_type       TEXT CHECK (media_type IN ('video/mp4', 'video/webm')),
  media_bytes      INTEGER NOT NULL DEFAULT 0,
  files_bytes      INTEGER NOT NULL DEFAULT 0,
  duration_ms      INTEGER NOT NULL DEFAULT 0,
  width            INTEGER NOT NULL DEFAULT 0,
  height           INTEGER NOT NULL DEFAULT 0,
  has_poster       INTEGER NOT NULL DEFAULT 0,
  has_transcript   INTEGER NOT NULL DEFAULT 0,
  has_pattern      INTEGER NOT NULL DEFAULT 0,
  step_count       INTEGER NOT NULL DEFAULT 0,
  password_verifier TEXT,              -- base64url SHA-256(derived key || PASSWORD_PEPPER), 32 bytes
  password_salt    TEXT,               -- base64url, 16 bytes
  password_iter    INTEGER,
  password_version INTEGER NOT NULL DEFAULT 0,
  expires_at       INTEGER,            -- epoch ms
  revoked_at       INTEGER,            -- epoch ms
  allow_download   INTEGER NOT NULL DEFAULT 0,
  view_count       INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX videos_by_created ON videos (created_at DESC, id);

CREATE TABLE retired_slugs (
  slug       TEXT PRIMARY KEY,
  video_id   TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  retired_at INTEGER NOT NULL
);

CREATE TABLE uploads (
  id            TEXT PRIMARY KEY CHECK (id GLOB 'u_*' AND length(id) = 24),
  video_id      TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  r2_key        TEXT NOT NULL,
  r2_upload_id  TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  hide_previous INTEGER NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('open', 'complete', 'aborted')),
  created_at    INTEGER NOT NULL
);
CREATE INDEX uploads_by_video ON uploads (video_id, state);

CREATE TABLE upload_parts (
  upload_id TEXT NOT NULL REFERENCES uploads (id) ON DELETE CASCADE,
  n         INTEGER NOT NULL CHECK (n BETWEEN 1 AND 10000),
  etag      TEXT NOT NULL,
  size      INTEGER NOT NULL,
  PRIMARY KEY (upload_id, n)
);

CREATE TABLE files (
  video_id TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  name     TEXT NOT NULL,
  bytes    INTEGER NOT NULL,
  PRIMARY KEY (video_id, name)
);

CREATE TABLE segments (
  video_id    TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  n           INTEGER NOT NULL CHECK (n BETWEEN 0 AND 999),
  start_ms    INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (video_id, n)
);

CREATE TABLE views (
  video_id TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  day      TEXT NOT NULL,             -- 'YYYY-MM-DD' UTC
  visitor  TEXT NOT NULL,             -- hex HMAC, 32 chars
  PRIMARY KEY (video_id, day, visitor)
);

CREATE TABLE view_salts (
  day  TEXT PRIMARY KEY,
  salt TEXT NOT NULL                  -- base64url, 32 random bytes
);

CREATE TABLE unlock_failures (
  video_id     TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  window_start INTEGER NOT NULL,      -- epoch ms floored to 15 min
  count        INTEGER NOT NULL,
  PRIMARY KEY (video_id, window_start)
);

CREATE TABLE ai_usage (
  day     TEXT PRIMARY KEY,
  seconds INTEGER NOT NULL
);
