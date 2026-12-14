-- Unlock lockout per network (security review M1) and storage reservations (L2).

-- Failed unlocks are counted per video and per network: `scope` is '*' for the per-video
-- backstop (every network together) or a keyed hash of the visitor's /24 or /48 network, so one
-- network can lock only itself out. The rows only live for one 15-minute window and a day at most,
-- so the old table is replaced, not migrated.
DROP TABLE unlock_failures;
CREATE TABLE unlock_failures (
  video_id     TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  window_start INTEGER NOT NULL,      -- epoch ms floored to 15 min
  scope        TEXT NOT NULL DEFAULT '*', -- '*' or 32 hex of HMAC(PASSWORD_PEPPER, network prefix)
  count        INTEGER NOT NULL,
  PRIMARY KEY (video_id, window_start, scope)
);

-- Bytes promised to a request that is still writing to R2. Counted in the storage totals, taken in
-- one conditional INSERT so two requests cannot both pass the cap check, and deleted when the
-- request finishes or fails (the daily clean-up removes any left by a crash).
CREATE TABLE storage_reservations (
  id         TEXT PRIMARY KEY,
  video_id   TEXT NOT NULL REFERENCES videos (id) ON DELETE CASCADE,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX storage_reservations_video ON storage_reservations (video_id);
