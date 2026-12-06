// The game picker (05/12): /updates panel, reactions through the gateway listener, roles, the swap to All, the lock,
// "DM me", staff changes, "make it for me" (channel and roles), permissions, the reaction line, /games for everyone.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, OWNER, MEMBER, FRIEND, CH1, CH2, APP, ROLE, ROLE_QUIET, ROLE_MODS, MANAGE, NOTHING } from './kit/world.js';
import { ReactionQueue } from '../src/rq.js';
import { channelOverwrites, LOCK_GRACE, ALL, panelConfig, HEAL_GUARD, HEAL_GIVE_UP } from '../src/panel.js';
import { patient } from '../src/discord.js';
import { parseEmoji, keyOf } from '../src/emoji.js';
import { CATALOG } from '../src/catalog.js';

const opt = (name, value, type = 3) => ({ type, name, value });
const content = (w, r) => (r.json.type === 5 || r.json.type === 6 ? w.lastEdit().content : r.json.data.content);
const FULL = '268528720';
const PLAYER = '200000000000000011', PLAYER2 = '200000000000000012';

async function pickerServer(w, options = []) {
  await ownerServer(w); // CH1, Fortnite + VALORANT + CS2 + Deadlock on
  w.discord.members[G][PLAYER] = []; w.discord.members[G][PLAYER2] = [];
  const r = await w.cmd('panel', options);
  return r;
}
const panel = (w) => w.rows('SELECT * FROM panels WHERE guild_id = ?', G)[0];
const roleOf = (w, game) => (game === ALL ? panel(w).all_role_id : w.rows('SELECT role_id FROM subs WHERE guild_id = ? AND source_id = ?', G, game)[0].role_id);
const rolesHas = (w, user) => w.discord.members[G][user] || [];
const picksOf = (w, user) => JSON.parse(w.rows('SELECT picks FROM panel_picks WHERE guild_id = ? AND user_id = ?', G, user)[0]?.picks || '[]');
const userDeletes = (w, user, from = 0) => w.discord.reactionLog.slice(from).filter((x) => x.method === 'DELETE' && x.user === user).map((x) => x.key);

// a member reacting (or removing a reaction), as the gateway would tell the listener
async function react(w, user, name, add = true) {
  const p = panel(w), emoji = typeof name === 'string' ? { id: null, name } : name;
  if (add) w.discord.react(p.message_id, emoji, user);
  else w.discord.reactions.get(p.message_id)?.find((r) => r.key === keyOf(emoji.id ? `${emoji.name}:${emoji.id}` : emoji.name))?.users.delete(user);
  const d = { guild_id: G, channel_id: p.channel_id, message_id: p.message_id, user_id: user, emoji, ...(add ? { member: { user: { id: user, username: 'p' + user.slice(-2) }, roles: [...rolesHas(w, user)] } } : {}) };
  const out = await w.gateway.reaction(add, d);
  await w.gateway.idle();
  return out;
}
// Discord tells the listener about every reaction the bot removed: send those events back (no loop, nothing undone)
async function echoRemovals(w, from) {
  const p = panel(w);
  for (const x of w.discord.reactionLog.slice(from)) {
    if (x.method !== 'DELETE' || x.user === APP || x.user === '*') continue;
    const e = /^\d+$/.test(x.key) ? { id: x.key, name: 'x' } : { id: null, name: x.key };
    await w.gateway.reaction(false, { guild_id: G, channel_id: p.channel_id, message_id: p.message_id, user_id: x.user, emoji: e });
  }
  await w.gateway.idle();
}

describe('posting the picker', () => {
  test('/updates panel: the roles are made, the picker is posted with every game, the All and DM reactions, in order', async () => {
    const w = await world();
    const r = await pickerServer(w);
    assert.match(content(w, r), /Game picker posted in <#700000000000000002>: 4 games \+ All games \+ DM me/);
    assert.match(content(w, r), /Made 5 roles: Fortnite updates, VALORANT updates, CS2 updates, Deadlock updates, All game updates/);
    const p = panel(w);
    assert.equal(p.channel_id, CH1);
    const msg = w.discord.messages.find((m) => m.id === p.message_id);
    assert.equal(msg.embeds[0].title, '🎮 Pick your games');
    for (const g of ['fortnite', 'valorant', 'cs2', 'deadlock']) assert.match(msg.embeds[0].description, new RegExp(`<@&${roleOf(w, g)}>`));
    assert.match(msg.embeds[0].description, new RegExp(`⭐  \\*\\*All games\\*\\* · <@&${p.all_role_id}>`));
    assert.deepEqual(msg.allowed_mentions, { parse: [] }, 'the picker never pings anyone');
    const mine = w.discord.reactionsOf(p.message_id).filter((x) => x.users.includes(APP)).map((x) => x.emoji.name);
    assert.deepEqual(mine, ['🦙', '🎯', '💣', '🎩', '⭐', '📩']);
    const roles = w.discord.guilds[G].roles.filter((x) => /updates$/.test(x.name));
    assert.equal(roles.length, 5);
    assert.ok(roles.every((x) => x.mentionable && x.permissions === '0'), 'mentionable (the bot has no Mention All Roles) and no permissions');
  });
  test('idempotent: a second /updates panel edits the same message, makes no role twice, adds no reaction twice', async () => {
    const w = await world();
    await pickerServer(w);
    const p1 = panel(w), msgs = w.discord.messages.length, roles = w.discord.guilds[G].roles.length, puts = w.discord.reactionLog.filter((x) => x.method === 'PUT').length;
    const r = await w.cmd('panel', [opt('lock', 'on')]);
    assert.match(content(w, r), /Game picker updated in/);
    assert.match(content(w, r), /\*\*Lock:\*\* on/);
    assert.equal(panel(w).message_id, p1.message_id);
    assert.equal(w.discord.messages.length, msgs);
    assert.equal(w.discord.guilds[G].roles.length, roles);
    assert.equal(w.discord.reactionLog.filter((x) => x.method === 'PUT').length, puts);
    assert.match(w.discord.messages.find((m) => m.id === p1.message_id).embeds[0].description, /You pick once/);
  });
  test('the picker deleted by hand: posted again; moved to another channel: the old one is deleted', async () => {
    const w = await world();
    await pickerServer(w);
    const old = panel(w).message_id;
    w.discord.messages.find((m) => m.id === old).deleted = true;
    await w.cmd('panel');
    const again = panel(w).message_id;
    assert.notEqual(again, old);
    await w.post(w.payload({ sub: 'panel', options: [opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    assert.equal(panel(w).channel_id, CH2);
    assert.ok(w.discord.messages.find((m) => m.id === again).deleted, 'the old picker went');
  });
  test('a game switched on later appears on the posted picker with its own new role; DM off removes the 📩 reaction', async () => {
    const w = await world();
    await pickerServer(w);
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock', 'rust']);
    const p = panel(w);
    assert.ok(roleOf(w, 'rust'), 'Rust got a role');
    assert.match(w.discord.messages.find((m) => m.id === p.message_id).embeds[0].description, /Rust/);
    assert.ok(w.discord.reactionsOf(p.message_id).some((x) => keyOf(x.emoji.name) === keyOf('⚒️') && x.users.includes(APP)));
    await w.cmd('panel', [opt('dm', 'off')]);
    assert.ok(!w.discord.reactionsOf(p.message_id).some((x) => x.emoji.name === '📩'));
  });
});

describe('reactions', () => {
  test('a reaction gives the game role, removing it takes the role back', async () => {
    const w = await world();
    await pickerServer(w);
    await react(w, PLAYER, '🦙');
    assert.ok(rolesHas(w, PLAYER).includes(roleOf(w, 'fortnite')));
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite']);
    await react(w, PLAYER, '🎯');
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'valorant']);
    await react(w, PLAYER, '🦙', false);
    assert.ok(!rolesHas(w, PLAYER).includes(roleOf(w, 'fortnite')));
    assert.ok(rolesHas(w, PLAYER).includes(roleOf(w, 'valorant')));
  });
  test('ANTI-SILLY: the reaction that completes every game swaps the member to All (game reactions and roles go)', async () => {
    const w = await world();
    await pickerServer(w);
    for (const e of ['🦙', '🎯', '💣']) await react(w, PLAYER, e);
    assert.equal(rolesHas(w, PLAYER).length, 3);
    const from = w.discord.reactionLog.length;
    const r = await react(w, PLAYER, '🎩'); // the last one
    assert.equal(r.silly, true);
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, ALL)], 'only the All role');
    assert.deepEqual(userDeletes(w, PLAYER, from).sort(), ['🎩', '🎯', '💣', '🦙'].sort(), 'their four game reactions removed');
    assert.deepEqual(w.discord.reactionsOf(panel(w).message_id).filter((x) => x.users.includes(PLAYER)), []);
    await echoRemovals(w, from); // Discord's REACTION_REMOVE events for what the bot removed: nothing changes
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, ALL)]);
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
  });
  test('three of four is fine (no swap); All picked directly drops the game roles; a game picked while on All leaves All', async () => {
    const w = await world();
    await pickerServer(w);
    for (const e of ['🦙', '🎯', '💣']) await react(w, PLAYER, e);
    assert.equal(picksOf(w, PLAYER).length, 3);
    const from = w.discord.reactionLog.length;
    await react(w, PLAYER, '⭐');
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, ALL)]);
    assert.deepEqual(userDeletes(w, PLAYER, from).sort(), ['🎯', '💣', '🦙'].sort());
    await echoRemovals(w, from);
    const from2 = w.discord.reactionLog.length;
    await react(w, PLAYER, '🎩');
    assert.deepEqual(picksOf(w, PLAYER), ['deadlock']);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'deadlock')]);
    assert.deepEqual(userDeletes(w, PLAYER, from2), ['⭐'], 'their All reaction removed');
    await echoRemovals(w, from2);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'deadlock')]);
    await react(w, PLAYER, '⭐');
    await react(w, PLAYER, '⭐', false);
    assert.deepEqual(rolesHas(w, PLAYER), []);
  });
  test("the bot's own reactions, other bots, other messages: nothing happens; a reaction that isn't on the picker is removed", async () => {
    const w = await world();
    await pickerServer(w);
    const calls = w.discord.calls.length, q0 = w.db.queries;
    assert.equal(await react(w, APP, '🦙'), null);
    assert.equal(await w.gateway.reaction(true, { guild_id: G, channel_id: CH1, message_id: '999999999999999999', user_id: PLAYER, emoji: { name: '🦙' } }), null);
    assert.equal(w.discord.calls.length, calls, 'no Discord call');
    assert.equal(w.db.queries, q0, 'not even a database read');
    const r = await react(w, PLAYER, '🍕');
    assert.equal(r.removed, true);
    assert.deepEqual(userDeletes(w, PLAYER), ['🍕']);
    const bot = await w.gateway.reaction(true, { guild_id: G, channel_id: CH1, message_id: panel(w).message_id, user_id: PLAYER2, emoji: { name: '🦙' }, member: { user: { id: PLAYER2, bot: true }, roles: [] } });
    assert.equal(bot.skip, 'a bot');
  });
  test('fast clicks from one member are handled one after the other (never crossed)', async () => {
    const w = await world();
    await pickerServer(w);
    const p = panel(w);
    const ev = (e) => ({ guild_id: G, channel_id: CH1, message_id: p.message_id, user_id: PLAYER, emoji: { name: e }, member: { user: { id: PLAYER }, roles: [] } });
    await Promise.all(['🦙', '🎯', '💣'].map((e) => w.gateway.reaction(true, ev(e))));
    await w.gateway.idle();
    assert.deepEqual(picksOf(w, PLAYER).sort(), ['cs2', 'fortnite', 'valorant']);
    assert.equal(rolesHas(w, PLAYER).length, 3);
  });
  test('the picker cleared by a moderator: the bot puts its reactions back', async () => {
    const w = await world();
    await pickerServer(w);
    const p = panel(w);
    for (const r of w.discord.reactions.get(p.message_id)) r.users.clear();
    await w.gateway.dispatch('MESSAGE_REACTION_REMOVE_ALL', { guild_id: G, channel_id: CH1, message_id: p.message_id });
    await w.gateway.idle();
    assert.equal(w.discord.reactionsOf(p.message_id).filter((x) => x.users.includes(APP)).length, 6);
  });
});

describe('the lock', () => {
  async function locked(w) {
    await pickerServer(w, [opt('lock', 'on')]);
    await w.gateway.dispatch('GUILD_CREATE', { id: G, owner_id: OWNER, roles: w.discord.guilds[G].roles });
  }
  const age = (w, user, ms) => w.db.db.prepare('UPDATE panel_picks SET first_at = ? WHERE user_id = ?').run(Date.now() - ms, user);

  test('off by default: changes any time', async () => {
    const w = await world();
    await pickerServer(w);
    assert.equal(panel(w).lock, 0);
    await react(w, PLAYER, '🦙');
    age(w, PLAYER, 5 * LOCK_GRACE);
    await react(w, PLAYER, '🎯');
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'valorant']);
  });
  test('on: picks are free during the first minutes, then final: a new reaction is removed, a removed one keeps the role', async () => {
    const w = await world();
    await locked(w);
    await react(w, PLAYER, '🦙');
    await react(w, PLAYER, '🎯'); // still inside the window
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'valorant']);
    age(w, PLAYER, LOCK_GRACE + 1000);
    const from = w.discord.reactionLog.length;
    const r = await react(w, PLAYER, '💣');
    assert.equal(r.locked, true);
    assert.deepEqual(userDeletes(w, PLAYER, from), ['💣'], 'the new reaction is undone');
    assert.ok(!rolesHas(w, PLAYER).includes(roleOf(w, 'cs2')));
    await react(w, PLAYER, '🦙', false);
    assert.ok(rolesHas(w, PLAYER).includes(roleOf(w, 'fortnite')), 'removing a reaction changes nothing');
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'valorant']);
    const r2 = await react(w, PLAYER, '🦙'); // putting back a reaction that matches their picks: allowed, nothing undone
    assert.equal(r2.undone, false);
  });
  test('on: staff (Manage Server) are not locked; staff change a locked member with /updates picks and on the dashboard', async () => {
    const w = await world();
    await locked(w);
    await react(w, FRIEND, '🦙'); // FRIEND has the Mods role (Manage Server)
    age(w, FRIEND, LOCK_GRACE * 2);
    assert.equal((await react(w, FRIEND, '🎯')).locked, undefined);
    await react(w, PLAYER, '🦙');
    age(w, PLAYER, LOCK_GRACE * 2);
    // /updates picks member:@PLAYER → the menu
    const r = await w.post(w.payload({ sub: 'picks', options: [opt('member', PLAYER, 6)], resolved: { users: { [PLAYER]: { id: PLAYER } } } }));
    assert.match(r.json.data.content, /picks:\*\* Fortnite.*🔒 locked/);
    const menu = r.json.data.components[0].components[0];
    assert.equal(menu.custom_id, `p:${PLAYER}`);
    assert.deepEqual(menu.options.filter((o) => o.default).map((o) => o.value), ['fortnite']);
    const from = w.discord.reactionLog.length;
    const s = await w.select(`p:${PLAYER}`, ['cs2', 'deadlock']);
    assert.equal(s.json.type, 6);
    assert.deepEqual(picksOf(w, PLAYER), ['cs2', 'deadlock']);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [roleOf(w, 'cs2'), roleOf(w, 'deadlock')].sort());
    assert.deepEqual(userDeletes(w, PLAYER, from), ['🦙'], 'their Fortnite reaction no longer matches: removed');
    assert.match(w.lastEdit().content, /Saved/);
    assert.equal(w.rows('SELECT by_staff FROM panel_picks WHERE user_id = ?', PLAYER)[0].by_staff, OWNER);
    // the dashboard
    const t = await w.link('g', G);
    const d = await w.api('/api/manage/picks', { token: t, method: 'POST', body: { user: PLAYER, picks: ['fortnite', 'valorant', 'cs2', 'deadlock'] } });
    assert.equal(d.status, 200);
    assert.deepEqual(d.json.member.picks, [ALL], 'every game = All, for staff too');
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, ALL)]);
    const found = await w.api('/api/manage/picks?q=p11', { token: t });
    assert.deepEqual(found.json.members.map((m) => m.id), [PLAYER]);
    assert.equal(found.json.members[0].locked, true);
  });
  test('the staff role may use /updates picks, nothing else; a plain member may use neither', async () => {
    const w = await world();
    await locked(w);
    await w.post(w.payload({ sub: 'panel', options: [opt('staff', ROLE, 8)], resolved: { roles: { [ROLE]: { id: ROLE } } } }));
    assert.equal(panel(w).staff_role_id, ROLE);
    const asStaff = { user: MEMBER, perms: NOTHING, roles: [ROLE] };
    const ok = await w.post(w.payload({ sub: 'picks', options: [opt('member', PLAYER, 6)], resolved: { users: { [PLAYER]: { id: PLAYER } } }, ...asStaff }));
    assert.match(ok.json.data.content, /picks:/);
    assert.match((await w.cmd('panel', [], asStaff)).json.data.content, /managed by this server's admins/);
    assert.match((await w.cmd('list', [], asStaff)).json.data.content, /managed by this server's admins/);
    const no = await w.post(w.payload({ sub: 'picks', options: [opt('member', PLAYER, 6)], resolved: { users: { [PLAYER]: { id: PLAYER } } }, user: MEMBER, perms: NOTHING }));
    assert.match(no.json.data.content, /managed by this server's admins/);
    const noMenu = await w.post(w.payload({ type: 3, custom_id: `p:${PLAYER}`, values: [], user: MEMBER, perms: NOTHING }));
    assert.match(noMenu.json.data.content, /managed by this server's admins/);
  });
});

describe('"DM me"', () => {
  test('open DMs: a short DM, then the picked games come to their DMs; changes follow; their own DM games are kept', async () => {
    const w = await world();
    await pickerServer(w);
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: PLAYER }); // they follow CS2 in DMs themselves
    await react(w, PLAYER, '🦙');
    await react(w, PLAYER, '💣');
    const r = await react(w, PLAYER, '📩');
    assert.equal(r.dm, 'on');
    const hello = w.discord.messages.filter((m) => m.dmUser === PLAYER).pop();
    assert.match(hello.content, /PatchPing will DM you/);
    const dms = () => w.rows('SELECT source_id FROM dm_subs WHERE user_id = ? ORDER BY source_id', PLAYER).map((x) => x.source_id);
    assert.deepEqual(dms(), ['cs2', 'fortnite']);
    await react(w, PLAYER, '🎯');
    assert.deepEqual(dms(), ['cs2', 'fortnite', 'valorant']);
    await react(w, PLAYER, '📩', false);
    assert.deepEqual(dms(), ['cs2'], 'only what the picker added went; CS2 was theirs');
  });
  test('closed DMs: the 📩 reaction is removed (no message anywhere), the reason is logged, nothing is subscribed', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.closedDms.add(PLAYER);
    await react(w, PLAYER, '🦙');
    const before = w.discord.messages.filter((m) => !m.dmUser).length;
    const from = w.discord.reactionLog.length;
    const r = await react(w, PLAYER, '📩');
    assert.equal(r.dm, 'closed');
    assert.deepEqual(userDeletes(w, PLAYER, from), ['📩']);
    assert.equal(w.discord.messages.filter((m) => !m.dmUser).length, before, 'nothing posted in the channel');
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE user_id = ?', PLAYER)[0].n, 0);
    assert.match(w.rows('SELECT error FROM failures WHERE user_id = ?', PLAYER)[0].error, /DMs are closed/);
    assert.equal(w.rows('SELECT dm FROM panel_picks WHERE user_id = ?', PLAYER)[0].dm, 0);
  });
});

describe('update posts mention the All role', () => {
  test('ping All on (default): the game role and the All role; off: the game role only', async () => {
    const w = await world();
    await pickerServer(w);
    const t0 = Date.parse('2026-12-05T20:00:00Z');
    await w.cron(t0);
    w.net.epic = { version: '43.20' };
    await w.cron(t0 + 16 * 60000);
    const post = w.discord.messages.find((m) => /Fortnite Update/.test(m.embeds?.[0]?.title || ''));
    assert.equal(post.content, `<@&${roleOf(w, 'fortnite')}> <@&${roleOf(w, ALL)}>`);
    assert.deepEqual(post.allowed_mentions.roles, [roleOf(w, 'fortnite'), roleOf(w, ALL)]);
    await w.cmd('panel', [opt('ping_all', 'off')]);
    w.net.epic = { version: '43.30' };
    await w.cron(t0 + 32 * 60000);
    const post2 = w.discord.messages.filter((m) => /Fortnite Update/.test(m.embeds?.[0]?.title || '')).pop();
    assert.equal(post2.content, `<@&${roleOf(w, 'fortnite')}>`);
  });
});

describe('make it for me', () => {
  test('/updates setup create:True: #game-updates where @everyone reads and reacts but never types; it becomes the update channel; twice = one channel', async () => {
    const w = await world();
    const r = await w.cmd('setup', [opt('create', true, 5), opt('category', true, 5)]);
    assert.match(content(w, r), /Made <#\d+> \(in a new "Game updates" category\)/);
    const ch = w.discord.guilds[G].channels.find((c) => c.name === 'game-updates' && c.id !== CH1); // the server already has one: a new one is made anyway
    const cat = w.discord.guilds[G].channels.find((c) => c.type === 4);
    assert.equal(ch.parent_id, cat.id);
    assert.equal(cat.name, 'Game updates');
    const [everyone, bot] = ch.permission_overwrites;
    assert.deepEqual(everyone, { id: G, type: 0, allow: String(1024 + 65536 + 64), deny: String(2048n + (1n << 35n) + (1n << 36n) + (1n << 38n)) });
    assert.deepEqual(bot, { id: APP, type: 1, allow: String(1024 + 2048 + 16384 + 64 + 65536 + 8192), deny: '0' });
    assert.equal(w.rows('SELECT channel_id FROM guilds WHERE id = ?', G)[0].channel_id, ch.id);
    assert.ok(w.discord.messages.some((m) => m.channel === ch.id && /posted here/.test(m.embeds?.[0]?.title || '')));
    const count = w.discord.guilds[G].channels.length;
    const again = await w.cmd('setup', [opt('create', true, 5)]);
    assert.match(content(w, again), /still <#/);
    assert.equal(w.discord.guilds[G].channels.length, count);
  });
  test('the overwrites only use permissions the bot has (Discord refuses others); Administrator = all of them', () => {
    const noThreads = 268528720n | 1024n | 2048n;
    const [e] = channelOverwrites(G, APP, noThreads);
    assert.equal(e.deny, '2048', 'no thread denies when the bot itself has no thread permissions');
    const [e2] = channelOverwrites(G, APP, 8n);
    assert.equal(e2.deny, String(2048n + (1n << 35n) + (1n << 36n) + (1n << 38n)));
  });
  test('/updates ping make:True makes "<game> updates" and sets it; again = the same role; All games too', async () => {
    const w = await world();
    await ownerServer(w);
    const r = await w.cmd('ping', [opt('game', 'valorant'), opt('make', true, 5)]);
    const role = w.discord.guilds[G].roles.find((x) => x.name === 'VALORANT updates');
    assert.match(content(w, r), new RegExp(`mention <@&${role.id}>`));
    assert.match(content(w, r), /can be mentioned by anyone/);
    assert.equal(roleOf(w, 'valorant'), role.id);
    const n = w.discord.guilds[G].roles.length;
    await w.cmd('ping', [opt('game', 'valorant'), opt('make', true, 5)]);
    assert.equal(w.discord.guilds[G].roles.length, n, 'reused, not made twice');
    const all = await w.cmd('ping', [opt('game', ALL), opt('make', true, 5)]);
    assert.match(content(w, all), /All games\*\* role is <@&\d+>/);
    const ac = await w.auto('ping', [{ ...opt('game', 'all'), focused: true }]);
    assert.equal(ac.json.data.choices[0].value, ALL);
  });
  test('with Mention All Roles the new roles are not mentionable by everyone', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cmd('ping', [opt('game', 'cs2'), opt('make', true, 5)], { appPerms: String(268528720 + 131072) });
    assert.equal(w.discord.guilds[G].roles.find((x) => x.name === 'CS2 updates').mentionable, false);
  });
});

describe('missing permissions are said plainly, with a re-invite button', () => {
  const noRoles = String(268528720 - 268435456), noChannels = String(268528720 - 16);
  test('/updates panel without Manage Roles, /updates setup create without Manage Channels, ping make without Manage Roles', async () => {
    const w = await world();
    await ownerServer(w);
    for (const [sub, options, perms, want] of [['panel', [], noRoles, /Manage Roles/], ['setup', [opt('create', true, 5)], noChannels, /Manage Channels/], ['ping', [opt('game', 'cs2'), opt('make', true, 5)], noRoles, /Manage Roles/]]) {
      const r = await w.cmd(sub, options, { appPerms: perms });
      const data = r.json.type === 5 ? w.lastEdit() : r.json.data;
      assert.match(data.content, want, sub);
      assert.match(data.content, /Server Settings → Roles → PatchPing/);
      const btn = data.components[0].components[0];
      assert.equal(btn.label, 'Re-invite PatchPing');
      assert.match(btn.url, new RegExp(`permissions=2251800082213968&integration_type=0&guild_id=${G}&disable_guild_select=true`));
    }
    assert.equal(panel(w)?.message_id ?? null, null, 'nothing posted');
  });
  test('Discord refuses anyway (50013): the same plain answer', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.noPerms.add('roles');
    const r = await w.cmd('panel');
    assert.match(w.lastEdit().content, /missing \*\*Manage Roles\*\*/);
    w.discord.noPerms.clear(); w.discord.noPerms.add('channels');
    await w.cmd('setup', [opt('create', true, 5)]);
    assert.match(w.lastEdit().content, /missing \*\*Manage Channels\*\*/);
    assert.equal(r.json.type, 5);
  });
  test('a role above the bot (Discord refuses to give it): the reaction is kept, the problem is logged for the admins', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.noPerms.add('giveRoles');
    const r = await react(w, PLAYER, '🦙');
    assert.equal(r.failed.length, 1);
    assert.match(w.rows('SELECT error FROM failures WHERE guild_id = ? ORDER BY id DESC', G)[0].error, /drag PatchPing above the game roles/);
  });
});

describe('the reaction line (Discord: about one reaction call per 250 ms per channel)', () => {
  function clocked() {
    let t = 0;
    const calls = [];
    const dc = async (method, path) => { calls.push({ method, path, at: t }); const lim = dc.limits.shift(); if (lim) return { ok: false, status: 429, retryAfter: lim }; return { ok: true, status: 204 }; };
    dc.limits = [];
    const q = new ReactionQueue(dc, { gap: 250, now: () => t, sleep: async (ms) => { t += ms; } });
    return { q, calls, dc };
  }
  test('one channel: one at a time, at least 250 ms apart, in order; two channels do not wait for each other', async () => {
    const { q, calls } = clocked();
    const e = ['🦙', '🎯', '💣'];
    await Promise.all(e.map((x) => q.addOwn(CH1, '5', x)));
    const at = calls.map((c) => c.at);
    assert.deepEqual(at, [0, 250, 500]);
    assert.deepEqual(calls.map((c) => decodeURIComponent(c.path.split('/')[6])), e);
    await q.addOwn(CH2, '6', '⭐');
    assert.equal(calls.at(-1).at, 500, 'another channel goes at once');
  });
  test('a 429: waited out as long as Discord says, then the same call again (nothing dropped)', async () => {
    const { q, calls, dc } = clocked();
    dc.limits.push(1200);
    const r = await q.removeUser(CH1, '5', '🦙', PLAYER);
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].at - calls[0].at, 1200);
    assert.equal(q.waited429, 1);
  });
  test('through the pretend Discord: a 429 on a reaction is waited out and the picker still gets every reaction', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.limits.push({ kind: 'reaction', retry_after: 0.01 });
    await w.cmd('panel');
    assert.equal(w.discord.reactionsOf(panel(w).message_id).filter((x) => x.users.includes(APP)).length, 6);
    assert.ok(w.discord.reactionLog.some((x) => x.limited));
  });
});

describe('/games: everyone picks their own games (the same roles and rules as the reactions)', () => {
  const games = (w, user = PLAYER, o = {}) => w.post({ ...w.payload({ user, perms: NOTHING, ...o }), data: { id: 'c2', name: 'games', type: 1 } });
  const pick = (w, values, user = PLAYER) => w.post(w.payload({ type: 3, custom_id: 'm:pick', values, user, perms: NOTHING }));
  const dmButton = (w, user = PLAYER) => w.post({ ...w.payload({ type: 3, custom_id: 'm:dm', user, perms: NOTHING }), data: { custom_id: 'm:dm', component_type: 2 } });

  test('a member without any permission: a private menu with the games, their emoji and their picks', async () => {
    const w = await world();
    await pickerServer(w);
    await react(w, PLAYER, '🎯');
    const r = await games(w);
    assert.equal(r.json.type, 4);
    assert.equal(r.json.data.flags & 64, 64);
    assert.match(r.json.data.content, /Your games here.*VALORANT/);
    const menu = r.json.data.components[0].components[0];
    assert.equal(menu.custom_id, 'm:pick');
    assert.deepEqual(menu.options.map((o) => [o.value, o.emoji.name]), [['fortnite', '🦙'], ['valorant', '🎯'], ['cs2', '💣'], ['deadlock', '🎩'], [ALL, '⭐']]);
    assert.deepEqual(menu.options.filter((o) => o.default).map((o) => o.value), ['valorant'], 'reacting shows in /games');
    assert.match(r.json.data.components[1].components[0].label, /DM me my games: off/);
  });
  test('picking gives the roles and removes their reactions that no longer match; every game = All', async () => {
    const w = await world();
    await pickerServer(w);
    await react(w, PLAYER, '🎯');
    const from = w.discord.reactionLog.length;
    const r = await pick(w, ['fortnite', 'cs2']);
    assert.equal(r.json.type, 6);
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'cs2']);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [roleOf(w, 'fortnite'), roleOf(w, 'cs2')].sort());
    assert.deepEqual(userDeletes(w, PLAYER, from), ['🎯'], 'the VALORANT reaction follows the command');
    assert.match(w.lastEdit().content, /Saved/);
    await pick(w, ['fortnite', 'valorant', 'cs2', 'deadlock']);
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, ALL)]);
    assert.match(w.lastEdit().content, /on \*\*All games\*\* instead/);
  });
  test('locked: "Your picks are locked by the server\'s staff"; nothing changes', async () => {
    const w = await world();
    await pickerServer(w, [opt('lock', 'on')]);
    await pick(w, ['fortnite']);
    w.db.db.prepare('UPDATE panel_picks SET first_at = ?').run(Date.now() - LOCK_GRACE - 1000);
    const r = await games(w);
    assert.match(r.json.data.content, /Your picks are locked by the server's staff\.\*\* Ask a moderator to change them\./);
    assert.equal(r.json.data.components[0].components[0].disabled, true);
    const p = await pick(w, ['cs2']);
    assert.equal(p.json.type, 7);
    assert.match(p.json.data.content, /locked by the server's staff/);
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite']);
  });
  test('DM me my games: open DMs = on (a short DM); closed = said plainly, stays off', async () => {
    const w = await world();
    await pickerServer(w);
    await pick(w, ['fortnite']);
    await dmButton(w);
    assert.match(w.lastEdit().content, /DMs on/);
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs WHERE user_id = ?', PLAYER).map((x) => x.source_id), ['fortnite']);
    await dmButton(w);
    assert.match(w.lastEdit().content, /DMs off/);
    w.discord.closedDms.add(PLAYER2);
    await pick(w, ['cs2'], PLAYER2);
    await dmButton(w, PLAYER2);
    assert.match(w.lastEdit().content, /Your DMs are closed to PatchPing/);
    assert.equal(w.rows('SELECT dm FROM panel_picks WHERE user_id = ?', PLAYER2)[0].dm, 0);
  });
  test('in DMs with the bot: their DM games; in a server with no game roles yet: said plainly', async () => {
    const w = await world();
    await ownerServer(w);
    const dm = await w.post({ ...w.payload({ guild: null, user: PLAYER }), data: { id: 'c2', name: 'games', type: 1 } });
    assert.match(dm.json.data.content, /Your DM updates/);
    const none = await games(w);
    assert.match(none.json.data.content, /hasn't set up game roles yet/);
  });
});

describe('the dashboard\'s game picker', () => {
  test('GET has the picker; settings, emoji, hide, post, make channel and roles; bad emoji refused', async () => {
    const w = await world();
    await ownerServer(w);
    const t = await w.link('g', G);
    let r = await w.api('/api/manage', { token: t });
    assert.equal(r.json.picker.posted, false);
    assert.deepEqual(r.json.picker.games.map((g) => g.emoji), ['🦙', '🎯', '💣', '🎩']);
    assert.deepEqual(r.json.picker.missing, [], 'the bot has every permission it needs');
    assert.equal(r.json.picker.listener, false, 'the pretend listener has no connection');
    r = await w.api('/api/manage/panel/make-roles', { token: t, method: 'POST', body: {} });
    assert.equal(r.json.made.length, 5);
    r = await w.api('/api/manage/panel/post', { token: t, method: 'POST', body: {} });
    assert.equal(r.json.created, true);
    assert.equal(r.json.picker.posted, true);
    const msg = panel(w).message_id;
    r = await w.api('/api/manage/panel/game', { token: t, method: 'POST', body: { id: 'fortnite', emoji: '🎮' } });
    assert.equal(r.status, 200);
    const mine = w.discord.reactionsOf(msg).filter((x) => x.users.includes(APP)).map((x) => x.emoji.name);
    assert.ok(mine.includes('🎮') && !mine.includes('🦙'), 'the old emoji cleared, the new one added');
    assert.equal((await w.api('/api/manage/panel/game', { token: t, method: 'POST', body: { id: 'cs2', emoji: '🎮' } })).status, 400, 'already used');
    assert.equal((await w.api('/api/manage/panel/game', { token: t, method: 'POST', body: { id: 'cs2', emoji: 'hello' } })).status, 400, 'not an emoji');
    assert.equal((await w.api('/api/manage/panel/game', { token: t, method: 'POST', body: { id: 'cs2', emoji: '<:pp:123456789012345678>' } })).status, 400, 'not this server\'s emoji');
    w.discord.emojis[G] = [{ id: '123456789012345678', name: 'pp' }];
    assert.equal((await w.api('/api/manage/panel/game', { token: t, method: 'POST', body: { id: 'cs2', emoji: '<:pp:123456789012345678>' } })).status, 200);
    assert.equal(w.rows("SELECT emoji FROM subs WHERE source_id = 'cs2'")[0].emoji, 'pp:123456789012345678');
    assert.ok(w.discord.reactionsOf(msg).some((x) => x.emoji.id === '123456789012345678' && x.users.includes(APP)));
    r = await w.api('/api/manage/panel/game', { token: t, method: 'POST', body: { id: 'deadlock', onPanel: false } });
    assert.ok(!r.json.picker.games.find((g) => g.id === 'deadlock').onPanel);
    assert.doesNotMatch(w.discord.messages.find((m) => m.id === msg).embeds[0].description, /Deadlock/);
    r = await w.api('/api/manage/panel/settings', { token: t, method: 'POST', body: { lock: true, dm: false } });
    assert.equal(r.json.picker.lock, true);
    assert.match(w.discord.messages.find((m) => m.id === msg).embeds[0].description, /You pick once/);
    assert.ok(!w.discord.reactionsOf(msg).some((x) => x.emoji.name === '📩'));
    r = await w.api('/api/manage/panel/make-channel', { token: t, method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.ok(r.json.channels.some((c) => c.id === r.json.channel));
    r = await w.api('/api/manage/role/make', { token: t, method: 'POST', body: { id: 'rust' } });
    assert.equal(r.json.role, w.discord.guilds[G].roles.find((x) => x.name === 'Rust updates').id);
  });
  test('only with the server\'s admin link', async () => {
    const w = await world();
    await ownerServer(w);
    assert.equal((await w.api('/api/manage/panel/post', { method: 'POST', body: {} })).status, 401);
    const me = await w.link('u', MEMBER);
    assert.equal((await w.api('/api/manage/picks', { token: me })).status, 403);
  });
});

describe('the gateway connection', () => {
  function socket() {
    const s = { sent: [], closed: null, handlers: {} };
    s.addEventListener = (t, fn) => { s.handlers[t] = fn; };
    s.send = (x) => s.sent.push(JSON.parse(x));
    s.close = (code) => { s.closed = code; };
    s.frame = (p) => s.handlers.message({ data: JSON.stringify(p) });
    return s;
  }
  async function connected(w) {
    const opened = [];
    w.gateway.open = async (url) => { const s = socket(); s.url = url; opened.push(s); return s; };
    await w.gateway.fetch(new Request('https://gateway/poke'));
    const s = opened.at(-1);
    s.frame({ op: 10, d: { heartbeat_interval: 41250 } });
    await w.gateway.idle();
    return { s, opened };
  }
  test('identifies with GUILDS + GUILD_MESSAGE_REACTIONS only (1025): no privileged intent, no message content', async () => {
    const w = await world();
    const { s } = await connected(w);
    assert.equal(s.url, 'wss://gateway.discord.gg/?v=10&encoding=json');
    const id = s.sent.find((x) => x.op === 2);
    assert.equal(id.d.intents, 1025);
    assert.equal(id.d.token, 'pretend-token');
    assert.ok(w.storage.alarm, 'the first heartbeat is on the alarm');
  });
  test('heartbeats on the alarm; READY saves the session; no answer to a heartbeat → resume on the resume address', async () => {
    const w = await world();
    const { s, opened } = await connected(w);
    s.frame({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess1', resume_gateway_url: 'wss://resume.discord.gg' } });
    s.frame({ op: 0, t: 'GUILD_CREATE', s: 2, d: { id: G, owner_id: OWNER, roles: [] } });
    await w.gateway.idle();
    await w.gateway.alarm();
    assert.deepEqual(s.sent.at(-1), { op: 1, d: 2 });
    const st = await w.storage.get('gw');
    assert.equal(st.sessionId, 'sess1');
    await w.gateway.alarm(); // no op 11 came back
    assert.equal(s.closed, 4000, 'closed resumable');
    const s2 = opened.at(-1);
    assert.notEqual(s2, s);
    assert.equal(s2.url, 'wss://resume.discord.gg/?v=10&encoding=json');
    s2.frame({ op: 10, d: { heartbeat_interval: 41250 } });
    await w.gateway.idle();
    assert.deepEqual(s2.sent.find((x) => x.op === 6).d, { token: 'pretend-token', session_id: 'sess1', seq: 2 });
  });
  test('Discord asks to reconnect (op 7): resumes; a dead session (4009): identifies again; a bad token (4004): stops', async () => {
    const w = await world();
    const { s, opened } = await connected(w);
    s.frame({ op: 0, t: 'READY', s: 1, d: { session_id: 'sess1', resume_gateway_url: 'wss://resume.discord.gg' } });
    s.frame({ op: 11 });
    s.frame({ op: 7 });
    await w.gateway.idle();
    assert.equal(opened.length, 2);
    opened[1].handlers.close({ code: 4009 });
    await w.gateway.idle();
    assert.equal((await w.storage.get('gw')).sessionId, null);
    await w.gateway.alarm(); // the retry
    assert.equal(opened.at(-1).url, 'wss://gateway.discord.gg/?v=10&encoding=json');
    opened.at(-1).handlers.close({ code: 4004 });
    await w.gateway.idle();
    assert.equal((await w.storage.get('gw')).stopped.code, 4004);
    const n = opened.length;
    await w.gateway.fetch(new Request('https://gateway/poke'));
    assert.equal(opened.length, n, 'stopped: the cron poke does not loop');
  });
  test('the cron pokes the listener; /health shows it', async () => {
    const w = await world();
    let opened = 0;
    w.gateway.open = async () => { opened++; return socket(); };
    const { default: worker } = await import('../src/worker.js');
    const waits = [];
    await worker.scheduled({ scheduledTime: Date.now() }, w.env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    assert.equal(opened, 1);
    const h = await w.api('/health');
    assert.equal(h.json.listener.connected, false, 'connected only after READY');
  });
  test('a reaction frame from the socket reaches the picker', async () => {
    const w = await world();
    await pickerServer(w);
    const { s } = await connected(w);
    const p = panel(w);
    s.frame({ op: 0, t: 'MESSAGE_REACTION_ADD', s: 3, d: { guild_id: G, channel_id: p.channel_id, message_id: p.message_id, user_id: PLAYER, emoji: { id: null, name: '🦙' }, member: { user: { id: PLAYER }, roles: [] } } });
    await w.gateway.idle();
    assert.ok(rolesHas(w, PLAYER).includes(roleOf(w, 'fortnite')));
  });
});

test('emoji: Unicode, keycaps, flags, server emojis; the variation selector is ignored when comparing', () => {
  for (const s of ['🦙', '⛏️', '1️⃣', '🇹🇳', '👍🏽', '🧑‍💻']) assert.ok(parseEmoji(s), s);
  for (const s of ['', 'a', 'hello', '🦙🦙', '<:x:1>']) assert.equal(parseEmoji(s), null, s);
  assert.deepEqual(parseEmoji('<a:party:123456789012345678>'), { name: 'party', id: '123456789012345678', animated: true });
  assert.equal(keyOf('⛏️'), keyOf('⛏'));
});

// ---- 06/12: roles by reconcile (one call), 429s waited out, "to fix" + the heal pass, the repair
describe('roles and reactions follow the saved picks, and heal themselves (06/12)', () => {
  const BOOST = '600000000000000020', HIGH = '600000000000000021'; // a managed role (Server Booster), a role above PatchPing
  const SOMEONE_GONE = '200000000000000099';
  // a picker with the first n catalogue games (18 fit with "DM me")
  async function bigPicker(w, n) {
    await w.cmd('setup', []);
    await w.select('g:cat:0', CATALOG.slice(0, n).map((g) => g.id));
    w.discord.members[G][PLAYER] = []; w.discord.members[G][PLAYER2] = [];
    await w.cmd('panel');
    const cfg = await panelConfig(w.env, G);
    assert.equal(cfg.games.length, n);
    return cfg;
  }
  const heals = (w) => w.rows('SELECT * FROM panel_heal ORDER BY user_id');
  const fakeSocket = () => ({ addEventListener() {}, send() {}, close() {} });
  const roleWrites = (w, from = 0) => w.discord.roleWrites.slice(from);
  const reactionsOf = (w, user) => w.discord.reactionsOf(panel(w).message_id).filter((r) => r.users.includes(user)).map((r) => r.emoji.name);
  // the listener's clock a few minutes on (a "to fix" member's turn has come)
  const minutesOn = (w, m) => { const t = Date.now() + m * 60000; w.gateway.now = () => t; };
  async function healNow(w) { await w.gateway.heal(); await w.gateway.idle(); }
  const savedPicks = (w, user, picks) => w.db.db.prepare('INSERT INTO panel_picks (guild_id, user_id, picks, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (guild_id, user_id) DO UPDATE SET picks = excluded.picks').run(G, user, JSON.stringify(picks), Date.now());

  test('the swap to All with 17 games is ONE role call; every other role (managed, above PatchPing) is kept exactly; the audit log says why', async () => {
    const w = await world();
    const cfg = await bigPicker(w, 17);
    w.discord.guilds[G].roles.push({ id: BOOST, name: 'Server Booster', position: 1, managed: true, permissions: '0' }, { id: HIGH, name: 'Admins', position: 8, permissions: '0' });
    w.discord.above.add(HIGH);
    w.discord.members[G][PLAYER] = [ROLE_QUIET, BOOST, HIGH];
    for (const x of cfg.games.slice(0, 16)) await react(w, PLAYER, x.emoji);
    assert.equal(rolesHas(w, PLAYER).length, 3 + 16);
    const from = w.discord.roleWrites.length;
    const r = await react(w, PLAYER, cfg.games[16].emoji);
    assert.equal(r.silly, true);
    const writes = roleWrites(w, from);
    assert.equal(writes.length, 1, 'one role call for 16 roles taken and 1 given');
    assert.equal(writes[0].method, 'PATCH');
    assert.equal(writes[0].ok, true);
    assert.match(decodeURIComponent(writes[0].reason), /PatchPing game picker/);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [ROLE_QUIET, BOOST, HIGH, cfg.allRole].sort());
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
    assert.deepEqual(reactionsOf(w, PLAYER), [], 'their 17 game reactions removed');
    assert.equal(heals(w).length, 0, 'nothing left to fix');
  });

  test('a 429 with a long retry_after is waited out as long as Discord says (or the bucket\'s reset), then the change goes through', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.limits.push({ kind: 'member', retry_after: 7 });
    const r = await react(w, PLAYER, '🦙');
    assert.deepEqual(r.failed, []);
    assert.ok(w.gateway.slept.includes(7000), 'waited 7 s');
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'fortnite')]);
    w.discord.limits.push({ kind: 'member', retry_after: 2, reset: 9 });
    await react(w, PLAYER, '🎯');
    assert.ok(w.gateway.slept.includes(9000), "the bucket's reset (9 s) is longer than retry_after: that one");
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [roleOf(w, 'fortnite'), roleOf(w, 'valorant')].sort());
    assert.equal(heals(w).length, 0);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM failures')[0].n, 0, 'no problem for the admins');
  });

  test('still refused after about 60 s: the member stays "to fix" (nothing silently dropped) and the alarm heals them later', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.limits.push({ kind: 'member', retry_after: 40 }, { kind: 'member', retry_after: 40 });
    const r = await react(w, PLAYER, '🦙');
    assert.equal(r.failed.length, 1);
    assert.ok(r.heal > Date.now(), 'a next try is planned');
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite'], 'the picks are saved');
    assert.deepEqual(rolesHas(w, PLAYER), []);
    const [h] = heals(w);
    assert.equal(h.user_id, PLAYER);
    assert.equal(h.tries, 1);
    assert.match(h.error, /slow down/);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM failures')[0].n, 0, 'a 429 is not a problem for the admins (yet)');
    // a couple of minutes later, the heartbeat alarm: the heal pass runs
    minutesOn(w, 3);
    w.gateway.open = async () => fakeSocket();
    await w.gateway.alarm();
    await w.gateway.idle();
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'fortnite')]);
    assert.equal(heals(w).length, 0);
    assert.equal(w.gateway.status().healed, 1);
  });

  test('the listener dies between saving the picks and Discord: the "to fix" mark was saved with them, so the heal pass repairs it (roles and reactions)', async () => {
    const w = await world();
    await pickerServer(w);
    const real = w.gateway.dc;
    w.gateway.dc = async (m, p, b, o) => { if (m === 'PATCH' && p.includes('/members/')) throw new Error('the listener restarted'); return real(m, p, b, o); };
    await assert.rejects(react(w, PLAYER, '🦙'), /restarted/);
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite']);
    assert.deepEqual(rolesHas(w, PLAYER), []);
    const [h] = heals(w);
    assert.ok(h && h.next_at >= Date.now() + HEAL_GUARD - 5000, 'marked before Discord was called, looked at again a little later');
    w.gateway.dc = real;
    await healNow(w);
    assert.deepEqual(rolesHas(w, PLAYER), [], 'not its turn yet (the change could still be running)');
    minutesOn(w, 3);
    await healNow(w);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'fortnite')]);
    assert.equal(heals(w).length, 0);
    // the same with a reaction removal cut off: the pending removal is not lost
    w.gateway.now = () => Date.now();
    await react(w, PLAYER, '⭐');
    const realQ = w.gateway.q.dc;
    w.gateway.q.dc = async (m, p) => { if (m === 'DELETE' && p.endsWith(`/${PLAYER}`)) throw new Error('the listener restarted'); return realQ(m, p); };
    await assert.rejects(react(w, PLAYER, '🎯'), /restarted/);
    assert.deepEqual(JSON.parse(heals(w)[0].reactions), ['⭐'], 'the removal waiting in the line was saved first');
    w.gateway.q.dc = realQ;
    minutesOn(w, 3);
    const from = w.discord.reactionLog.length;
    await healNow(w);
    assert.deepEqual(userDeletes(w, PLAYER, from), ['⭐']);
    assert.deepEqual(reactionsOf(w, PLAYER), ['🎯']);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'valorant')]);
    assert.equal(heals(w).length, 0);
  });

  test('a reaction removal that keeps getting 429s: waited out patiently, then kept "to fix" and removed by the heal pass', async () => {
    const w = await world();
    await pickerServer(w);
    await react(w, PLAYER, '⭐');
    for (let n = 0; n < 8; n++) w.discord.limits.push({ kind: 'reaction', retry_after: 2 });
    const r = await react(w, PLAYER, '🦙');
    assert.ok(w.gateway.q.waited429 >= 7, 'tried again and again');
    assert.ok(r.heal);
    assert.deepEqual(JSON.parse(heals(w)[0].reactions), ['⭐']);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'fortnite')], 'the roles went through');
    minutesOn(w, 3);
    await healNow(w);
    assert.deepEqual(reactionsOf(w, PLAYER), ['🦙']);
    assert.equal(heals(w).length, 0);
  });

  test('a role above PatchPing: the one call is refused, then role by role, the refused role is named for the admins and the others still change', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.above.add(roleOf(w, 'valorant'));
    const r = await react(w, PLAYER, '🎯');
    assert.deepEqual(r.failed, [{ role: roleOf(w, 'valorant'), why: 'perms' }]);
    assert.match(w.rows('SELECT error FROM failures ORDER BY id DESC')[0].error, new RegExp(`above <@&${roleOf(w, 'valorant')}>`));
    const r2 = await react(w, PLAYER, '💣');
    assert.deepEqual(r2.failed.map((f) => f.role), [roleOf(w, 'valorant')]);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'cs2')]);
    assert.equal(heals(w).length, 1, 'tried again later (the admins may fix the role order)');
    w.discord.above.clear();
    minutesOn(w, 30);
    await healNow(w);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [roleOf(w, 'valorant'), roleOf(w, 'cs2')].sort());
  });

  test('24 hours without success: PatchPing gives up and says so plainly in the server\'s problems', async () => {
    const w = await world();
    await pickerServer(w);
    savedPicks(w, PLAYER, ['fortnite']);
    w.db.db.prepare("INSERT INTO panel_heal (guild_id, user_id, mode, reactions, tries, next_at, first_at) VALUES (?, ?, 'fix', '[]', 9, 0, ?)").run(G, PLAYER, Date.now() - HEAL_GIVE_UP - 60000);
    w.discord.limits.push({ kind: 'member', retry_after: 70 });
    await healNow(w);
    assert.equal(heals(w).length, 0);
    assert.match(w.rows('SELECT error FROM failures ORDER BY id DESC')[0].error, /gave up .* after 24 hours: Discord asked to slow down.*Repair picker roles/);
  });

  test('fast clicks with stale role copies: the event\'s roles are only trusted when they are newer than PatchPing\'s last change', async () => {
    const w = await world();
    await pickerServer(w);
    await react(w, PLAYER, '🦙');
    w.gateway.touched.clear(); // a while ago
    const p = panel(w), F = roleOf(w, 'fortnite'), V = roleOf(w, 'valorant');
    const ev = (add, roles) => ({ guild_id: G, channel_id: CH1, message_id: p.message_id, user_id: PLAYER, emoji: { id: null, name: '🎯' }, ...(add ? { member: { user: { id: PLAYER }, roles } } : {}) });
    // add 🎯, remove it, add it again: the last event's copy says [F, V] (read before PatchPing took V away)
    await Promise.all([w.gateway.reaction(true, ev(true, [F])), w.gateway.reaction(false, ev(false)), w.gateway.reaction(true, ev(true, [F, V]))]);
    await w.gateway.idle();
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'valorant']);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [F, V].sort(), 'Discord asked again instead of trusting the stale copy');
  });

  test('rapid sequences: all 18 games at once, then ⭐ on and off, then one game: picks, roles and reactions end consistent', async () => {
    const w = await world();
    const cfg = await bigPicker(w, 18);
    const msg = panel(w).message_id;
    const ev = (emoji, add = true) => ({ guild_id: G, channel_id: CH1, message_id: msg, user_id: PLAYER, emoji: { id: null, name: emoji }, ...(add ? { member: { user: { id: PLAYER }, roles: [] } } : {}) });
    for (const x of cfg.games) w.discord.react(msg, { id: null, name: x.emoji }, PLAYER);
    const from = w.discord.roleWrites.length, log0 = w.discord.reactionLog.length;
    await Promise.all(cfg.games.map((x) => w.gateway.reaction(true, ev(x.emoji))));
    await w.gateway.idle();
    await echoRemovals(w, log0); // Discord's REACTION_REMOVE events for the 18 the bot removed: nothing changes
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
    assert.deepEqual(rolesHas(w, PLAYER), [cfg.allRole]);
    assert.deepEqual(reactionsOf(w, PLAYER), []);
    assert.ok(roleWrites(w, from).length <= 18 && roleWrites(w, from).every((x) => x.method === 'PATCH'), 'never one call per role');
    // ⭐ on, ⭐ off, 🦙: fired together, every event with a stale copy of their roles
    const log1 = w.discord.reactionLog.length;
    w.discord.react(msg, { id: null, name: '⭐' }, PLAYER);
    const star = w.gateway.reaction(true, ev('⭐'));
    w.discord.reactions.get(msg).find((r) => r.key === '⭐').users.delete(PLAYER);
    const unstar = w.gateway.reaction(false, ev('⭐', false));
    w.discord.react(msg, { id: null, name: '🦙' }, PLAYER);
    await Promise.all([star, unstar, w.gateway.reaction(true, ev('🦙'))]);
    await w.gateway.idle();
    await echoRemovals(w, log1);
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite']);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'fortnite')]);
    assert.deepEqual(reactionsOf(w, PLAYER), ['🦙'], 'their reactions are a subset of their picks');
    assert.equal(heals(w).length, 0);
  });

  test('the one-time repair after the update (once per picker): drifted picks decided from the roles held, roles and reactions made to match', async () => {
    const w = await world();
    await pickerServer(w);
    const msg = panel(w).message_id, F = roleOf(w, 'fortnite'), V = roleOf(w, 'valorant'), C = roleOf(w, 'cs2'), A = roleOf(w, ALL);
    // the owner's case: saved picks [] but 2 game roles + the All role, his reactions gone but 📩 and one game
    savedPicks(w, PLAYER, []); w.discord.members[G][PLAYER] = [F, V, A, ROLE_QUIET];
    w.discord.react(msg, { id: null, name: '📩' }, PLAYER); w.discord.react(msg, { id: null, name: '🎯' }, PLAYER);
    // saved [] with a game role (no All role): those games
    savedPicks(w, PLAYER2, []); w.discord.members[G][PLAYER2] = [C];
    w.discord.react(msg, { id: null, name: '🦙' }, PLAYER2); w.discord.react(msg, { id: null, name: '💣' }, PLAYER2);
    // saved picks that aren't empty win: Discord follows them
    savedPicks(w, MEMBER, ['fortnite']); w.discord.members[G][MEMBER] = [V];
    w.discord.react(msg, { id: null, name: '🦙' }, MEMBER); w.discord.react(msg, { id: null, name: '🎯' }, MEMBER);
    // reacted while the listener was away (no saved picks): left alone; someone who left the server: dropped
    w.discord.react(msg, { id: null, name: '🦙' }, FRIEND);
    savedPicks(w, SOMEONE_GONE, ['cs2']);
    w.db.db.prepare('UPDATE panels SET repaired_at = NULL').run(); // a picker posted before the update
    w.gateway.open = async () => fakeSocket();
    await w.gateway.fetch(new Request('https://gateway/poke'));
    await w.gateway.idle();
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [A, ROLE_QUIET].sort(), 'the All role kept, the game roles gone, other roles untouched');
    assert.deepEqual(reactionsOf(w, PLAYER), ['📩'], '"DM me" is theirs; the game reaction went');
    assert.deepEqual(picksOf(w, PLAYER2), ['cs2']);
    assert.deepEqual(rolesHas(w, PLAYER2), [C]);
    assert.deepEqual(reactionsOf(w, PLAYER2), ['💣']);
    assert.deepEqual(picksOf(w, MEMBER), ['fortnite']);
    assert.deepEqual(rolesHas(w, MEMBER), [F]);
    assert.deepEqual(reactionsOf(w, MEMBER), ['🦙']);
    assert.deepEqual(reactionsOf(w, FRIEND), ['🦙']);
    assert.deepEqual(rolesHas(w, FRIEND), [ROLE_MODS]);
    assert.equal(heals(w).length, 0, 'everyone done (the one who left is dropped)');
    assert.ok(panel(w).repaired_at > 0);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM failures')[0].n, 0);
    // once: the next pokes don't run it again
    const calls = w.discord.calls.length;
    await w.gateway.fetch(new Request('https://gateway/poke'));
    await w.gateway.idle();
    assert.equal(w.discord.calls.filter((c, i) => i >= calls && /reactions\/[^/]+\?limit/.test(c.path)).length, 0);
    assert.equal(w.discord.calls.filter((c, i) => i >= calls && c.method === 'PATCH' && /members/.test(c.path)).length, 0);
  });

  test('"Repair picker roles": the dashboard button and /updates panel repair:True (saved picks win; nobody else is touched)', async () => {
    const w = await world();
    await pickerServer(w);
    const msg = panel(w).message_id, C = roleOf(w, 'cs2'), F = roleOf(w, 'fortnite');
    assert.ok(panel(w).repaired_at > 0, 'a picker made after the update is not repaired by itself');
    savedPicks(w, PLAYER2, []); w.discord.members[G][PLAYER2] = [C];
    w.discord.react(msg, { id: null, name: '🦙' }, PLAYER2);
    w.discord.react(msg, { id: null, name: '🦙' }, FRIEND);
    const t = await w.link('g', G);
    const r = await w.api('/api/manage/panel/repair', { token: t, method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.repair.queued, 1);
    assert.equal(r.json.repair.unsaved, 1);
    assert.match(r.json.text, /1 member with saved picks is being checked now.*1 member reacted without saved picks.*can't be checked/);
    await w.gateway.idle();
    assert.deepEqual(rolesHas(w, PLAYER2), [], 'saved picks [] win for a manual repair');
    assert.deepEqual(reactionsOf(w, PLAYER2), []);
    assert.deepEqual(reactionsOf(w, FRIEND), ['🦙']);
    // the slash command
    savedPicks(w, PLAYER, ['fortnite']);
    const s = await w.cmd('panel', [opt('repair', true, 5)]);
    assert.equal(s.json.type, 5);
    await w.gateway.idle();
    assert.match(w.lastEdit().content, /Game picker updated in[\s\S]*🔧 \*\*Repair:\*\* 2 members with saved picks are being checked now/);
    assert.deepEqual(rolesHas(w, PLAYER), [F]);
    assert.equal(heals(w).length, 0);
    // not posted: said plainly
    const w2 = await world();
    await ownerServer(w2);
    const t2 = await w2.link('g', G);
    const no = await w2.api('/api/manage/panel/repair', { token: t2, method: 'POST', body: {} });
    assert.equal(no.status, 400);
    assert.match(no.json.error, /not posted/);
  });

  test('/games and staff changes go through the same single call (a member\'s whole change, never role by role)', async () => {
    const w = await world();
    await pickerServer(w);
    const from = w.discord.roleWrites.length;
    await w.post(w.payload({ type: 3, custom_id: 'm:pick', values: ['fortnite', 'valorant', 'cs2'], user: PLAYER, perms: NOTHING }));
    assert.equal(roleWrites(w, from).length, 1);
    await w.select(`p:${PLAYER}`, ['deadlock']);
    assert.equal(roleWrites(w, from).length, 2);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, 'deadlock')]);
  });
});

test('patient(): waits retry_after (or the bucket reset when longer), tries again, gives up when the ~60 s budget is spent', async () => {
  const naps = [];
  const answers = [{ ok: false, status: 429, retryAfter: 5000 }, { ok: false, status: 429, retryAfter: 100, remaining: 0, resetAfter: 3000 }, { ok: true, status: 200 }];
  const dc = async () => answers.shift();
  const r = await patient(dc, 'PATCH', '/x', {}, { nap: async (ms) => naps.push(ms) });
  assert.equal(r.ok, true);
  assert.deepEqual(naps, [5000, 3000]);
  const naps2 = [];
  const r2 = await patient(async () => ({ ok: false, status: 429, retryAfter: 40000 }), 'PATCH', '/x', {}, { nap: async (ms) => naps2.push(ms) });
  assert.equal(r2.status, 429);
  assert.deepEqual(naps2, [40000], 'a second 40 s wait would pass 60 s: the caller keeps it "to fix"');
});

test('migration 0003 is additive: old subscriptions keep working, shown on the picker by default', async () => {
  const w = await world();
  await ownerServer(w);
  const cols = w.rows('PRAGMA table_info(subs)').map((c) => c.name);
  assert.ok(cols.includes('emoji') && cols.includes('on_panel'));
  assert.ok(w.rows('SELECT on_panel, emoji FROM subs').every((r) => r.on_panel === 1 && r.emoji === null));
});
