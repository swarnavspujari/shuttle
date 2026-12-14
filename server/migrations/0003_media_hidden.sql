-- A shared link that a trim has hidden stays hidden (security review B): the flag is set when an
-- upload with hidePrevious starts and cleared only when an upload completes (the trimmed file is in
-- place) or the owner aborts the hiding upload. The daily clean-up aborting a stale hiding upload
-- leaves it set, so the untrimmed copy is never served again by accident.
ALTER TABLE videos ADD COLUMN media_hidden INTEGER NOT NULL DEFAULT 0;
