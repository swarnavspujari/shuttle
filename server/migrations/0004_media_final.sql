-- Whether the file the link serves is the finished one. The extension streams a copy while it
-- records (H.264 in WebM, which Safari and iPhone cannot play) and later replaces it with a
-- remuxed MP4; its completion says `final` for the replacement. The viewer uses this flag to show
-- "almost ready" instead of a player that cannot start. Rows from before this migration are final.
ALTER TABLE videos ADD COLUMN media_final INTEGER NOT NULL DEFAULT 1;
