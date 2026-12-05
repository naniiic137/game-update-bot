-- Game Update Bot, multi-server (Cloudflare D1). Times are milliseconds since 1970 (UTC).

-- A server that added the bot. channel_id = where updates go unless a game has its own channel.
-- link_gen goes up when the server's website links are cancelled (/updates web revoke:true): older links stop working.
-- removed_at: Discord confirmed the bot is no longer in the server; nothing is sent, rows are purged after 30 days.
CREATE TABLE guilds (
  id TEXT PRIMARY KEY,
  channel_id TEXT,
  link_gen INTEGER NOT NULL DEFAULT 0,
  fail_streak INTEGER NOT NULL DEFAULT 0,
  removed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One row per game that is followed by someone: the catalogue games (src/catalog.js) are written here the first time
-- someone turns them on; games added with /updates add (any Steam game, any RSS/Atom feed) are created here.
-- Each source is read once per check, whatever the number of servers following it.
--   state   the last seen version / item (JSON), like the old version_data.json entry
--   seen    the update keys already announced (JSON array, newest last, capped): nothing is ever posted twice
--   primed  0 until the first read: that read only saves what is there, it never posts
CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  added_by TEXT,
  state TEXT,
  seen TEXT NOT NULL DEFAULT '[]',
  primed INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER NOT NULL DEFAULT 0,
  last_check INTEGER,
  last_change INTEGER,
  fails INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL
);

-- A server following a game. channel_id / role_id: this game's own channel and the role to mention (both optional).
CREATE TABLE subs (
  guild_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  channel_id TEXT,
  role_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, source_id)
);
CREATE INDEX subs_source ON subs (source_id, enabled);

-- Personal DM subscriptions (/updates dm, or the personal page).
CREATE TABLE dm_users (
  user_id TEXT PRIMARY KEY,
  dm_channel_id TEXT,
  blocked_at INTEGER,
  link_gen INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE dm_subs (
  user_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source_id)
);
CREATE INDEX dm_subs_source ON dm_subs (source_id);

-- Every update found (one per source and key, never twice), with the ready message.
CREATE TABLE updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  ukey TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  embed TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (source_id, ukey)
);
CREATE INDEX updates_recent ON updates (source_id, created_at);

-- The outbox: one row per update and target (a channel, or a person for a DM). UNIQUE = never the same update twice
-- to the same place. status: queued, sent, failed (gave up, logged), dropped (too old or the server is gone).
CREATE TABLE deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  update_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  guild_id TEXT,
  target TEXT NOT NULL,
  role_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  UNIQUE (update_id, kind, target)
);
CREATE INDEX deliveries_due ON deliveries (status, next_at);
CREATE INDEX deliveries_sent ON deliveries (status, sent_at);

-- What went wrong, per server (or per person for DMs): shown in /updates list and on the website.
CREATE TABLE failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT,
  user_id TEXT,
  source_id TEXT,
  target TEXT,
  error TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX failures_guild ON failures (guild_id, at);
CREATE INDEX failures_user ON failures (user_id, at);

-- Short waits (the test button, ...): key → until (ms).
CREATE TABLE cooldowns (
  k TEXT PRIMARY KEY,
  until INTEGER NOT NULL
);
