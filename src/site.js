// Links shared by the bot and the website.
// Invite permissions (05/12, the game picker): View Channels (1024) + Send Messages (2048) + Embed Links (16384)
// + Add Reactions (64) + Manage Messages (8192: tidy members' reactions on the picker) + Read Message History (65536:
// reacting on the picker) + Manage Channels (16: make the update channel) + Manage Roles (268435456: make the game
// roles and give them) = 268528720.
// With role pings for roles that aren't "mentionable by everyone": + Mention @everyone, @here and All Roles (131072).
export const PERMS = {
  MANAGE_CHANNELS: 16n, ADD_REACTIONS: 64n, VIEW_CHANNEL: 1024n, SEND_MESSAGES: 2048n, MANAGE_MESSAGES: 8192n, EMBED_LINKS: 16384n,
  READ_MESSAGE_HISTORY: 65536n, MENTION_EVERYONE: 131072n, MANAGE_ROLES: 268435456n, MANAGE_GUILD: 32n, ADMINISTRATOR: 8n,
  CREATE_PUBLIC_THREADS: 1n << 35n, CREATE_PRIVATE_THREADS: 1n << 36n, SEND_MESSAGES_IN_THREADS: 1n << 38n,
  PIN_MESSAGES: 1n << 51n, // pinning the game picker (Discord split it from Manage Messages in 2025)
};
export const PERM_NAMES = {
  MANAGE_CHANNELS: 'Manage Channels', ADD_REACTIONS: 'Add Reactions', VIEW_CHANNEL: 'View Channels', SEND_MESSAGES: 'Send Messages',
  MANAGE_MESSAGES: 'Manage Messages', EMBED_LINKS: 'Embed Links', READ_MESSAGE_HISTORY: 'Read Message History', MANAGE_ROLES: 'Manage Roles',
  PIN_MESSAGES: 'Pin Messages',
};
export const INVITE_PERMS = 2251800082213968, INVITE_PERMS_PINGS = 2251800082345040; // 06/12: + Pin Messages (1 << 51, needed to pin since Feb 2026)
export const inviteUrl = (appId, pings = false) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot+applications.commands&permissions=${pings ? INVITE_PERMS_PINGS : INVITE_PERMS}&integration_type=0`;
// the same invite for one server (it asks again for the permissions above; the bot keeps its settings)
export const reinviteUrl = (appId, gid) => `${inviteUrl(appId)}&guild_id=${gid}&disable_guild_select=true`;
export const userInstallUrl = (appId) => `https://discord.com/oauth2/authorize?client_id=${appId}&integration_type=1&scope=applications.commands`;
export const siteOf = (env, origin) => String(env.SITE_URL || origin || '').replace(/\/+$/, '');
