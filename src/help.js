// The ONE place that says what every command, subcommand, option and setting is (round 2, 08/12, the owner: "it's
// super confusing ... an explanation of each command and setting there is, with a section for staff and a section
// for normal members"). Used by:
//   src/commands.js     every slash-command, subcommand and option description (what Discord shows while typing)
//   src/interactions.js /help and /updates help (two sections, buttons to switch)
//   src/api.js          /api/public → the website's "Commands" section (public/js/home.js), the same two sections
// tests/help.test.js checks it against the registered commands (nothing missing, nothing extra, Discord's limits).
//
// Words used everywhere (the same thing is called the same everywhere):
//   update channel      where a server's update posts go (a game can have its own channel)
//   ping role           the role an update post mentions for a game; "All games role" = the game picker's role for every game
//   game picker         the message members react on (or press "Pick my games") to get game roles
//   DM games            the games a person gets in their DMs
//   staff               people with Manage Server or Administrator in that server
//   "DMs from this server" / "Pings in this server"   the staff's two server switches (/updates server)
//   "Ping me here"      a member's own switch for one server (/mysettings)
//   "Stop these DMs"    a person's switch for every DM from PatchPing (a button under every DM, /mysettings dms:off)

export const STAFF = 'staff', MEMBERS = 'members';

// who: 'staff' | 'members'. where: where it works. short: the slash-command description (≤ 100). what: one sentence.
// example: one real use. options: { name: description (≤ 100) } in the order Discord shows them.
export const COMMAND_HELP = [
  // ---- staff: /updates (needs Manage Server or Administrator in a server)
  { cmd: 'updates setup', who: STAFF, short: 'Pick the update channel (where game updates are posted)',
    what: 'Picks the update channel: this channel, another one, or a new read-only #game-updates channel.',
    example: '/updates setup create:True',
    options: { channel: 'The update channel (default: this channel)', create: 'True: make a new #game-updates channel (members read and react, never type)', category: 'With create: put it in a new "Game updates" category' } },
  { cmd: 'updates games', who: STAFF, short: 'Turn games on or off for this server',
    what: 'Turns the catalogue games and the games you added on or off (menus).', example: '/updates games' },
  { cmd: 'updates add', who: STAFF, short: 'Add any Steam game, or an RSS / Atom feed',
    what: 'Adds a Steam game (by name, app id or store link) or any RSS / Atom feed, and turns it on.',
    example: '/updates add steam:Valheim',
    options: { steam: 'A Steam game: its name, app id or store link', feed: 'An RSS or Atom feed link (https://...)', only: 'Steam games: which posts to announce', name: 'A name to show for it (optional)', filter: 'Feeds: only posts whose title has this word' } },
  { cmd: 'updates channel', who: STAFF, short: "Give a game its own channel (empty = the update channel)",
    what: "Sends one game's updates to its own channel instead of the update channel.",
    example: '/updates channel game:CS2 channel:#cs2-news',
    options: { game: 'The game', channel: 'Its channel (leave empty for the update channel)' } },
  { cmd: 'updates ping', who: STAFF, short: 'Pick the ping role a game mentions (empty = no ping)',
    what: "Sets the ping role a game's update posts mention (or makes one), or the All games role.",
    example: '/updates ping game:Fortnite make:True',
    options: { game: 'The game (or "All games" for the game picker\'s All games role)', role: 'The ping role (leave empty for no ping)', make: 'True: make a new role for it ("Fortnite updates") and use that' } },
  { cmd: 'updates test', who: STAFF, short: 'Send a test update: in the channel, with its ping, or to your DMs',
    what: 'Posts a sample update (ping:True really mentions the ping role), or sends you a test DM (where:dm).',
    example: '/updates test game:Fortnite ping:True',
    options: { game: 'Which game (optional)', ping: "True: really mention the game's ping role in the test", where: 'Where to send it (default: the update channel)' } },
  { cmd: 'updates latest', who: STAFF, short: "Re-send each game's latest update, marked as old (no ping unless asked)",
    what: "Posts each game's last update again, marked as old (in DMs with PatchPing: your DM games).",
    example: '/updates latest game:VALORANT where:here',
    options: { game: 'Only this game (empty = every game that is on)', ping: "True: mention the games' ping roles, like a real update (default: no ping)", where: "Where to post (default: each game's update channel)" } },
  { cmd: 'updates panel', who: STAFF, short: 'Post or update the game picker: members react to get pinged for their games',
    what: 'Posts and pins the game picker (members react to it); `create:True` gives it its own channel at the top.',
    example: '/updates panel create:True lock:on',
    options: { channel: 'Where (default: where it is, else the update channel)', lock: 'On: members pick once, then only staff change their picks (default off)', dm: 'The "DM me" reaction: members also get their games in DMs (default on)', ping_all: 'Update posts also mention the All games role (default on)', button: 'A Pick my games button under the picker, for members who prefer a menu to reactions (default off)', staff: "Besides Manage Server, this role may change members' picks", repair: "True: make every member's roles and reactions match their saved picks again", create: 'True: move the game picker to its own read-only channel at the top, pinned' } },
  { cmd: 'updates picks', who: STAFF, short: "See or change a member's picks on the game picker (staff)",
    what: "Shows a member's picks and lets staff change them (even when picks are locked).",
    example: '/updates picks member:@Sam', options: { member: 'The member' } },
  { cmd: 'updates server', who: STAFF, short: 'Server switches: DMs from this server, pings in this server (empty = show)',
    what: 'Turns DMs from this server and pings in this server on or off (posts still go to the channels).',
    example: '/updates server pings:off',
    options: { dms: 'DMs from this server: off = no DM comes from this server (its game picker, tests)', pings: 'Pings in this server: off = update posts mention nobody (no role, no @everyone)' } },
  { cmd: 'updates list', who: STAFF, short: 'What this server follows, and where it is posted',
    what: 'Shows what this server follows, where each game goes, the switches and recent problems.', example: '/updates list' },
  { cmd: 'updates web', who: STAFF, short: 'Get a private link to manage this server on the website',
    what: "Gives a private 30-minute link to this server's dashboard.", example: '/updates web',
    options: { revoke: 'True: cancel every older link for this server first' } },
  { cmd: 'updates leave', who: STAFF, short: 'Make PatchPing leave this server (asks you to confirm)',
    what: 'After a confirm, deletes the channels and roles PatchPing made, then leaves; settings kept 30 days.', example: '/updates leave' },
  { cmd: 'updates help', who: STAFF, short: 'How PatchPing works: every command and setting',
    what: 'This guide (it opens on the staff section).', example: '/updates help' },
  // ---- members: everyone, anywhere
  { cmd: 'mysettings', who: MEMBERS, short: 'Your PatchPing settings: your games, Ping me here, DMs on or off',
    what: 'Your own settings: your games here, Ping me here (your game roles), and DMs from PatchPing on or off.',
    example: '/mysettings pings:off',
    options: { dms: 'All DMs from PatchPing, from every server: on or off (empty = just show)', pings: "Ping me here: off = you lose this server's game roles (your picks are kept)" } },
  { cmd: 'games', who: MEMBERS, short: 'Pick the games you want to be pinged for (or get in your DMs)',
    what: 'Opens the same place as /mysettings: pick your games here (in DMs: your DM games).', example: '/games' },
  { cmd: 'help', who: MEMBERS, short: 'How PatchPing works: every command and setting, for members and staff',
    what: 'This guide, with a section for members and one for staff.', example: '/help' },
  { cmd: 'updates dm', who: MEMBERS, short: 'Your DM games: get game updates in your DMs', where: 'in your DMs with PatchPing (staff: anywhere)',
    what: 'Picks the games you get in your DMs. There, `/updates test where:dm` sends a test DM and `/updates latest` re-sends your DM games.',
    example: '/updates dm game:CS2', options: { game: 'Turn one game on or off (empty = show all)' } },
];

// the settings: where each is changed, in one sentence
export const SETTING_HELP = [
  // staff (per server)
  { name: 'DMs from this server', who: STAFF, where: '/updates server dms · dashboard → Server switches',
    what: "Off: PatchPing sends no DM that comes from this server (the game picker's DM me, its hello DM, test DMs here) and the picker hides DM me. Games members turned on in their own DM games still come." },
  { name: 'Pings in this server', who: STAFF, where: '/updates server pings · dashboard → Server switches',
    what: 'Off: update posts still go to the channels but mention nobody (no ping role, no All games role, never @everyone or @here).' },
  { name: 'Lock', who: STAFF, where: '/updates panel lock · dashboard → Game picker',
    what: 'On: members pick once (10 minutes), then only staff change their picks. Members can always turn their own DMs and Ping me here on or off.' },
  { name: 'DM me', who: STAFF, where: '/updates panel dm · dashboard → Game picker',
    what: 'On: the game picker shows a 📩 reaction, so members can also get their picked games in DMs.' },
  { name: 'Pick my games button', who: STAFF, where: '/updates panel button · dashboard → Game picker',
    what: 'On: a Pick my games button under the picker opens the same private menu as /mysettings. Off (the default): members just react.' },
  { name: 'Ping All', who: STAFF, where: '/updates panel ping_all · dashboard → Game picker',
    what: 'On: every update post also mentions the All games role.' },
  { name: 'Staff role', who: STAFF, where: '/updates panel staff · dashboard → Game picker',
    what: "Besides Manage Server, this role may change members' picks (/updates picks)." },
  { name: 'Leave server', who: STAFF, where: '/updates leave (also the bot owner, any server) · website → Your servers (servers you manage)',
    what: 'After a confirm, PatchPing deletes the channels and roles it made there (only those), then leaves. Settings are kept 30 days: adding it back restores them (setup makes new channels and roles).' },
  // members (their own)
  { name: 'Your games', who: MEMBERS, where: '/mysettings · Pick my games on the game picker · reactions',
    what: "Each game you pick gives you its role, so its update posts ping you. Every game = the All games role." },
  { name: 'Ping me here', who: MEMBERS, where: '/mysettings (a button) · /mysettings pings',
    what: "Off: you lose this server's game roles, so its posts stop pinging you; your picks are kept and come back when you turn it on. Works even when picks are locked." },
  { name: 'DM me my games', who: MEMBERS, where: '/mysettings (a button) · the 📩 reaction on the game picker',
    what: "On: the games you pick in this server also come to your DMs (when the server's DMs are on)." },
  { name: 'Stop these DMs', who: MEMBERS, where: 'a button under every DM · /mysettings dms',
    what: 'One switch for every DM from PatchPing, from every server. Your games are kept for when you turn DMs back on.' },
  { name: 'Mute a game', who: MEMBERS, where: 'a button under an update DM · /mysettings → My DM games',
    what: 'Stops just that game in your DMs; Unmute brings it back.' },
];

export const helpOf = (cmd) => COMMAND_HELP.find((x) => x.cmd === cmd) || null;
// the slash-command description of a command or subcommand, and of one of its options
export function short(cmd) {
  const h = helpOf(cmd);
  if (!h) throw new Error(`help.js: no entry for /${cmd}`);
  return h.short;
}
export function optText(cmd, name) {
  const t = helpOf(cmd)?.options?.[name];
  if (!t) throw new Error(`help.js: no text for /${cmd} ${name}`);
  return t;
}

// ---- /help and /updates help in Discord: one page per section, buttons to switch (custom_id "h:<page>")
export const HELP_PAGES = [['members', 'For members', '🙋'], ['staff', 'For staff', '🛠️'], ['settings', 'Staff settings', '⚙️']];
export const helpId = (page) => `h:${page}`;
const line = (h) => `\`/${h.cmd}\` ${h.what}`;
export function helpPage(page, { invite = null } = {}) {
  let text;
  if (page === 'staff') {
    text = ['**PatchPing for staff** (Manage Server or Administrator)',
      ...COMMAND_HELP.filter((h) => h.who === STAFF).map(line),
      '', 'Start: `/updates setup` → `/updates games` → `/updates panel`. Switches: **Staff settings** below.',
      'Your own games, pings and DMs: `/mysettings` (every DM has a **Stop these DMs** button). See **For members**.',
      ...(invite ? [`Add PatchPing to another server: <${invite}>`] : [])].join('\n');
  } else if (page === 'settings') {
    const s = (who) => SETTING_HELP.filter((x) => x.who === who).map((x) => `• **${x.name}** (${x.where}): ${x.what}`);
    text = ["**Staff settings** (per server; members' own switches are under **For members**)", ...s(STAFF)].join('\n');
  } else {
    text = ['**PatchPing for members** (works for everyone; answers are only shown to you)',
      ...COMMAND_HELP.filter((h) => h.who === MEMBERS).map(line),
      '', '**Your switches**',
      ...SETTING_HELP.filter((x) => x.who === MEMBERS).map((x) => `• **${x.name}**: ${x.what}`)].join('\n');
  }
  return {
    content: text,
    components: [{ type: 1, components: HELP_PAGES.map(([id, label, emoji]) => ({ type: 2, style: id === page ? 1 : 2, custom_id: helpId(id), label, emoji: { name: emoji }, disabled: id === page })) }],
  };
}

// ---- the website's "Commands" section (/api/public): the same words
export const helpData = () => ({
  staff: COMMAND_HELP.filter((h) => h.who === STAFF).map(({ cmd, what, example, options }) => ({ cmd: '/' + cmd, what, example, options: options || {} })),
  members: COMMAND_HELP.filter((h) => h.who === MEMBERS).map(({ cmd, what, example, options, where }) => ({ cmd: '/' + cmd, what, example, where: where || 'anywhere', options: options || {} })),
  settings: { staff: SETTING_HELP.filter((x) => x.who === STAFF), members: SETTING_HELP.filter((x) => x.who === MEMBERS) },
});
