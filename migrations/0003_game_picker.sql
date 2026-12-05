-- The game picker (05/12): a message in a server where members react to pick the games they want to be pinged for.
-- Additive only: two new tables and two new columns on subs (old rows keep working as before).

-- One game picker per server.
--   channel_id / message_id  where the picker message is (NULL until it is posted)
--   lock      1 = each member picks once (a short time to finish), then only staff can change their picks
--   dm        1 = the picker shows the "DM me" reaction (members also get DMs for the games they pick)
--   ping_all  1 = update posts also mention the All role (all_role_id)
--   all_emoji / dm_emoji  the reactions for "All games" and "DM me" (NULL = the defaults)
--   staff_role_id  besides Manage Server, this role may change members' picks (/updates picks)
--   made_channel_id  the channel PatchPing made itself (/updates setup create:True), so it isn't made twice
CREATE TABLE panels (
  guild_id TEXT PRIMARY KEY,
  channel_id TEXT,
  message_id TEXT,
  lock INTEGER NOT NULL DEFAULT 0,
  dm INTEGER NOT NULL DEFAULT 1,
  ping_all INTEGER NOT NULL DEFAULT 1,
  all_role_id TEXT,
  all_emoji TEXT,
  dm_emoji TEXT,
  staff_role_id TEXT,
  made_channel_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX panels_message ON panels (message_id);

-- A game's reaction on the picker (NULL = its default emoji), and whether it is shown there at all.
ALTER TABLE subs ADD COLUMN emoji TEXT;
ALTER TABLE subs ADD COLUMN on_panel INTEGER NOT NULL DEFAULT 1;

-- What each member picked on a server's picker.
--   picks     JSON array of game ids, or ["*all"] for "All games"
--   dm        1 = they reacted "DM me" (and their DMs were open)
--   dm_games  the DM subscriptions the picker added for them (only these are removed when they change their picks)
--   first_at  their first pick: with the lock on, picks are final LOCK_GRACE after it (src/panel.js)
--   by_staff  who last changed them from the dashboard or /updates picks (NULL = the member themselves)
CREATE TABLE panel_picks (
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT,
  picks TEXT NOT NULL DEFAULT '[]',
  dm INTEGER NOT NULL DEFAULT 0,
  dm_games TEXT NOT NULL DEFAULT '[]',
  first_at INTEGER,
  by_staff TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);
