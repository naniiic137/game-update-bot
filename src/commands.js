// The slash command, as registered with Discord (scripts/register.mjs). One command, /updates, with subcommands.
// It works in servers (where the bot was added) and in DMs with the bot
// (integration_types 0 = server install, 1 = user install; contexts 0 = server, 1 = DM with the bot, 2 = other DMs).
// 05/12: admins only in servers. default_member_permissions = Manage Server (32): members without it don't even see
// /updates in a server (Administrators always do). A server owner can change that in Server Settings > Integrations >
// PatchPing, but the bot checks Manage Server / Administrator itself on every command, menu, button and autocomplete
// in a server anyway (src/interactions.js). In DMs with the bot, everyone can use /updates dm, test where:dm and help.
const TEXT_CHANNELS = [0, 5]; // text, announcement
const game = (required = false, description = 'The game') => ({ type: 3, name: 'game', description, required, autocomplete: true });
export const MANAGE_GUILD = String(1 << 5); // "32"

export const COMMAND = {
  name: 'updates',
  description: 'Game update alerts: games, channels, pings, DMs',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  default_member_permissions: MANAGE_GUILD,
  options: [
    { type: 1, name: 'setup', description: 'Pick the channel where game updates are posted',
      options: [{ type: 7, name: 'channel', description: 'Where to post (default: this channel)', channel_types: TEXT_CHANNELS }] },
    { type: 1, name: 'games', description: 'Turn games on or off for this server' },
    { type: 1, name: 'add', description: 'Add any Steam game, or an RSS / Atom feed',
      options: [
        { type: 3, name: 'steam', description: 'A Steam game: its name, app id or store link', autocomplete: true, max_length: 200 },
        { type: 3, name: 'feed', description: 'An RSS or Atom feed link (https://...)', max_length: 500 },
        { type: 3, name: 'only', description: 'Steam games: which posts to announce',
          choices: [{ name: 'Patch notes and updates (default)', value: 'patch' }, { name: 'All official news', value: 'all' }] },
        { type: 3, name: 'name', description: 'A name to show for it (optional)', max_length: 80 },
        { type: 3, name: 'filter', description: 'Feeds: only posts whose title has this word', max_length: 40 },
      ] },
    { type: 1, name: 'channel', description: "Give a game its own channel (empty = the server's channel)",
      options: [game(true), { type: 7, name: 'channel', description: "Its channel (leave empty for the server's channel)", channel_types: TEXT_CHANNELS }] },
    { type: 1, name: 'ping', description: 'Mention a role when a game updates (empty = no ping)',
      options: [game(true), { type: 8, name: 'role', description: 'The role to mention (leave empty for no ping)' }] },
    { type: 1, name: 'test', description: 'Send a test update: in the channel, with its ping, or to your DMs',
      options: [
        game(false, 'Which game (optional)'),
        { type: 5, name: 'ping', description: "True: really mention the game's ping role in the test" },
        { type: 3, name: 'where', description: 'Where to send it (default: the update channel)',
          choices: [{ name: 'The update channel', value: 'channel' }, { name: 'My DMs (a test DM to you)', value: 'dm' }] },
      ] },
    { type: 1, name: 'list', description: 'What this server follows, and where it is posted' },
    { type: 1, name: 'web', description: 'Get a private link to manage this server on the website',
      options: [{ type: 5, name: 'revoke', description: 'Cancel every older link for this server first' }] },
    { type: 1, name: 'dm', description: 'Get game updates in your DMs', options: [game(false, 'Turn one game on or off (empty = show all)')] },
    { type: 1, name: 'help', description: 'How the bot works' },
  ],
};
export const COMMANDS = [COMMAND];
