-- Optional media retention (docs/contracts.md 10.8). Additive: every column has a default, so a
-- database with rows keeps working and a 0.2 extension never sees a difference.

-- Pin: a pinned video's media is never removed by the retention rule.
ALTER TABLE videos ADD COLUMN keep_media INTEGER NOT NULL DEFAULT 0;
-- When the daily clean-up removed this video's media (epoch ms, like every *_at column). NULL = the
-- media was never removed. The Pattern, step pictures, transcript and poster stay.
ALTER TABLE videos ADD COLUMN media_removed_at INTEGER;

-- One row (id = 1) of owner settings. remove_media_after_days NULL = never (the default).
CREATE TABLE owner_settings (
  id                      INTEGER PRIMARY KEY CHECK (id = 1),
  remove_media_after_days INTEGER CHECK (remove_media_after_days IS NULL OR remove_media_after_days IN (30, 90, 365)),
  updated_at              INTEGER NOT NULL
);
INSERT INTO owner_settings (id, remove_media_after_days, updated_at) VALUES (1, NULL, 0);
