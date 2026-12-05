-- Optional "Sign in with Discord" on the website (only used when the DISCORD_CLIENT_SECRET secret is set).
-- One row per signed-in browser. id = SHA-256 of the cookie's random value (the cookie itself is never stored).
-- guilds = the servers the person could manage when they signed in (JSON: [{ id, name, icon }]); opening a server's
-- dashboard checks the person's permissions again with Discord. Discord's access token is never kept.
CREATE TABLE web_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT,
  avatar TEXT,
  guilds TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX web_sessions_expires ON web_sessions (expires_at);
