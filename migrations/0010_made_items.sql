-- Leaving a server cleans up after itself (08/12, the owner: "when PatchPing leaves a server, it should delete the
-- channels and roles it created, and then leave, so nothing of it is left in the server"). Additive only.
-- made_items: every channel, category and role PatchPing itself CREATED in a server (never one the staff made and only
-- picked for PatchPing, and never a role it reused because one of that name was already there). Leaving deletes these.
CREATE TABLE made_items (
  guild_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL,          -- 'channel' | 'category' | 'role'
  name TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, item_id)
);
-- Before today only the two channels were recorded (panels.made_channel_id: "Make channel" / /updates setup
-- create:True; panels.picker_channel_id: the picker's own channel). Both columns are only ever set by the code that
-- made the channel, so they are certain. Roles made before today were not recorded: they are left (and listed).
INSERT OR IGNORE INTO made_items (guild_id, item_id, kind, name, created_at)
  SELECT guild_id, made_channel_id, 'channel', 'game-updates', updated_at FROM panels WHERE made_channel_id IS NOT NULL;
INSERT OR IGNORE INTO made_items (guild_id, item_id, kind, name, created_at)
  SELECT guild_id, picker_channel_id, 'channel', '🎮・pick-your-games', updated_at FROM panels WHERE picker_channel_id IS NOT NULL;
