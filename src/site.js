// Links shared by the bot and the website.
// Invite permissions: View Channels (1024) + Send Messages (2048) + Embed Links (16384) = 19456.
// With role pings for roles that aren't "mentionable by everyone": + Mention @everyone, @here and All Roles (131072).
export const PERMS = { VIEW_CHANNEL: 1024n, SEND_MESSAGES: 2048n, EMBED_LINKS: 16384n, MENTION_EVERYONE: 131072n, MANAGE_GUILD: 32n, ADMINISTRATOR: 8n };
export const INVITE_PERMS = 19456, INVITE_PERMS_PINGS = 150528;
export const inviteUrl = (appId, pings = false) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot+applications.commands&permissions=${pings ? INVITE_PERMS_PINGS : INVITE_PERMS}&integration_type=0`;
export const userInstallUrl = (appId) => `https://discord.com/oauth2/authorize?client_id=${appId}&integration_type=1&scope=applications.commands`;
export const siteOf = (env, origin) => String(env.SITE_URL || origin || '').replace(/\/+$/, '');
