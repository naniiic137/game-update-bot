// The game picker for new members (06/12, the owner: "if someone new joins the server they can pick their games
// without scrolling too much"): the "Pick my games" button on the picker, its own channel at the top
// (/updates panel create:True, the dashboard), the pin, the shared-channel hint, the footer hint on update posts.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, OWNER, MEMBER, CH1, CH2, CH3, VOICE, APP, NOTHING } from './kit/world.js';
import { LOCK_GRACE, ALL, PICKER_CHANNEL, PICKER_TOPIC, panelConfig } from '../src/panel.js';

const opt = (name, value, type = 3) => ({ type, name, value });
const content = (w, r) => (r.json.type === 5 || r.json.type === 6 ? w.lastEdit().content : r.json.data.content);
const PLAYER = '200000000000000011', PLAYER2 = '200000000000000012';
const CAT = '700000000000000020', CH4 = '700000000000000021';
// the update channel's overwrites (src/panel.js channelOverwrites) with the bot's permissions in the pretend server
const EVERYONE_OW = { id: G, type: 0, allow: String(1024 + 65536 + 64), deny: String(2048n + (1n << 35n) + (1n << 36n) + (1n << 38n)) };
const BOT_OW = { id: APP, type: 1, allow: String(1024 + 2048 + 16384 + 64 + 65536 + 8192), deny: '0' };

async function pickerServer(w, options = []) {
  await ownerServer(w); // CH1 = the update channel, Fortnite + VALORANT + CS2 + Deadlock on
  w.discord.members[G][PLAYER] = []; w.discord.members[G][PLAYER2] = [];
  return w.cmd('panel', options);
}
const panel = (w) => w.rows('SELECT * FROM panels WHERE guild_id = ?', G)[0];
const msgOf = (w, id) => w.discord.messages.find((m) => m.id === id);
const roleOf = (w, game) => (game === ALL ? panel(w).all_role_id : w.rows('SELECT role_id FROM subs WHERE guild_id = ? AND source_id = ?', G, game)[0].role_id);
const picksOf = (w, user) => JSON.parse(w.rows('SELECT picks FROM panel_picks WHERE guild_id = ? AND user_id = ?', G, user)[0]?.picks || '[]');
const rolesHas = (w, user) => w.discord.members[G][user] || [];
const userDeletes = (w, user, from = 0) => w.discord.reactionLog.slice(from).filter((x) => x.method === 'DELETE' && x.user === user).map((x) => x.key);
// a member presses a button on a message (component_type 2)
const press = (w, custom_id, o = {}) => w.post({ ...w.payload({ type: 3, custom_id, perms: NOTHING, user: PLAYER, ...o }), data: { custom_id, component_type: 2 } });
const pick = (w, values, user = PLAYER) => w.post(w.payload({ type: 3, custom_id: 'm:pick', values, user, perms: NOTHING }));
async function react(w, user, name) {
  const p = panel(w), emoji = { id: null, name };
  w.discord.react(p.message_id, emoji, user);
  const out = await w.gateway.reaction(true, { guild_id: G, channel_id: p.channel_id, message_id: p.message_id, user_id: user, emoji, member: { user: { id: user, username: 'p' + user.slice(-2) }, roles: [...rolesHas(w, user)] } });
  await w.gateway.idle();
  return out;
}
const pickerChannels = (w) => w.discord.guilds[G].channels.filter((c) => c.name === PICKER_CHANNEL);

describe('"Pick my games": a button on the picker that opens the private /games menu, for anyone', () => {
  test('08/12: the button is hidden by default (members just react); button:on shows it, button:off removes it again', async () => {
    const w = await world();
    await pickerServer(w);
    const msg = msgOf(w, panel(w).message_id);
    assert.deepEqual(msg.components || [], [], 'no button by default');
    assert.doesNotMatch(msg.embeds[0].description, /Pick my games/);
    assert.match(msg.embeds[0].description, /React to get pinged when a game you play gets an update\./);
    await w.cmd('panel', [opt('button', 'on')]);
    const on = msgOf(w, panel(w).message_id);
    assert.equal(on.components[0].components[0].custom_id, 'm:open');
    assert.match(on.embeds[0].description, /press \*\*Pick my games\*\* below/);
    await w.cmd('panel', [opt('button', 'off')]);
    assert.deepEqual(msgOf(w, panel(w).message_id).components, [], 'removed from the posted picker');
  });
  test('the picker carries the button (when on); a member without any permission gets the same private menu as /games, their picks pre-selected', async () => {
    const w = await world();
    await pickerServer(w, [opt('button', 'on')]);
    const msg = msgOf(w, panel(w).message_id);
    const btn = msg.components[0].components[0];
    assert.deepEqual([btn.type, btn.style, btn.custom_id, btn.label, btn.emoji.name], [2, 1, 'm:open', 'Pick my games', '🎮']);
    assert.match(msg.embeds[0].description, /press \*\*Pick my games\*\* below/);
    await react(w, PLAYER, '🎯');
    const before = msg.edited || 0;
    const r = await press(w, 'm:open', { message: { id: msg.id } });
    assert.equal(r.json.type, 4, 'a new answer, not an edit of the picker');
    assert.equal(r.json.data.flags & 64, 64, 'only they see it');
    assert.match(r.json.data.content, /Your games here.*VALORANT/);
    const menu = r.json.data.components[0].components[0];
    assert.equal(menu.custom_id, 'm:pick');
    assert.deepEqual(menu.options.map((o) => [o.value, o.emoji.name]), [['fortnite', '🦙'], ['valorant', '🎯'], ['cs2', '💣'], ['deadlock', '🎩'], [ALL, '⭐']]);
    assert.deepEqual(menu.options.filter((o) => o.default).map((o) => o.value), ['valorant']);
    assert.match(r.json.data.components[1].components[0].label, /DM me my games: off/);
    assert.equal(msg.edited || 0, before, 'the picker itself never changes');
    // the same answer as /games, word for word
    const g = await w.post({ ...w.payload({ user: PLAYER, perms: NOTHING }), data: { id: 'c2', name: 'games', type: 1 } });
    assert.deepEqual(g.json, r.json);
  });
  test('picks made from the button follow like /games: roles, reactions that no longer match removed, every game = All', async () => {
    const w = await world();
    await pickerServer(w);
    await react(w, PLAYER, '🎯');
    await press(w, 'm:open');
    const from = w.discord.reactionLog.length;
    await pick(w, ['fortnite', 'cs2']);
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite', 'cs2']);
    assert.deepEqual(rolesHas(w, PLAYER).sort(), [roleOf(w, 'fortnite'), roleOf(w, 'cs2')].sort());
    assert.deepEqual(userDeletes(w, PLAYER, from), ['🎯']);
    await pick(w, ['fortnite', 'valorant', 'cs2', 'deadlock']);
    assert.deepEqual(picksOf(w, PLAYER), [ALL]);
    assert.deepEqual(rolesHas(w, PLAYER), [roleOf(w, ALL)]);
    const again = await press(w, 'm:open');
    assert.deepEqual(again.json.data.components[0].components[0].options.filter((o) => o.default).map((o) => o.value), [ALL]);
  });
  test('the lock: a locked member pressing the button gets the locked message and a disabled menu; staff are not locked', async () => {
    const w = await world();
    await pickerServer(w, [opt('lock', 'on')]);
    await pick(w, ['fortnite']);
    w.db.db.prepare('UPDATE panel_picks SET first_at = ?').run(Date.now() - LOCK_GRACE - 1000);
    const r = await press(w, 'm:open');
    assert.match(r.json.data.content, /Your picks are locked by the server's staff\.\*\* Ask a moderator to change them\./);
    assert.equal(r.json.data.components[0].components[0].disabled, true);
    const p = await pick(w, ['cs2']);
    assert.match(p.json.data.content, /locked by the server's staff/);
    assert.deepEqual(picksOf(w, PLAYER), ['fortnite']);
    const staff = await press(w, 'm:open', { user: OWNER, perms: String(0x20) });
    assert.notEqual(staff.json.data.components[0].components[0].disabled, true);
  });
  test('a server with no game roles yet: said plainly; in DMs the button is out of date', async () => {
    const w = await world();
    await ownerServer(w);
    assert.match((await press(w, 'm:open')).json.data.content, /hasn't set up game roles yet/);
    assert.match((await press(w, 'm:open', { guild: null })).json.data.content, /out of date/);
  });
});

describe('/updates panel create:True: the picker in its own read-only channel at the top, pinned', () => {
  test('in the update channel\'s category: made at its top with the update channel\'s overwrites, the picker moved there and pinned; twice = the same channel', async () => {
    const w = await world();
    const chans = w.discord.guilds[G].channels;
    chans.push({ id: CAT, name: 'Game news', type: 4, position: 0 }, { id: CH4, name: 'patch-talk', type: 0, position: 0, parent_id: CAT });
    Object.assign(chans.find((c) => c.id === CH1), { parent_id: CAT, position: 3 });
    const first = await pickerServer(w);
    assert.match(content(w, first), /📌 Pinned in <#700000000000000002>/);
    assert.match(content(w, first), /ℹ️ The picker shares <#700000000000000002> with update posts.*`\/updates panel create:True`/, 'the old setup: said, nothing moved');
    const old = panel(w);
    assert.equal(old.channel_id, CH1);

    const r = await w.cmd('panel', [opt('create', true, 5)]);
    const [ch] = pickerChannels(w);
    assert.ok(ch, 'made');
    assert.deepEqual([ch.type, ch.topic, ch.parent_id], [0, PICKER_TOPIC, CAT]);
    assert.equal(PICKER_TOPIC, 'Pick the games you want updates for: react below, or type /mysettings anywhere (your games, DMs on or off).');
    assert.deepEqual(ch.permission_overwrites, [EVERYONE_OW, BOT_OW], 'members read, react and press; never type or make threads');
    assert.deepEqual(w.discord.positionCalls.at(-1), [{ id: ch.id, position: 0 }, { id: CH4, position: 1 }, { id: CH1, position: 2 }], 'first in the category, the others keep their order');
    const inCat = chans.filter((c) => c.parent_id === CAT).sort((a, b) => a.position - b.position).map((c) => c.id);
    assert.deepEqual(inCat, [ch.id, CH4, CH1]);
    const p = panel(w);
    assert.equal(p.channel_id, ch.id);
    assert.equal(p.picker_channel_id, ch.id);
    assert.ok(msgOf(w, old.message_id).deleted, 'the old picker went');
    const msg = msgOf(w, p.message_id);
    assert.equal(msg.channel, ch.id);
    assert.equal(msg.pinned, true);
    assert.deepEqual(msg.components, [], 'no Pick my games button by default (08/12)');
    assert.ok(w.discord.reactionsOf(p.message_id).some((x) => x.emoji.name === '🦙' && x.users.includes(APP)), 'its reactions too');
    const text = content(w, r);
    assert.match(text, new RegExp(`🎮 Made <#${ch.id}> at the top of its category`));
    assert.match(text, /📌 Pinned/);
    assert.doesNotMatch(text, /shares/, 'its own channel now');
    assert.equal((await panelConfig(w.env, G)).shared, false);

    const pins = w.discord.pinCalls.length, n = chans.length, positions = w.discord.positionCalls.length;
    const again = await w.cmd('panel', [opt('create', true, 5)]);
    assert.equal(chans.length, n, 'no second channel');
    assert.equal(pickerChannels(w).length, 1);
    assert.equal(panel(w).message_id, p.message_id, 'the same picker, edited in place');
    assert.equal(w.discord.pinCalls.length, pins, 'already pinned: no second pin');
    assert.equal(w.discord.positionCalls.length, positions, 'its place is left as it is');
    assert.match(content(w, again), new RegExp(`Its own channel is still <#${ch.id}>`));
  });
  test('no category: the top of the server\'s channel list (position 0, the other text channels after it, voice untouched)', async () => {
    const w = await world();
    await pickerServer(w);
    await w.cmd('panel', [opt('create', true, 5)]);
    const [ch] = pickerChannels(w);
    assert.equal(ch.parent_id, null);
    assert.deepEqual(w.discord.positionCalls.at(-1), [{ id: ch.id, position: 0 }, { id: CH2, position: 1 }, { id: CH1, position: 2 }, { id: CH3, position: 3 }]);
    assert.ok(!w.discord.positionCalls.at(-1).some((x) => x.id === VOICE));
    assert.match(w.lastEdit().content, /at the top of the server's channel list/);
  });
  test('no picker yet: create:True makes the channel and posts the picker there (roles too); the picker channel deleted: a new one', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cmd('panel', [opt('create', true, 5)]);
    const [ch] = pickerChannels(w);
    assert.equal(panel(w).channel_id, ch.id);
    assert.match(w.lastEdit().content, /Game picker posted in/);
    assert.match(w.lastEdit().content, /Made 5 roles/);
    w.discord.gone.add(ch.id);
    await w.cmd('panel', [opt('create', true, 5)]);
    const made = pickerChannels(w).filter((c) => !w.discord.gone.has(c.id));
    assert.equal(made.length, 1);
    assert.notEqual(made[0].id, ch.id);
  });
  test('the top can\'t be set (Discord refuses the order): still made and used, the admin is told to drag it', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.noPerms.add('positions');
    await w.cmd('panel', [opt('create', true, 5)]);
    const [ch] = pickerChannels(w);
    assert.equal(panel(w).channel_id, ch.id);
    assert.match(w.lastEdit().content, /couldn't be moved to the top.*drag it there/);
  });
  test('without Manage Channels: said plainly with the re-invite button, nothing made; channel + create = pick one', async () => {
    const w = await world();
    await pickerServer(w);
    const r = await w.cmd('panel', [opt('create', true, 5)], { appPerms: String(268528720 - 16) });
    assert.match(r.json.data.content, /can't make the picker channel.*Manage Channels/);
    assert.equal(r.json.data.components[0].components[0].label, 'Re-invite PatchPing');
    assert.equal(pickerChannels(w).length, 0);
    const both = await w.post(w.payload({ sub: 'panel', options: [opt('channel', CH2, 7), opt('create', true, 5)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    assert.match(both.json.data.content, /either/);
    assert.equal(pickerChannels(w).length, 0);
  });
  test('non-admins can\'t use /updates panel (create:True included): nothing is made', async () => {
    const w = await world();
    await pickerServer(w);
    for (const o of [{ user: PLAYER, perms: NOTHING }, { user: MEMBER, perms: String(0x400 | 0x800 | 0x2000) }]) {
      const r = await w.cmd('panel', [opt('create', true, 5)], o);
      assert.match(r.json.data.content, /managed by this server's admins/);
    }
    assert.equal(pickerChannels(w).length, 0);
    assert.equal(panel(w).channel_id, CH1);
  });
});

describe('the pin', () => {
  test('posted = pinned; an automatic update doesn\'t pin again or fight an unpin by hand; /updates panel pins it again', async () => {
    const w = await world();
    await pickerServer(w);
    const p = panel(w), msg = msgOf(w, p.message_id);
    assert.equal(msg.pinned, true);
    assert.deepEqual(w.discord.pinCalls, [{ method: 'PUT', channel: CH1, message: p.message_id }]);
    assert.equal(p.pinned_id, p.message_id);
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock', 'rust']); // the picker follows (refresh)
    assert.equal(w.discord.pinCalls.length, 1);
    msg.pinned = false; // a moderator unpinned it
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock']);
    assert.equal(w.discord.pinCalls.length, 1, 'left alone');
    assert.equal((await panelConfig(w.env, G)).pinned, false, 'and known as not pinned');
    await w.cmd('panel');
    assert.equal(w.discord.pinCalls.length, 2);
    assert.equal(msg.pinned, true);
    assert.equal((await panelConfig(w.env, G)).pinned, true);
  });
  test('without Manage Messages (or Pin Messages): skipped with a note, the picker is still posted; with it later: pinned', async () => {
    const w = await world();
    await ownerServer(w);
    const r = await w.cmd('panel', [], { appPerms: String(268528720 - 8192) });
    assert.match(content(w, r), /Game picker posted/);
    assert.match(content(w, r), /📌 Not pinned: PatchPing needs \*\*Pin Messages\*\* \(or \*\*Manage Messages\*\*\) in <#700000000000000002> to pin it\./);
    assert.equal(w.discord.pinCalls.length, 0, 'not even tried');
    assert.match(panel(w).pin_note, /Pin Messages/);
    const t = await w.link('g', G);
    const v = await w.api('/api/manage', { token: t });
    assert.equal(v.json.picker.pinned, false);
    assert.match(v.json.picker.pinNote, /Pin Messages/);
    await w.cmd('panel');
    assert.equal(msgOf(w, panel(w).message_id).pinned, true);
    assert.equal(panel(w).pin_note, null);
  });
  test('Discord refuses the pin anyway (403), or the channel is full of pins: said plainly, nothing else fails', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.noPerms.add('pins');
    await w.cmd('panel');
    assert.match(w.lastEdit().content, /Game picker posted/);
    assert.match(w.lastEdit().content, /Not pinned: PatchPing needs \*\*Pin Messages\*\*/);
    w.discord.noPerms.delete('pins');
    const real = w.discord.handle;
    w.discord.handle = async (method, path, body, headers) => (/\/messages\/pins\//.test(path) ? new Response(JSON.stringify({ message: 'Maximum number of pins reached (250)', code: 30003 }), { status: 400 }) : real(method, path, body, headers));
    await w.cmd('panel');
    assert.match(w.lastEdit().content, /already has the most pins Discord allows/);
  });
});

describe('the shared-channel hint: only when the picker shares a channel with update posts', () => {
  test('the update channel: said; another channel: not; a game\'s own channel there: said again', async () => {
    const w = await world();
    await pickerServer(w);
    assert.equal((await panelConfig(w.env, G)).shared, true);
    await w.post(w.payload({ sub: 'panel', options: [opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    assert.equal(panel(w).channel_id, CH2);
    assert.doesNotMatch(w.lastEdit().content, /shares/);
    assert.equal((await panelConfig(w.env, G)).shared, false);
    await w.post(w.payload({ sub: 'channel', options: [opt('game', 'cs2'), opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    await w.cmd('panel');
    assert.match(w.lastEdit().content, /shares <#700000000000000003> with update posts/);
    const t = await w.link('g', G);
    assert.equal((await w.api('/api/manage', { token: t })).json.picker.shared, true);
  });
  test('a game that is off doesn\'t count; nothing is moved by itself', async () => {
    const w = await world();
    await pickerServer(w);
    await w.post(w.payload({ sub: 'panel', options: [opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    await w.post(w.payload({ sub: 'channel', options: [opt('game', 'rust'), opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock']); // rust off again
    assert.equal((await panelConfig(w.env, G)).shared, false);
    assert.equal(pickerChannels(w).length, 0);
    assert.equal(panel(w).channel_id, CH2);
  });
});

describe('the dashboard', () => {
  test('shows the shared channel and the pin; "Move the picker to its own channel at the top" = create:True; twice = the same channel', async () => {
    const w = await world();
    await pickerServer(w);
    const t = await w.link('g', G);
    let r = await w.api('/api/manage', { token: t });
    assert.deepEqual([r.json.picker.shared, r.json.picker.pinned, r.json.picker.pickerChannel], [true, true, null]);
    r = await w.api('/api/manage/panel/picker-channel', { token: t, method: 'POST', body: {} });
    assert.equal(r.status, 200);
    const [ch] = pickerChannels(w);
    assert.equal(r.json.channel, ch.id);
    assert.equal(r.json.existed, false);
    assert.equal(r.json.top, true);
    assert.equal(r.json.pin.ok, true);
    assert.deepEqual([r.json.picker.channel, r.json.picker.pickerChannel, r.json.picker.shared, r.json.picker.pinned], [ch.id, ch.id, false, true]);
    assert.ok(r.json.channels.some((c) => c.id === ch.id), 'the channel list knows it');
    assert.deepEqual(ch.permission_overwrites, [EVERYONE_OW, BOT_OW]);
    r = await w.api('/api/manage/panel/picker-channel', { token: t, method: 'POST', body: {} });
    assert.equal(r.json.existed, true);
    assert.equal(pickerChannels(w).length, 1);
  });
  test('"Make a picker channel" before any picker: posts it there; "Update the picker" pins it again', async () => {
    const w = await world();
    await ownerServer(w);
    const t = await w.link('g', G);
    const r = await w.api('/api/manage/panel/picker-channel', { token: t, method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.created, true);
    assert.equal(r.json.made.length, 5);
    const m = msgOf(w, panel(w).message_id);
    m.pinned = false;
    const u = await w.api('/api/manage/panel/post', { token: t, method: 'POST', body: {} });
    assert.equal(u.json.picker.pinned, true);
    assert.equal(m.pinned, true);
  });
  test('without Manage Channels: a plain 403', async () => {
    const w = await world();
    await pickerServer(w);
    w.discord.noPerms.add('channels');
    const t = await w.link('g', G);
    const r = await w.api('/api/manage/panel/picker-channel', { token: t, method: 'POST', body: {} });
    assert.equal(r.status, 403);
    assert.match(r.json.error, /Manage Channels/);
  });
});

describe('update posts teach /games', () => {
  test('a server with a picker: the footer ends with "Pick your games: /games"; without a picker, and in DMs: not', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cmd('dm', [opt('game', 'fortnite')], { guild: null, user: MEMBER });
    const t0 = Date.parse('2026-12-05T20:00:00Z');
    await w.cron(t0);
    w.net.epic = { version: '43.20' };
    await w.cron(t0 + 16 * 60000);
    const posts = () => w.discord.messages.filter((m) => /Fortnite Update/.test(m.embeds?.[0]?.title || ''));
    const [noPicker, dm] = [posts().find((m) => !m.dmUser), posts().find((m) => m.dmUser)];
    assert.ok(noPicker && dm);
    assert.doesNotMatch(noPicker.embeds[0].footer.text, /\/games/);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel');
    w.net.epic = { version: '43.30' };
    await w.cron(t0 + 32 * 60000);
    const withPicker = posts().filter((m) => !m.dmUser).pop();
    assert.notEqual(withPicker, noPicker);
    assert.equal(withPicker.embeds[0].footer.text, `${noPicker.embeds[0].footer.text} · Pick your games: /games`);
    for (const m of posts().filter((x) => x.dmUser)) assert.doesNotMatch(m.embeds[0].footer.text, /\/games/, 'DMs: no hint');
    // the update kept for /updates latest is the post as it was (the hint is added when sending)
    assert.doesNotMatch(w.rows("SELECT last_post FROM sources WHERE id = 'fortnite'")[0].last_post, /Pick your games/);
  });
});

test('/updates help mentions the button and create:True, and stays under Discord\'s 2000 characters', async () => {
  const w = await world();
  const r = await w.cmd('help', [], { guild: null });
  assert.match(r.json.data.content, /react/);
  assert.match(r.json.data.content, /`create:True` gives it its own channel at the top/); // round 2: words from src/help.js
  assert.ok(r.json.data.content.length <= 2000);
});

test('migration 0006 is additive: an old picker row keeps working (not pinned, no picker channel)', async () => {
  const w = await world();
  w.db.db.prepare('INSERT INTO panels (guild_id, channel_id, message_id, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(G, CH1, '900000000000000999');
  const cfg = await panelConfig(w.env, G);
  assert.deepEqual([cfg.pinned, cfg.pinNote, cfg.pickerChannel], [false, null, null]);
});
