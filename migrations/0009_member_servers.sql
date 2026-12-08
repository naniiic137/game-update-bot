-- Web round 3 (08/12, the owner: "add the controls to the website"). Additive only: one new column.
-- "Sign in with Discord" already reads the person's servers (scope `guilds`) and keeps the ones they MANAGE in
-- web_sessions.guilds. member_guilds keeps every server they are in (id, name, icon; at most 200), so their personal
-- page can list the servers where they can pick their games, even before they used the game picker there. Only
-- servers PatchPing is in are ever shown, and Discord is asked again (the bot reads the member) before any change.
ALTER TABLE web_sessions ADD COLUMN member_guilds TEXT NOT NULL DEFAULT '[]';
