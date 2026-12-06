-- /updates latest (06/12): re-send each game's latest update, marked as old. Additive only: two new columns.
--   last_post     the last update message of this game (JSON): { key, title, url, embed, how }
--                 embed = the message exactly as it was posted; how = 'released' (last_post_at is the source's own
--                 release time), 'seen' (when PatchPing first saw it) or 'before' (it was already out when PatchPing
--                 started following the game: last_post_at is that moment)
--   last_post_at  when that update dropped (ms), see `how`
-- Written by the cron each time it records a new update, and by /updates latest when it had to rebuild the message
-- from the source (games whose last update came before this column existed). Never used to decide what is new.
ALTER TABLE sources ADD COLUMN last_post TEXT;
ALTER TABLE sources ADD COLUMN last_post_at INTEGER;
