// 08/12, the owner: "fix the patchping bot, he keeps sending me DMs and I don't know how to turn it off", and to-do
// #110: "there's no clear way a normal member can change anything". Every DM carries "Stop these DMs" (one tap, every
// server), "Change my games" and, on an update, "Mute <game>"; the switch is respected by EVERY DM path (they all go
// through src/dm.js); /mysettings is every member's own settings place (= /games = the picker's "Pick my games").
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { world, ownerServer, G, OWNER, MEMBER, FRIEND, CH1, NOTHING } from './kit/world.js';
import { FakeD1 } from './kit/fake-d1.js';
import { FIX } from './kit/fake-net.js';
import { LOCK_GRACE, ALL } from '../src/panel.js';
import { STOP_ID, ON_ID, SETTINGS_ID, muteId, unmuteId } from '../src/dm.js';
import { resend, summaryText } from '../src/latest.js';
import { makeDiscord } from '../src/discord.js';
import { RUN } from '../src/checker.js';

const T0 = Date.parse('2026-12-05T20:01:00Z'), MIN = 60000, STEP = 16 * MIN;
const opt = (name, value, type = 3) => ({ type, name, value });
const PLAYER = '200000000000000011';
const dmsTo = (w, user) => w.discord.messages.filter((m) => m.dmUser === user);
const lastDmTo = (w, user) => dmsTo(w, user).at(-1);
const buttonIds = (m) => (m.components || []).flatMap((r) => r.components || []).map((c) => c.custom_id).filter(Boolean);
// a button pressed by someone: in their DMs (no server: i.user) or in a server (i.member)
const press = (w, custom_id, { user = MEMBER, guild = null, flags = 0, perms = NOTHING, components = [], values } = {}) =>
  w.post({ ...w.payload({ type: 3, custom_id, user, guild, perms, message: { id: '990000000000000001', flags, components } }), data: { custom_id, component_type: values ? 3 : 2, ...(values ? { values } : {}) } });
const command = (w, name, { user = MEMBER, guild = null, perms = NOTHING, installed = true, options } = {}) => w.post({ ...w.payload({ user, guild, perms, installed }), data: { id: 'c9', name, type: 1, ...(options ? { options } : {}) } });
const content = (w, r) => (r.json.type === 5 || r.json.type === 6 ? w.lastEdit().content : r.json.data.content);

// a new CS2 update (n = 1, 2, ...): the cron posts it to everyone following CS2
let news = null;
async function cs2Update(w, n) {
  if (!news) news = structuredClone(FIX.steam['730_all']);
  const fresh = structuredClone(news);
  for (let k = 1; k <= n; k++) fresh.appnews.newsitems.unshift({ gid: String(1859999999999990 + k), title: `Counter-Strike 2 Update ${k}`, url: `https://store.steampowered.com/news/app/730/view/${k}`, date: Math.floor((T0 + k * STEP) / 1000), tags: ['patchnotes'], feedname: 'steam_community_announcements' });
  w.net.steam['730_all'] = fresh;
  return w.cron(T0 + n * STEP);
}
async function dmFollower(w, user = MEMBER, game = 'cs2') {
  await ownerServer(w); // CH1 + Fortnite, VALORANT, CS2, Deadlock
  await w.cmd('dm', [opt('game', game)], { guild: null, user });
  await w.cron(T0); // the first read only saves
}

describe('one gate: every DM goes through src/dm.js', () => {
  test('only src/dm.js opens a DM channel; every file that DMs imports sendDm (a new DM path must use it)', () => {
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.js'));
    const opens = files.filter((f) => /users\/@me\/channels|recipient_id/.test(readFileSync(new URL(f, dir), 'utf8')));
    assert.deepEqual(opens, ['dm.js'], 'a DM channel is opened only by sendDm (it checks "Stop these DMs" first)');
    for (const f of ['checker.js', 'latest.js', 'interactions.js', 'panel.js']) assert.match(readFileSync(new URL(f, dir), 'utf8'), /import \{[^}]*\bsendDm\b[^}]*\} from '\.\/dm\.js'/, f);
    // nobody bypasses the switch by hand: "off: false" is never passed
    for (const f of files) assert.doesNotMatch(readFileSync(new URL(f, dir), 'utf8'), /\boff:\s*false\b/, f);
  });
});

describe('"Stop these DMs": one tap, every DM path', () => {
  test('an update DM carries Stop / Change my games / Mute CS2; Stop in DMs (no server) = a clear answer with "Turn DMs back on"; nothing more is sent; back on = DMs again', async () => {
    const w = await world();
    await dmFollower(w);
    await cs2Update(w, 1);
    const dm = lastDmTo(w, MEMBER);
    assert.ok(dm, 'the update came to their DMs');
    assert.deepEqual(buttonIds(dm), [STOP_ID, SETTINGS_ID, muteId('cs2')]);
    assert.deepEqual(dm.components[0].components.map((c) => c.label), ['Stop these DMs', 'Change my games', 'Mute CS2']);

    const r = await press(w, STOP_ID);
    assert.equal(r.json.type, 4, 'a new answer under the DM');
    assert.equal(r.json.data.flags & 64, 64);
    assert.match(r.json.data.content, /PatchPing won't DM you any more\*\*, from any server/);
    assert.deepEqual(buttonIds(r.json.data), [ON_ID, SETTINGS_ID]);
    assert.equal(r.json.data.components[0].components[0].label, 'Turn DMs back on');
    assert.equal(w.rows('SELECT off FROM dm_prefs WHERE user_id = ?', MEMBER)[0].off, 1);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE user_id = ?', MEMBER)[0].n, 1, 'their games are kept');

    const before = dmsTo(w, MEMBER).length, posts = w.discord.messages.filter((m) => m.channel === CH1).length;
    await cs2Update(w, 2);
    assert.equal(dmsTo(w, MEMBER).length, before, 'no DM any more');
    assert.ok(w.discord.messages.filter((m) => m.channel === CH1).length > posts, 'the server channel still gets it');

    const on = await press(w, ON_ID);
    assert.match(on.json.data.content, /DMs from PatchPing are on again/);
    assert.deepEqual(buttonIds(on.json.data), [STOP_ID, SETTINGS_ID]);
    await cs2Update(w, 3);
    assert.equal(dmsTo(w, MEMBER).length, before + 1, 'DMs again');
  });
  test('DMs already queued when they press Stop are dropped, not sent later', async () => {
    const w = await world();
    await dmFollower(w);
    news = null;
    const fresh = structuredClone(FIX.steam['730_all']);
    fresh.appnews.newsitems.unshift({ gid: '1859999999999981', title: 'Counter-Strike 2 Update Q', url: 'https://store.steampowered.com/news/app/730/view/9', date: Math.floor(T0 / 1000), tags: ['patchnotes'], feedname: 'steam_community_announcements' });
    w.net.steam['730_all'] = fresh;
    await w.cron(T0 + STEP, { budget: 0 }); // found and queued, nothing sent yet
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM deliveries WHERE kind = 'dm' AND status = 'queued'")[0].n, 1);
    await press(w, STOP_ID);
    assert.equal(w.rows("SELECT status FROM deliveries WHERE kind = 'dm'")[0].status, 'dropped');
    await w.cron(T0 + STEP + MIN);
    assert.equal(dmsTo(w, MEMBER).length, 0);
  });
  test('a DM queued before the switch (written straight to the outbox) is dropped by the cron itself', async () => {
    const w = await world();
    await dmFollower(w);
    w.db.db.prepare('INSERT INTO dm_prefs (user_id, off, updated_at) VALUES (?, 1, 0)').run(MEMBER);
    w.db.db.prepare("INSERT INTO updates (source_id, ukey, title, embed, created_at) VALUES ('cs2', 'k:x', 't', '{\"title\":\"x\"}', ?)").run(T0 + STEP);
    w.db.db.prepare("INSERT INTO deliveries (update_id, kind, target, status, next_at, created_at) SELECT id, 'dm', ?, 'queued', 0, ? FROM updates WHERE ukey = 'k:x'").run(MEMBER, T0 + STEP);
    const s = await w.cron(T0 + STEP + MIN);
    assert.equal(dmsTo(w, MEMBER).length, 0);
    assert.equal(w.rows("SELECT status FROM deliveries WHERE kind = 'dm'")[0].status, 'dropped');
    assert.ok(s.dropped >= 1);
  });
  test('every other DM path says "your DMs are off" and sends nothing: test DM (command, button, website), /updates latest in DMs, the picker\'s DM me (button and reaction)', async () => {
    const w = await world();
    await dmFollower(w);
    await press(w, STOP_ID);
    const quiet = () => assert.equal(dmsTo(w, MEMBER).length, 0, 'nothing reached their DMs');
    // /updates test where:dm (in DMs)
    let r = await w.cmd('test', [opt('where', 'dm')], { guild: null, user: MEMBER });
    assert.match(content(w, r), /Your DMs from PatchPing are off/);
    assert.deepEqual(buttonIds(r.json.data), [ON_ID]);
    // the "Send me a test DM" button
    r = await press(w, 'dmtest');
    assert.match(content(w, r), /Your DMs from PatchPing are off/);
    // the website's "Test my DMs"
    const t = await w.link('u', MEMBER);
    const api = await w.api('/api/me/test', { token: t, method: 'POST', body: {} });
    assert.equal(api.status, 409);
    assert.equal(api.json.off, true);
    // /updates latest in DMs
    r = await w.cmd('latest', [], { guild: null, user: MEMBER });
    assert.match(content(w, r), /Your DMs from PatchPing are off/);
    const direct = await resend(w.env, makeDiscord(w.env), [{ id: 'cs2', name: 'CS2', target: null, roles: [] }], { dm: MEMBER }); // the re-send itself checks too
    assert.equal(direct.dmOff, true);
    assert.match(summaryText(direct, { dm: true }), /Your DMs from PatchPing are off/);
    quiet();
    // the game picker's "DM me": the button in /mysettings and the 📩 reaction
    w.discord.members[G][MEMBER] = [];
    await w.cmd('panel', []);
    await w.post(w.payload({ type: 3, custom_id: 'm:pick', values: ['fortnite'], user: MEMBER, perms: NOTHING }));
    r = await press(w, 'm:dm', { guild: G, flags: 64 });
    assert.match(w.lastEdit().content, /Your DMs from PatchPing are off\*\* \(every server\), so this stays off/);
    assert.equal(w.rows('SELECT dm FROM panel_picks WHERE user_id = ?', MEMBER)[0].dm, 0);
    const p = w.rows('SELECT * FROM panels WHERE guild_id = ?', G)[0], emoji = { id: null, name: '📩' };
    w.discord.react(p.message_id, emoji, MEMBER);
    const out = await w.gateway.reaction(true, { guild_id: G, channel_id: p.channel_id, message_id: p.message_id, user_id: MEMBER, emoji, member: { user: { id: MEMBER, username: 'm' }, roles: [] } });
    await w.gateway.idle();
    assert.equal(out.dm, 'closed', 'stays off, their 📩 reaction removed');
    quiet();
  });
});

describe('"Mute <game>": one game out of their DMs, with Undo', () => {
  test('mute CS2 from its DM: no more CS2 DMs (their other games still come); Undo brings it back; picking it again in their DM games lifts the mute', async () => {
    const w = await world();
    await dmFollower(w);
    await w.cmd('dm', [opt('game', 'valorant')], { guild: null, user: MEMBER });
    await cs2Update(w, 1);
    const r = await press(w, muteId('cs2'));
    assert.match(r.json.data.content, /CS2 muted\*\*: no more CS2 DMs/);
    assert.deepEqual(buttonIds(r.json.data), [unmuteId('cs2'), STOP_ID, SETTINGS_ID]);
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs WHERE user_id = ?', MEMBER).map((x) => x.source_id), ['valorant']);
    const n = dmsTo(w, MEMBER).length;
    await cs2Update(w, 2);
    assert.equal(dmsTo(w, MEMBER).length, n, 'no CS2 DM');
    const u = await press(w, unmuteId('cs2'));
    assert.match(u.json.data.content, /CS2\*\* DMs are back on/);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_mutes')[0].n, 0);
    await cs2Update(w, 3);
    assert.equal(dmsTo(w, MEMBER).length, n + 1);
    // muted again, then turned on by hand in their DM games: the mute goes
    await press(w, muteId('cs2'));
    await w.select('d:cat:0', ['cs2', 'valorant'], { guild: null, user: MEMBER, message: { components: [] } });
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_mutes')[0].n, 0);
  });
  test("a muted game isn't added back by a server's game picker (DM me)", async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', []);
    await press(w, muteId('fortnite'), { user: PLAYER });
    await w.post(w.payload({ type: 3, custom_id: 'm:pick', values: ['fortnite', 'cs2'], user: PLAYER, perms: NOTHING }));
    await press(w, 'm:dm', { user: PLAYER, guild: G, flags: 64 });
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs WHERE user_id = ?', PLAYER).map((x) => x.source_id), ['cs2']);
  });
  test('a made-up or unknown game on the button: "out of date", nothing changes', async () => {
    const w = await world();
    assert.match((await press(w, 'dm:mute:nope-not-a-game')).json.data.content, /isn't known any more/);
    assert.match((await press(w, 'dm:mute:a b')).json.data.content, /out of date/);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_mutes')[0].n, 0);
  });
});

describe('/mysettings: every member\'s own settings place', () => {
  async function pickerServer(w, options = []) {
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    return w.cmd('panel', options);
  }
  const panel = (w) => w.rows('SELECT * FROM panels WHERE guild_id = ?', G)[0];
  const roleOf = (w, game) => (game === ALL ? panel(w).all_role_id : w.rows('SELECT role_id FROM subs WHERE guild_id = ? AND source_id = ?', G, game)[0].role_id);
  const picksOf = (w) => JSON.parse(w.rows('SELECT picks FROM panel_picks WHERE guild_id = ? AND user_id = ?', G, PLAYER)[0]?.picks || '[]');
  const mine = (w) => w.discord.members[G][PLAYER];
  const pick = (w, values) => w.post(w.payload({ type: 3, custom_id: 'm:pick', values, user: PLAYER, perms: NOTHING }));

  test('in a server: private; = /games = Pick my games; games menu, All games explained, DM me, DMs on/off, My DM games', async () => {
    const w = await world();
    await pickerServer(w);
    const r = await command(w, 'mysettings', { user: PLAYER, guild: G });
    assert.equal(r.json.type, 4);
    assert.equal(r.json.data.flags & 64, 64);
    const text = r.json.data.content;
    assert.match(text, /Your games here\*\* \(only you see this\): none yet/);
    assert.match(text, /\*\*All games\*\* = one role for every game on this server's picker/);
    assert.match(text, /DMs from PatchPing:\*\* 🔔 on/);
    assert.equal(r.json.data.components[0].components[0].custom_id, 'm:pick');
    assert.deepEqual(r.json.data.components[1].components.map((c) => c.custom_id), ['m:dm', STOP_ID, 'm:mydm', 'm:ping']);
    const g = await command(w, 'games', { user: PLAYER, guild: G });
    assert.deepEqual(g.json, r.json, '/games is the same place');
    const b = await press(w, 'm:open', { user: PLAYER, guild: G });
    assert.deepEqual(b.json, r.json, '"Pick my games" too');
    const d = await press(w, 'm:mydm', { user: PLAYER, guild: G, flags: 64 });
    assert.match(d.json.data.content, /Your DM updates/);
    assert.equal(d.json.data.components[0].components[0].custom_id, 'd:cat:0');
    // a member's own DM games menu works in the server (it only changes theirs)
    const s = await w.select('d:cat:0', ['valorant'], { user: PLAYER, perms: NOTHING, message: { components: d.json.data.components } });
    assert.equal(s.json.type, 7);
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs WHERE user_id = ?', PLAYER).map((x) => x.source_id), ['valorant']);
  });
  test('add and remove games: one role change each, their picker reactions that no longer match removed, /mysettings shows it', async () => {
    const w = await world();
    await pickerServer(w);
    const p = panel(w), emoji = { id: null, name: '🎯' };
    w.discord.react(p.message_id, emoji, PLAYER); // they reacted VALORANT on the picker
    await w.gateway.reaction(true, { guild_id: G, channel_id: p.channel_id, message_id: p.message_id, user_id: PLAYER, emoji, member: { user: { id: PLAYER, username: 'p' }, roles: [] } });
    await w.gateway.idle();
    assert.deepEqual(picksOf(w), ['valorant']);
    let shown = await command(w, 'mysettings', { user: PLAYER, guild: G });
    assert.deepEqual(shown.json.data.components[0].components[0].options.filter((o) => o.default).map((o) => o.value), ['valorant'], 'reactions show in /mysettings');
    const writes = w.discord.roleWrites.length, from = w.discord.reactionLog.length;
    await pick(w, ['fortnite', 'cs2']); // add two, remove VALORANT
    assert.deepEqual(picksOf(w), ['fortnite', 'cs2']);
    assert.deepEqual(mine(w).slice().sort(), [roleOf(w, 'fortnite'), roleOf(w, 'cs2')].sort());
    assert.equal(w.discord.roleWrites.slice(writes).filter((x) => x.user === PLAYER).length, 1, 'one PATCH for the whole change');
    assert.deepEqual(w.discord.reactionLog.slice(from).filter((x) => x.method === 'DELETE' && x.user === PLAYER).map((x) => x.key), ['🎯'], 'the VALORANT reaction follows');
    assert.match(w.lastEdit().content, /✅ Saved/);
    await pick(w, ['cs2']); // remove Fortnite
    assert.deepEqual(mine(w), [roleOf(w, 'cs2')]);
    shown = await command(w, 'mysettings', { user: PLAYER, guild: G });
    assert.match(shown.json.data.content, /Your games here\*\* \(only you see this\): CS2/);
    await pick(w, ['fortnite', 'valorant', 'cs2', 'deadlock']); // anti-select-all still: every game = All games
    assert.deepEqual(picksOf(w), [ALL]);
    assert.deepEqual(mine(w), [roleOf(w, ALL)]);
  });
  test('locked by staff: said clearly, the games menu is disabled and changes nothing; DMs on/off still works (their inbox)', async () => {
    const w = await world();
    await pickerServer(w, [opt('lock', 'on')]);
    await pick(w, ['fortnite']);
    w.db.db.prepare('UPDATE panel_picks SET first_at = ?').run(Date.now() - LOCK_GRACE - 1000);
    const r = await command(w, 'mysettings', { user: PLAYER, guild: G });
    assert.match(r.json.data.content, /Your picks are locked by the server's staff\.\*\* Ask a moderator to change them\. \(Turning DMs on or off below still works/);
    assert.equal(r.json.data.components[0].components[0].disabled, true);
    const p = await pick(w, ['cs2']);
    assert.match(p.json.data.content, /locked by the server's staff/);
    assert.deepEqual(picksOf(w), ['fortnite']);
    // Stop all DMs from the settings answer: allowed, and the answer is updated in place
    const s = await press(w, STOP_ID, { user: PLAYER, guild: G, flags: 64 });
    assert.equal(s.json.type, 7);
    assert.match(s.json.data.content, /won't DM you any more/);
    assert.match(s.json.data.content, /DMs from PatchPing:\*\* 🔕 off/);
    assert.equal(s.json.data.components[0].components[0].disabled, true, 'still locked');
    assert.equal(s.json.data.components[1].components.find((c) => c.custom_id === ON_ID).label, 'Turn DMs back on');
    // and "DM me my games" (this server) is not bound by the lock either
    await press(w, ON_ID, { user: PLAYER, guild: G, flags: 64 });
    await press(w, 'm:dm', { user: PLAYER, guild: G, flags: 64 });
    assert.match(w.lastEdit().content, /DMs on: PatchPing just sent you a short DM/);
  });
  test('in DMs: their DM games and the DMs switch; a server without game roles: their DM settings', async () => {
    const w = await world();
    let r = await command(w, 'mysettings', { user: MEMBER });
    assert.match(r.json.data.content, /Your DM updates/);
    const last = r.json.data.components.at(-1).components;
    assert.equal(last.at(-1).custom_id, STOP_ID);
    await press(w, STOP_ID);
    r = await command(w, 'mysettings', { user: MEMBER });
    assert.match(r.json.data.content, /DMs from PatchPing are off\*\* \(every server\)/);
    assert.equal(r.json.data.components.at(-1).components.at(-1).custom_id, ON_ID);
    assert.ok(!buttonIds({ components: r.json.data.components }).includes('dmtest'), 'no test DM while DMs are off');
    await ownerServer(w);
    r = await command(w, 'mysettings', { user: PLAYER, guild: G });
    assert.match(r.json.data.content, /hasn't set up game roles yet/);
    assert.deepEqual(r.json.data.components[0].components.map((c) => c.custom_id), [STOP_ID, 'm:mydm']);
  });
  test('"Change my games" under a DM opens their settings in DMs', async () => {
    const w = await world();
    const r = await press(w, SETTINGS_ID);
    assert.equal(r.json.type, 4);
    assert.match(r.json.data.content, /Your DM updates/);
  });
});

describe('findable', () => {
  test('the picker, the "DM me" hello, the test DM, /updates help and a member\'s "not for you" answer all point at /mysettings or the Stop button', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', []);
    const p = w.rows('SELECT * FROM panels WHERE guild_id = ?', G)[0];
    const picker = w.discord.messages.find((m) => m.id === p.message_id);
    assert.match(picker.embeds[0].description, /\*\*Your settings\*\* \(your games, DMs on or off\): type `\/mysettings` anywhere/);
    assert.match(picker.embeds[0].description, /every DM has a \*\*Stop these DMs\*\* button/);
    await w.post(w.payload({ type: 3, custom_id: 'm:pick', values: ['fortnite'], user: PLAYER, perms: NOTHING }));
    await press(w, 'm:dm', { user: PLAYER, guild: G, flags: 64 });
    const hello = lastDmTo(w, PLAYER);
    assert.match(hello.content, /Press \*\*Stop these DMs\*\* below/);
    assert.match(hello.content, /\/mysettings/);
    assert.deepEqual(buttonIds(hello), [STOP_ID, SETTINGS_ID], 'no game: no Mute button');
    w.db.db.exec('DELETE FROM cooldowns');
    await w.cmd('test', [opt('where', 'dm')], { guild: null, user: FRIEND });
    const test = lastDmTo(w, FRIEND);
    assert.match(test.content, /Stop these DMs/);
    assert.deepEqual(buttonIds(test), [STOP_ID, SETTINGS_ID]);
    const help = await w.cmd('help', [], { guild: null });
    assert.match(help.json.data.content, /`\/mysettings`/);
    assert.match(help.json.data.content, /Stop these DMs/);
    const no = await w.cmd('list', [], { user: MEMBER, perms: NOTHING });
    assert.match(no.json.data.content, /\/mysettings/);
  });
});

test('the personal page shows "DMs are off" and turns them back on (or off)', async () => {
  const w = await world();
  await press(w, STOP_ID);
  const t = await w.link('u', MEMBER);
  assert.equal((await w.api('/api/me', { token: t })).json.dmsOff, true);
  assert.equal((await w.api('/api/me/dms', { token: t, method: 'POST', body: { on: 'yes' } })).status, 400);
  assert.equal((await w.api('/api/me/dms', { token: t, method: 'POST', body: { on: true } })).json.dmsOff, false);
  assert.equal((await w.api('/api/me', { token: t })).json.dmsOff, false);
  await w.api('/api/me/dms', { token: t, method: 'POST', body: { on: false } });
  assert.equal(w.rows('SELECT off FROM dm_prefs WHERE user_id = ?', MEMBER)[0].off, 1);
});

describe('migration 0007 is additive', () => {
  test('applied on top of 0001-0006 with data in it: nothing changes, no prefs row = DMs on', async () => {
    const dir = new URL('../migrations/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const upto = files.indexOf('0007_dm_settings.sql'); assert.ok(upto > 0); files.splice(upto + 1); // (later migrations: their own tests)
    const sql = readFileSync(new URL('0007_dm_settings.sql', dir), 'utf8').replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, /\b(DROP|DELETE|UPDATE|RENAME|ALTER TABLE \w+ DROP)\b/i, 'only new tables');
    const db = new FakeD1();
    for (const f of files.slice(0, -1)) db.db.exec(readFileSync(new URL(f, dir), 'utf8'));
    db.db.exec("INSERT INTO dm_users (user_id, dm_channel_id, created_at) VALUES ('1', '8', 1); INSERT INTO dm_subs (user_id, source_id, created_at) VALUES ('1', 'cs2', 1)");
    const before = JSON.stringify([db.rows('SELECT * FROM dm_users'), db.rows('SELECT * FROM dm_subs')]);
    db.db.exec(readFileSync(new URL('0007_dm_settings.sql', dir), 'utf8'));
    assert.equal(JSON.stringify([db.rows('SELECT * FROM dm_users'), db.rows('SELECT * FROM dm_subs')]), before);
    assert.deepEqual(db.rows('SELECT * FROM dm_prefs'), []);
    // and a whole world on all migrations: a follower with no prefs row still gets the DM
    const w = await world();
    await dmFollower(w);
    news = null;
    await cs2Update(w, 1);
    assert.equal(dmsTo(w, MEMBER).length, 1);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_prefs')[0].n, 0);
  });
});

// 08/12, the independent check (L1-L8)
describe('follow-ups from the review', () => {
  const ownFeeds = (w, user, n) => { // n added games (feeds) this person follows in DMs
    for (let k = 0; k < n; k++) {
      const id = `rss:${String(k).padStart(16, '0')}`;
      w.db.db.prepare("INSERT INTO sources (id, kind, name, config, created_at) VALUES (?, 'rss', ?, '{}', 0)").run(id, `Feed ${k}`);
      w.db.db.prepare('INSERT INTO dm_subs (user_id, source_id, created_at) VALUES (?, ?, 0)').run(user, id);
    }
  };
  const ids = (data) => data.components.flatMap((r) => r.components).map((c) => c.custom_id).filter(Boolean);

  test('L1: /mysettings in a server where PatchPing isn\'t (only added to their account): their DM settings, not the admins\' "add PatchPing" answer', async () => {
    const w = await world();
    const r = await command(w, 'mysettings', { user: PLAYER, guild: G, installed: false });
    assert.equal(r.json.type, 4);
    assert.match(r.json.data.content, /PatchPing isn't in this server, so there are no game roles to pick here/);
    assert.match(r.json.data.content, /Your DM updates/);
    assert.ok(ids(r.json.data).includes(STOP_ID));
    const g = await command(w, 'games', { user: PLAYER, guild: G, installed: false });
    assert.match(g.json.data.content, /Your DM updates/);
  });
  test('L2: "Stop all DMs" pressed on "My DM games" (in a server) redraws their DM games, not their server picks', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', []);
    const d = await press(w, 'm:mydm', { user: PLAYER, guild: G, flags: 64 });
    const s = await press(w, STOP_ID, { user: PLAYER, guild: G, flags: 64, components: d.json.data.components });
    assert.equal(s.json.type, 7);
    assert.match(s.json.data.content, /won't DM you any more/);
    assert.match(s.json.data.content, /Your DM updates/);
    assert.doesNotMatch(s.json.data.content, /Your games here/);
    assert.equal(s.json.data.components[0].components[0].custom_id, 'd:cat:0');
    // and on their server settings it stays the server settings
    const m = await command(w, 'mysettings', { user: PLAYER, guild: G });
    const on = await press(w, ON_ID, { user: PLAYER, guild: G, flags: 64, components: m.json.data.components });
    assert.match(on.json.data.content, /Your games here/);
  });
  test('L3: more than 75 added games: every menu is kept, the buttons give way, and the text says `/mysettings dms:off`; that works', async () => {
    const w = await world();
    ownFeeds(w, MEMBER, 80);
    let r = await command(w, 'mysettings', { user: MEMBER });
    assert.equal(r.json.data.components.length, 5);
    assert.ok(r.json.data.components.every((row) => row.components[0].type === 3), 'five game menus, no button row');
    assert.equal(r.json.data.components.at(-1).components[0].custom_id, 'd:own:3');
    assert.match(r.json.data.content, /`\/mysettings dms:off` turns all DMs off/);
    r = await command(w, 'mysettings', { user: MEMBER, options: [{ type: 3, name: 'dms', value: 'off' }] });
    assert.match(r.json.data.content, /PatchPing won't DM you any more/);
    assert.match(r.json.data.content, /`\/mysettings dms:on` turns all DMs back on/);
    assert.equal(w.rows('SELECT off FROM dm_prefs WHERE user_id = ?', MEMBER)[0].off, 1);
    r = await command(w, 'mysettings', { user: MEMBER, options: [{ type: 3, name: 'dms', value: 'on' }] });
    assert.equal(w.rows('SELECT off FROM dm_prefs WHERE user_id = ?', MEMBER)[0].off, 0);
  });
  test('L4: a muted added game shows its name (not its id) and can be unmuted from an "Unmute a game" menu', async () => {
    const w = await world();
    w.db.db.prepare("INSERT INTO sources (id, kind, name, config, created_at) VALUES ('rss:ab12ab12ab12ab12', 'rss', 'Patch Blog', '{}', 0)").run();
    w.db.db.prepare("INSERT INTO dm_subs (user_id, source_id, created_at) VALUES (?, 'rss:ab12ab12ab12ab12', 0)").run(MEMBER);
    await press(w, muteId('rss:ab12ab12ab12ab12'));
    const r = await command(w, 'mysettings', { user: MEMBER });
    assert.match(r.json.data.content, /\*\*Muted:\*\* Patch Blog \(pick one under \*\*Unmute a game\*\*/);
    assert.doesNotMatch(r.json.data.content, /rss:ab12/);
    const menu = r.json.data.components.find((row) => row.components[0].custom_id === 'dm:unmutes').components[0];
    assert.deepEqual(menu.options.map((o) => [o.label, o.value]), [['Patch Blog', 'rss:ab12ab12ab12ab12']]);
    const u = await press(w, 'dm:unmutes', { flags: 64, components: r.json.data.components, values: ['rss:ab12ab12ab12ab12', 'cs2'] });
    assert.equal(u.json.type, 7);
    assert.match(u.json.data.content, /Back in your DMs: \*\*Patch Blog\*\*/);
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs WHERE user_id = ?', MEMBER).map((x) => x.source_id), ['rss:ab12ab12ab12ab12'], 'cs2 was never muted: not added');
    assert.ok(!ids(u.json.data).includes('dm:unmutes'), 'nothing muted any more: no menu');
    // no room (4 menus): no Unmute menu, and the text doesn't promise one
    const w2 = await world();
    ownFeeds(w2, MEMBER, 60);
    w2.db.db.prepare("INSERT INTO dm_mutes (user_id, source_id, created_at) VALUES (?, 'rss:0000000000000001', 0)").run(MEMBER);
    const r2 = await command(w2, 'mysettings', { user: MEMBER });
    assert.ok(!ids(r2.json.data).includes('dm:unmutes'));
    assert.match(r2.json.data.content, /press \*\*Undo\*\* under its DM/);
    assert.ok(ids(r2.json.data).includes(STOP_ID), 'the buttons still fit');
  });
  test('L5: the website\'s Test my DMs with DMs off: refused before the 30-second wait is used up', async () => {
    const w = await world();
    await press(w, STOP_ID);
    const t = await w.link('u', MEMBER);
    assert.equal((await w.api('/api/me/test', { token: t, method: 'POST', body: {} })).status, 409);
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM cooldowns WHERE k LIKE 'dmtest:%'")[0].n, 0);
    await w.api('/api/me/dms', { token: t, method: 'POST', body: { on: true } });
    assert.equal((await w.api('/api/me/test', { token: t, method: 'POST', body: {} })).status, 200, 'right away');
  });
  test('L6: a Stop pressed while a cron run is sending counts before that person\'s DM', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER });
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: FRIEND });
    await w.cron(T0);
    const old = RUN.gateEvery;
    RUN.gateEvery = 0; // read the switches again before every DM (the real run: when it is 5 s old)
    const handle = w.discord.handle;
    let first = null;
    w.discord.handle = async (method, path, body, headers) => {
      const r = await handle(method, path, body, headers);
      if (!first && method === 'POST' && /^\/channels\/8\d+\/messages$/.test(path)) { // the first DM went out: the other person presses Stop now
        first = w.discord.dmUser[path.split('/')[2]];
        w.db.db.prepare('INSERT INTO dm_prefs (user_id, off, updated_at) VALUES (?, 1, 0)').run(first === MEMBER ? FRIEND : MEMBER);
      }
      return r;
    };
    try { news = null; await cs2Update(w, 1); } finally { RUN.gateEvery = old; w.discord.handle = handle; }
    assert.ok(first);
    assert.equal(w.discord.messages.filter((m) => m.dmUser).length, 1, 'only the first one');
    assert.equal(w.rows("SELECT status FROM deliveries WHERE kind = 'dm' AND target = ?", first === MEMBER ? FRIEND : MEMBER)[0].status, 'dropped');
  });
  test('L7: "Undo" (unmute) for a game they never muted, or pressed twice: changes nothing', async () => {
    const w = await world();
    const r = await press(w, unmuteId('cs2'));
    assert.match(r.json.data.content, /isn't muted/);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs')[0].n, 0, 'not added to their DMs');
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER });
    await press(w, muteId('cs2'));
    assert.match((await press(w, unmuteId('cs2'))).json.data.content, /DMs are back on/);
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER }); // they turn it off by hand
    assert.match((await press(w, unmuteId('cs2'))).json.data.content, /isn't muted/);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs')[0].n, 0, 'the old Undo doesn\'t bring it back');
  });
  test('L8: the picker says why a 📩 reaction can disappear and how to turn DMs back on', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cmd('panel', []);
    const p = w.rows('SELECT * FROM panels WHERE guild_id = ?', G)[0];
    assert.match(w.discord.messages.find((m) => m.id === p.message_id).embeds[0].description, /Reaction removed\? Your DMs are off or closed: `\/mysettings` turns them back on/);
  });
});
