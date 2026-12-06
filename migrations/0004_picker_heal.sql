-- The game picker heals itself (06/12). Additive only: one new table and one new column on panels.

-- Members whose roles or reactions may not match their saved picks yet ("to fix"). A row is written in the same
-- batch as their new picks, before PatchPing calls Discord, and removed once Discord matches; a change that still
-- fails (Discord asked to slow down for too long, a role above PatchPing...) stays here and is tried again by the
-- gateway listener (its alarm, and the 5-minute cron poke), with a growing wait, for 24 hours at most.
--   mode       'fix' = make Discord match the saved picks; 'repair' = the one-time repair: decide their picks from the
--              roles they hold first (src/panel.js, derivePicks), then the same
--   reactions  JSON array of emoji (as stored on the picker) of theirs that may need removing: each is checked against
--              their picks when it is their turn (a reaction that matches a pick is never removed)
--   tries / next_at / first_at / error   how many tries failed, when the next one is due, since when they are on the
--              list (24 hours later PatchPing gives up and says so in the server's problems), the last reason
CREATE TABLE panel_heal (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'fix',
  reactions TEXT NOT NULL DEFAULT '[]',
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  error TEXT,
  PRIMARY KEY (guild_id, user_id)
);
CREATE INDEX panel_heal_due ON panel_heal (next_at);

-- When the one-time repair of a picker's members ran (NULL = not yet: the listener runs it once, for the pickers
-- posted before 06/12/2026; pickers made from now on start with it set).
ALTER TABLE panels ADD COLUMN repaired_at INTEGER;
