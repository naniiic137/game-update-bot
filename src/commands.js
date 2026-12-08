// The slash command, as registered with Discord (scripts/register.mjs). One command, /updates, with subcommands.
// It works in servers (where the bot was added) and in DMs with the bot
// (integration_types 0 = server install, 1 = user install; contexts 0 = server, 1 = DM with the bot, 2 = other DMs).
// 05/12: admins only in servers. default_member_permissions = Manage Server (32): members without it don't even see
// /updates in a server (Administrators always do). A server owner can change that in Server Settings > Integrations >
// PatchPing, but the bot checks Manage Server / Administrator itself on every command, menu, button and autocomplete
// in a server anyway (src/interactions.js). In DMs with the bot, everyone can use /updates dm, test where:dm, latest
// (their DM games) and help.
// The game picker's staff role may use /updates picks (shown to them only if the owner allows it in Integrations).
const TEXT_CHANNELS = [0, 5]; // text, announcement
const game = (required = false, description = 'The game') => ({ type: 3, name: 'game', description, required, autocomplete: true });
export const MANAGE_GUILD = String(1 << 5); // "32"
const ON_OFF = [{ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }];

export const COMMAND = {
  name: 'updates',
  description: 'Game update alerts: games, channels, pings, DMs',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  default_member_permissions: MANAGE_GUILD,
  options: [
    { type: 1, name: 'setup', description: 'Pick the channel where game updates are posted',
      options: [
        { type: 7, name: 'channel', description: 'Where to post (default: this channel)', channel_types: TEXT_CHANNELS },
        { type: 5, name: 'create', description: 'True: make a new #game-updates channel (members read and react, never type)' },
        { type: 5, name: 'category', description: 'With create: put it in a new "Game updates" category' },
      ] },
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
      options: [game(true), { type: 8, name: 'role', description: 'The role to mention (leave empty for no ping)' },
        { type: 5, name: 'make', description: 'True: make a new role for it ("Fortnite updates") and use that' }] },
    { type: 1, name: 'test', description: 'Send a test update: in the channel, with its ping, or to your DMs',
      options: [
        game(false, 'Which game (optional)'),
        { type: 5, name: 'ping', description: "True: really mention the game's ping role in the test" },
        { type: 3, name: 'where', description: 'Where to send it (default: the update channel)',
          choices: [{ name: 'The update channel', value: 'channel' }, { name: 'My DMs (a test DM to you)', value: 'dm' }] },
      ] },
    // 06/12: each game's latest update again, marked as old (in DMs: the person's DM games, to their DMs)
    { type: 1, name: 'latest', description: "Re-send each game's latest update, marked as old (no ping unless asked)",
      options: [
        game(false, 'Only this game (empty = every game that is on)'),
        { type: 5, name: 'ping', description: "True: mention the games' ping roles, like a real update (default: no ping)" },
        { type: 3, name: 'where', description: "Where to post (default: each game's update channel)",
          choices: [{ name: "Each game's update channel", value: 'channels' }, { name: 'Here (this channel)', value: 'here' }] },
      ] },
    { type: 1, name: 'panel', description: 'Post or update the game picker: members react to get pinged for their games',
      options: [
        { type: 7, name: 'channel', description: 'Where (default: where it is, else the update channel)', channel_types: TEXT_CHANNELS },
        { type: 3, name: 'lock', description: 'On: members pick once, then only staff change their picks (default off)', choices: ON_OFF },
        { type: 3, name: 'dm', description: 'The "DM me" reaction: members also get their games in DMs (default on)', choices: ON_OFF },
        { type: 3, name: 'ping_all', description: 'Update posts also mention the All games role (default on)', choices: ON_OFF },
        { type: 8, name: 'staff', description: "Besides Manage Server, this role may change members' picks" },
        { type: 5, name: 'repair', description: "True: make every member's roles and reactions match their saved picks again" },
        { type: 5, name: 'create', description: 'True: move the picker to its own read-only channel at the top, pinned' },
      ] },
    { type: 1, name: 'picks', description: "See or change a member's picks on the game picker (staff)",
      options: [{ type: 6, name: 'member', description: 'The member', required: true }] },
    { type: 1, name: 'list', description: 'What this server follows, and where it is posted' },
    { type: 1, name: 'web', description: 'Get a private link to manage this server on the website',
      options: [{ type: 5, name: 'revoke', description: 'Cancel every older link for this server first' }] },
    { type: 1, name: 'dm', description: 'Get game updates in your DMs', options: [game(false, 'Turn one game on or off (empty = show all)')] },
    { type: 1, name: 'help', description: 'How the bot works' },
  ],
};
// 05/12, the owner: "a command that ALL people can use to pick any game". /games has no default_member_permissions:
// everyone sees it. In a server it opens their own picks (the same roles and rules as the game picker's reactions);
// in DMs with the bot it is their DM games (like /updates dm). Every answer is private.
export const GAMES_COMMAND = {
  name: 'games',
  description: 'Pick the games you want to be pinged for (or get in your DMs)',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};
// 08/12 (the owner's to-do #110: "no clear way a normal member can change anything"): /mysettings, for everyone,
// anywhere, always private. In a server: their games there (add or remove, the same roles and reactions as the game
// picker), "DM me my games" for that server, and DMs from PatchPing on or off (every server). In DMs: their DM
// games and DMs on or off. /games and the picker's "Pick my games" button open the same thing.
export const MYSETTINGS_COMMAND = {
  name: 'mysettings',
  description: 'Your PatchPing settings: your games, and DMs on or off',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [{ type: 3, name: 'dms', description: 'All DMs from PatchPing, from every server: on or off (empty = just show)', choices: ON_OFF }],
};
export const COMMANDS = [COMMAND, GAMES_COMMAND, MYSETTINGS_COMMAND];
