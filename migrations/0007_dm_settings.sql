-- A member's own DM settings (08/12, the owner: "he keeps sending me DMs and I don't know how to turn it off").
-- Additive only: two new tables. Nothing existing changes.

-- "Stop these DMs": one switch per person, for every DM PatchPing sends (update DMs, test DMs, the "DM me" hello,
-- /updates latest in DMs), from every server. Their DM games are kept, so "Turn DMs back on" brings them back.
--   off     1 = PatchPing sends this person no DM at all (src/dm.js checks it before every DM)
--   off_at  when they turned DMs off
CREATE TABLE dm_prefs (
  user_id TEXT PRIMARY KEY,
  off INTEGER NOT NULL DEFAULT 0,
  off_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- "Mute <game>" (a button on an update DM): that game no longer comes to their DMs, and a server's game picker
-- ("DM me") doesn't add it back. Turning the game on again in their DM games (/mysettings, /updates dm, the website)
-- lifts the mute.
CREATE TABLE dm_mutes (
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source_id)
);
