-- Round 2 (08/12, the owner: "a way to make it stop sending DMs in a Discord server, a way to leave servers I added it
-- to ... even stop pings, not just DMs"). Additive only: five new columns and one index. Nothing existing changes;
-- the one UPDATE below only fills the new dm_subs.via_server column.

-- The staff's server switches (/updates server, the dashboard's "Server switches"):
--   dms_off    1 = "DMs from this server: off": PatchPing sends no DM that comes from this server (the game picker's
--              "DM me" games, its hello DM, /updates test where:dm used here). Games a member turned on in their own
--              DM games (/mysettings, /updates dm, their page) are theirs and keep coming.
--   pings_off  1 = "Pings in this server: off": update posts still go to the channels, mentioning nobody (no role,
--              no All role, never @everyone / @here).
ALTER TABLE guilds ADD COLUMN dms_off INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guilds ADD COLUMN pings_off INTEGER NOT NULL DEFAULT 0;

-- Where a DM game came from: the server whose game picker added it ("DM me"), NULL = the person's own (turned on by
-- hand). A game turned on by hand becomes their own (via_server = NULL), whatever added it first.
ALTER TABLE dm_subs ADD COLUMN via_server TEXT;
UPDATE dm_subs SET via_server = (
  SELECT p.guild_id FROM panel_picks p, json_each(p.dm_games) j
  WHERE p.user_id = dm_subs.user_id AND p.dm = 1 AND j.value = dm_subs.source_id ORDER BY p.updated_at DESC LIMIT 1
) WHERE via_server IS NULL;
CREATE INDEX dm_subs_via ON dm_subs (via_server);

-- A member's own "Pings here: off" (/mysettings in a server): their game roles there are taken away (so role pings
-- don't reach them) and their picks are kept, so "on" gives the same roles back.
ALTER TABLE panel_picks ADD COLUMN pings_off INTEGER NOT NULL DEFAULT 0;

-- /updates leave (or "Leave server" on the website): who made PatchPing leave, when. The server's settings are kept
-- 30 days (like a server that removed the bot): adding PatchPing back within that time brings them back.
ALTER TABLE guilds ADD COLUMN left_by TEXT;
