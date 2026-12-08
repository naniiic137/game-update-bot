// The slash commands, as registered with Discord (scripts/register.mjs). Every description comes from src/help.js
// (round 2: one source of truth for what each command, subcommand and option does; /help and the website use it too).
// They work in servers (where the bot was added) and in DMs with the bot
// (integration_types 0 = server install, 1 = user install; contexts 0 = server, 1 = DM with the bot, 2 = other DMs).
// 05/12: /updates is for staff in servers. default_member_permissions = Manage Server (32): members without it don't
// even see /updates in a server (Administrators always do). A server owner can change that in Server Settings >
// Integrations > PatchPing, but the bot checks Manage Server / Administrator itself on every command, menu, button and
// autocomplete in a server anyway (src/interactions.js). In DMs with the bot, everyone can use /updates dm, test
// where:dm, latest (their DM games) and help.
// The game picker's staff role may use /updates picks (shown to them only if the owner allows it in Integrations).
// /mysettings, /games and /help are for everyone, everywhere.
import { short, optText } from './help.js';

const TEXT_CHANNELS = [0, 5]; // text, announcement
export const MANAGE_GUILD = String(1 << 5); // "32"
const ON_OFF = [{ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }];
// a subcommand (type 1) and its options, with the words from help.js
const sub = (name, options) => ({ type: 1, name, description: short('updates ' + name), ...(options ? { options: options.map((o) => ({ ...o, description: optText('updates ' + name, o.name) })) } : {}) });
const game = (required = false) => ({ type: 3, name: 'game', required, autocomplete: true });

export const COMMAND = {
  name: 'updates',
  description: 'Game update alerts: games, channels, pings, DMs (staff)',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  default_member_permissions: MANAGE_GUILD,
  options: [
    sub('setup', [
      { type: 7, name: 'channel', channel_types: TEXT_CHANNELS },
      { type: 5, name: 'create' },
      { type: 5, name: 'category' },
    ]),
    sub('games'),
    sub('add', [
      { type: 3, name: 'steam', autocomplete: true, max_length: 200 },
      { type: 3, name: 'feed', max_length: 500 },
      { type: 3, name: 'only', choices: [{ name: 'Patch notes and updates (default)', value: 'patch' }, { name: 'All official news', value: 'all' }] },
      { type: 3, name: 'name', max_length: 80 },
      { type: 3, name: 'filter', max_length: 40 },
    ]),
    sub('channel', [game(true), { type: 7, name: 'channel', channel_types: TEXT_CHANNELS }]),
    sub('ping', [game(true), { type: 8, name: 'role' }, { type: 5, name: 'make' }]),
    sub('test', [
      game(false),
      { type: 5, name: 'ping' },
      { type: 3, name: 'where', choices: [{ name: 'The update channel', value: 'channel' }, { name: 'My DMs (a test DM to you)', value: 'dm' }] },
    ]),
    // 06/12: each game's latest update again, marked as old (in DMs: the person's DM games, to their DMs)
    sub('latest', [
      game(false),
      { type: 5, name: 'ping' },
      { type: 3, name: 'where', choices: [{ name: "Each game's update channel", value: 'channels' }, { name: 'Here (this channel)', value: 'here' }] },
    ]),
    sub('panel', [
      { type: 7, name: 'channel', channel_types: TEXT_CHANNELS },
      { type: 3, name: 'lock', choices: ON_OFF },
      { type: 3, name: 'dm', choices: ON_OFF },
      { type: 3, name: 'ping_all', choices: ON_OFF },
      { type: 3, name: 'button', choices: ON_OFF },
      { type: 8, name: 'staff' },
      { type: 5, name: 'repair' },
      { type: 5, name: 'create' },
    ]),
    sub('picks', [{ type: 6, name: 'member', required: true }]),
    // round 2: the staff's server switches, and leaving a server (with a confirm button)
    sub('server', [{ type: 3, name: 'dms', choices: ON_OFF }, { type: 3, name: 'pings', choices: ON_OFF }]),
    sub('list'),
    sub('web', [{ type: 5, name: 'revoke' }]),
    sub('leave'),
    sub('dm', [game(false)]),
    sub('help'),
  ],
};
// 05/12, the owner: "a command that ALL people can use to pick any game". /games has no default_member_permissions:
// everyone sees it. In a server it opens their own picks (the same roles and rules as the game picker's reactions);
// in DMs with the bot it is their DM games (like /updates dm). Every answer is private.
export const GAMES_COMMAND = {
  name: 'games',
  description: short('games'),
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};
// 08/12 (the owner's to-do #110: "no clear way a normal member can change anything"): /mysettings, for everyone,
// anywhere, always private. In a server: their games there (add or remove, the same roles and reactions as the game
// picker), Ping me here (round 2), "DM me my games" for that server, and DMs from PatchPing on or off (every server).
// In DMs: their DM games and DMs on or off. /games and the picker's "Pick my games" button open the same thing.
export const MYSETTINGS_COMMAND = {
  name: 'mysettings',
  description: short('mysettings'),
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    { type: 3, name: 'dms', description: optText('mysettings', 'dms'), choices: ON_OFF },
    { type: 3, name: 'pings', description: optText('mysettings', 'pings'), choices: ON_OFF },
  ],
};
// round 2: /help for everyone (members never see /updates in a server, so /updates help can't be theirs)
export const HELP_COMMAND = {
  name: 'help',
  description: short('help'),
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};
export const COMMANDS = [COMMAND, GAMES_COMMAND, MYSETTINGS_COMMAND, HELP_COMMAND];
