// Round 2 (08/12, the owner: "it's super confusing. I want a way to make it stop sending DMs in a Discord server, a way
// to leave servers I added it to, and an explanation of each command and setting there is, with a section for staff
// and a section for normal members" + "even stop pings, not just DMs"). All with a pretend Discord: no real call.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { world, ownerServer, G, G2, OWNER, MEMBER, FRIEND, CH1, ROLE, MANAGE, NOTHING } from './kit/world.js';
import { FakeD1 } from './kit/fake-d1.js';
import { FIX } from './kit/fake-net.js';
import { ALL, panelConfig } from '../src/panel.js';
import { COMMANDS } from '../src/commands.js';
import { COMMAND_HELP, SETTING_HELP, HELP_PAGES, helpPage, helpData } from '../src/help.js';
import { inviteUrl } from '../src/site.js';
import { purge } from '../src/checker.js';
import { KEEP_DAYS } from '../src/server.js';

const T0 = Date.parse('2026-12-05T20:01:00Z'), MIN = 60000, STEP = 16 * MIN, DAY = 86400000;
const opt = (name, value, type = 3) => ({ type, name, value });
const PLAYER = '200000000000000011';
const content = (w, r) => (r.json.type === 5 || r.json.type === 6 ? w.lastEdit().content : r.json.data.content);
const dmsTo = (w, user) => w.discord.messages.filter((m) => m.dmUser === user);
const posts = (w, ch = CH1) => w.discord.messages.filter((m) => m.channel === ch && m.embeds?.[0]?.title !== '🎮 Pick your games');
const ids = (m) => (m.components || []).flatMap((r) => r.components || []).map((c) => c.custom_id).filter(Boolean);
// (the "Ping me here" wait between two changes is skipped here: the tests press it on purpose; its own test keeps it)
const press = (w, custom_id, { user = PLAYER, guild = G, perms = NOTHING, flags = 64, roles = [], values, wait = false } = {}) =>
  (custom_id === 'm:ping' && !wait ? w.db.db.exec("DELETE FROM cooldowns WHERE k LIKE 'pingme:%'") : null,
  w.post({ ...w.payload({ type: 3, custom_id, user, guild, perms, roles, message: { id: '990000000000000001', flags, components: [] } }), data: { custom_id, component_type: values ? 3 : 2, ...(values ? { values } : {}) } }));
const command = (w, name, { user = PLAYER, guild = G, perms = NOTHING, options, roles = [] } = {}) => w.post({ ...w.payload({ user, guild, perms, roles }), data: { id: 'c9', name, type: 1, ...(options ? { options } : {}) } });
const roleOf = (w, game) => (game === ALL ? w.rows('SELECT all_role_id FROM panels WHERE guild_id = ?', G)[0].all_role_id : w.rows('SELECT role_id FROM subs WHERE guild_id = ? AND source_id = ?', G, game)[0].role_id);
const rolesOf = (w, user = PLAYER) => [...(w.discord.members[G][user] || [])];
const pickRow = (w, user = PLAYER) => w.rows('SELECT * FROM panel_picks WHERE guild_id = ? AND user_id = ?', G, user)[0];

// a new CS2 update (n = 1, 2, ...): the cron posts it to everyone following CS2
let news = null;
async function cs2Update(w, n, opts) {
  if (!news) news = structuredClone(FIX.steam['730_all']);
  const fresh = structuredClone(news);
  for (let k = 1; k <= n; k++) fresh.appnews.newsitems.unshift({ gid: String(1859999999999990 + k), title: `Counter-Strike 2 Update ${k}`, url: `https://store.steampowered.com/news/app/730/view/${k}`, date: Math.floor((T0 + k * STEP) / 1000), tags: ['patchnotes'], feedname: 'steam_community_announcements' });
  w.net.steam['730_all'] = fresh;
  return w.cron(T0 + n * STEP, opts);
}
// the owner's server with the game picker posted; PLAYER picked CS2 and turned "DM me" on
async function pickerWithDmMe(w) {
  await ownerServer(w);
  w.discord.members[G][PLAYER] = [];
  await w.cmd('panel', []);
  await press(w, 'm:pick', { values: ['cs2'] });
  await press(w, 'm:dm');
  await w.cron(T0); // the first read only saves
}

describe('server switch: DMs from this server', () => {
  test('off: the picker\'s DM games stop, a member\'s own DM game keeps coming, the channel still gets it; on again: back, nothing was deleted', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    assert.equal(w.rows('SELECT via_server FROM dm_subs WHERE user_id = ? AND source_id = ?', PLAYER, 'cs2')[0].via_server, G, 'the picker added it: from this server');
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: FRIEND }); // FRIEND's own DM game
    await cs2Update(w, 1);
    const before = dmsTo(w, PLAYER).length;
    assert.ok(before >= 2, 'the hello DM and the update');

    const r = await w.cmd('server', [opt('dms', 'off')]);
    assert.match(content(w, r), /Saved\. \*\*DMs from this server:\*\* 🔕 off · \*\*Pings in this server:\*\* 🔔 on/);
    assert.match(content(w, r), /Games members turned on in their own DM games still come/);
    const friendBefore = dmsTo(w, FRIEND).length, chBefore = posts(w).length;
    await cs2Update(w, 2);
    assert.equal(dmsTo(w, PLAYER).length, before, 'no DM from this server');
    assert.equal(dmsTo(w, FRIEND).length, friendBefore + 1, "a member's own DM game is theirs: it still comes");
    assert.equal(posts(w).length, chBefore + 1, 'the channel still gets the update');
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE user_id = ?', PLAYER)[0].n, 1, 'kept for when DMs are on again');

    await w.cmd('server', [opt('dms', 'on')]);
    await cs2Update(w, 3);
    assert.equal(dmsTo(w, PLAYER).length, before + 1, 'back on: the picker\'s DM games come again');
  });

  test('off hides "DM me" on the picker and in /mysettings; pressing it anyway sends nothing; /updates test where:dm here sends nothing', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    await w.cmd('server', [opt('dms', 'off')]);
    const cfg = await panelConfig(w.env, G);
    assert.equal(cfg.dm, false, 'the picker hides DM me');
    assert.equal(cfg.dmSetting, true, 'the picker setting is kept');
    const picker = w.discord.messages.find((m) => m.embeds?.[0]?.title === '🎮 Pick your games');
    assert.doesNotMatch(picker.embeds[0].description, /DM me too/, 'the posted picker was updated');
    const m = await command(w, 'mysettings');
    assert.ok(!ids(m.json.data.components ? m.json.data : {}).includes('m:dm'));
    assert.match(m.json.data.content, /DMs from this server:\*\* off \(the staff's choice\)/);
    const n = dmsTo(w, PLAYER).length;
    await press(w, 'm:dm'); // turning it off still works (it was on)
    await press(w, 'm:dm'); // on again: refused, no hello DM
    assert.match(w.lastEdit().content, /DMs from this server are off/);
    assert.equal(dmsTo(w, PLAYER).length, n, 'no hello DM');
    const t = await w.cmd('test', [opt('where', 'dm')]);
    assert.match(content(w, t), /DMs from this server are off/);
    assert.equal(dmsTo(w, OWNER).length, 0);
    // the same staff member's test DM in their DMs with PatchPing (not from this server) still works
    const d = await w.cmd('test', [opt('where', 'dm')], { guild: null });
    assert.match(content(w, d), /Test DM sent/);
  });

  test('queued DMs from this server are dropped when it goes off, and one switched off during a run is caught before sending', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    await cs2Update(w, 1, { budget: 0 }); // found and queued, nothing sent yet
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM deliveries WHERE kind = 'dm' AND status = 'queued'")[0].n, 1);
    await w.cmd('server', [opt('dms', 'off')]);
    assert.deepEqual(w.rows("SELECT status, error FROM deliveries WHERE kind = 'dm'"), [{ status: 'dropped', error: 'DMs from that server are off' }]);
    // on again, queued again; then switched off behind the cron's back (no drop): the outbox read sees it
    await w.cmd('server', [opt('dms', 'on')]);
    await cs2Update(w, 2, { budget: 0 });
    w.db.db.prepare('UPDATE guilds SET dms_off = 1 WHERE id = ?').run(G);
    const n = dmsTo(w, PLAYER).length;
    await w.cron(T0 + 2 * STEP + 5 * MIN);
    assert.equal(dmsTo(w, PLAYER).length, n, 'not sent');
    assert.equal(w.rows("SELECT status FROM deliveries WHERE kind = 'dm' AND status = 'queued'").length, 0);
  });

  test('a DM game from an off server shows off in My DM games; picking it there makes it the member\'s own (it comes again)', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    await w.cmd('server', [opt('dms', 'off')]);
    const v = await press(w, 'm:mydm');
    const menu = v.json.data.components[0].components[0];
    assert.equal(menu.options.find((o) => o.value === 'cs2').default, false, 'it does not come, so it shows off');
    await press(w, 'd:cat:0', { values: ['cs2'] });
    assert.equal(w.rows('SELECT via_server FROM dm_subs WHERE user_id = ? AND source_id = ?', PLAYER, 'cs2')[0].via_server, null, 'theirs now');
    await cs2Update(w, 1);
    assert.equal(dmsTo(w, PLAYER).filter((m) => m.embeds?.length && !m.content).length, 1, 'their own DM game comes');
  });
});

describe('the switches together (each order)', () => {
  test('server DMs off/on × the member\'s Stop these DMs × Mute: any "off" wins, and each comes back only by its own switch', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    const got = () => dmsTo(w, PLAYER).filter((m) => m.embeds?.length && !m.content).length;
    let n = 0;
    const expect = async (k, sent, why) => { await cs2Update(w, k); n += sent ? 1 : 0; assert.equal(got(), n, why); };
    await expect(1, true, 'all on');
    await w.cmd('server', [opt('dms', 'off')]);
    await press(w, 'dm:stop', { guild: null });
    await expect(2, false, 'both off');
    await w.cmd('server', [opt('dms', 'on')]);
    await expect(3, false, 'the member\'s Stop still holds');
    await press(w, 'dm:on', { guild: null });
    await expect(4, true, 'both on again');
    await press(w, 'dm:mute:cs2', { guild: null });
    await w.cmd('server', [opt('dms', 'off')]);
    await w.cmd('server', [opt('dms', 'on')]);
    await expect(5, false, 'a mute is not lifted by the server switch');
  });
  test('server pings off × member Ping me here off × lock: posts ping nobody; turning the server back on pings only members whose own switch is on', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', [opt('lock', 'on')]);
    await press(w, 'm:pick', { values: ['cs2'] });
    await w.cron(T0);
    await w.cmd('server', [opt('pings', 'off')]);
    await press(w, 'm:ping', { roles: rolesOf(w) });
    await cs2Update(w, 1);
    assert.deepEqual(posts(w).at(-1).allowed_mentions, { parse: [] });
    await w.cmd('server', [opt('pings', 'on')]);
    await cs2Update(w, 2);
    assert.deepEqual(posts(w).at(-1).allowed_mentions.roles.sort(), [roleOf(w, 'cs2'), roleOf(w, ALL)].sort(), 'the post pings the roles again');
    assert.deepEqual(rolesOf(w), [], '...but this member holds none of them, so they are not pinged');
  });
});

describe('server switch: pings in this server', () => {
  async function pinged(w) {
    await ownerServer(w);
    await w.cmd('ping', [opt('game', 'cs2'), opt('role', ROLE, 8)], { resolved: { roles: { [ROLE]: { id: ROLE, name: 'Fortnite fans', mentionable: true } } } });
    await w.cron(T0);
  }
  test('off: update posts still go out but mention nobody (allowed_mentions empty); on: the role again', async () => {
    const w = await world();
    await pinged(w);
    await cs2Update(w, 1);
    assert.deepEqual(posts(w).at(-1).allowed_mentions, { roles: [ROLE] });
    assert.equal(posts(w).at(-1).content, `<@&${ROLE}>`);
    await w.cmd('server', [opt('pings', 'off')]);
    await cs2Update(w, 2);
    const p = posts(w).at(-1);
    assert.equal(p.embeds[0].title.includes('CS2') || !!p.embeds.length, true);
    assert.equal(p.content, undefined, 'no mention text');
    assert.deepEqual(p.allowed_mentions, { parse: [] }, 'and Discord is told to ping nobody');
    await w.cmd('server', [opt('pings', 'on')]);
    await cs2Update(w, 3);
    assert.deepEqual(posts(w).at(-1).allowed_mentions, { roles: [ROLE] });
  });
  test('off: the test ping and /updates latest ping:True mention nobody and say why; the website switch does the same', async () => {
    const w = await world();
    await pinged(w);
    await cs2Update(w, 1);
    await w.cmd('server', [opt('pings', 'off')]);
    const t = await w.cmd('test', [opt('game', 'cs2'), opt('ping', true, 5)]);
    assert.match(content(w, t), /Pings in this server are off\*\*, so nobody was mentioned/);
    assert.deepEqual(posts(w).at(-1).allowed_mentions, { parse: [] });
    const l = await w.cmd('latest', [opt('game', 'cs2'), opt('ping', true, 5)]);
    assert.match(content(w, l), /Nobody was pinged: \*\*pings in this server are off\*\*/);
    assert.deepEqual(posts(w).at(-1).allowed_mentions, { parse: [] });
    // the dashboard: GET shows the switches, POST changes them
    const tok = await w.link('g', G);
    assert.deepEqual((await w.api('/api/manage', { token: tok })).json.server, { dms: true, pings: false });
    const r = await w.api('/api/manage/server', { token: tok, method: 'POST', body: { pings: true } });
    assert.deepEqual(r.json, { ok: true, server: { dms: true, pings: true } });
    assert.equal((await w.api('/api/manage/server', { token: tok, method: 'POST', body: { pings: 'no' } })).status, 400);
    assert.equal((await w.api('/api/manage/server', { token: tok, method: 'POST', body: {} })).status, 400);
    await cs2Update(w, 2);
    assert.deepEqual(posts(w).at(-1).allowed_mentions, { roles: [ROLE] });
  });
  test('members can\'t touch the server switches; /updates server with nothing shows them; /updates list shows them', async () => {
    const w = await world();
    await ownerServer(w);
    const m = await w.cmd('server', [opt('pings', 'off')], { user: MEMBER, perms: NOTHING });
    assert.match(content(w, m), /managed by this server's admins/);
    assert.equal(w.rows('SELECT pings_off FROM guilds WHERE id = ?', G)[0].pings_off, 0);
    assert.match(content(w, await w.cmd('server', [])), /^\*\*DMs from this server:\*\* 🔔 on · \*\*Pings in this server:\*\* 🔔 on/);
    assert.match(content(w, await w.cmd('list', [])), /DMs from this server:\*\* 🔔 on/);
  });
});

describe('a member\'s own "Ping me here"', () => {
  async function picked(w, games = ['cs2', 'valorant']) {
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', []);
    await press(w, 'm:pick', { values: games });
    return games.map((g) => roleOf(w, g));
  }
  test('off: their game roles go in ONE call, picks kept; on: the same roles back in ONE call', async () => {
    const w = await world();
    const roles = await picked(w);
    assert.deepEqual(rolesOf(w).sort(), [...roles].sort());
    let from = w.discord.roleWrites.length;
    const r = await press(w, 'm:ping', { roles: rolesOf(w) });
    assert.equal(r.json.type, 6);
    assert.match(w.lastEdit().content, /Ping me here: off\.\*\* This server's game roles were taken away/);
    assert.deepEqual(rolesOf(w), []);
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH'], 'one call');
    assert.deepEqual(JSON.parse(pickRow(w).picks).sort(), ['cs2', 'valorant'], 'picks kept');
    assert.equal(pickRow(w).pings_off, 1);
    assert.match(w.lastEdit().components.flatMap((x) => x.components).find((c) => c.custom_id === 'm:ping').label, /Ping me here: off/);
    from = w.discord.roleWrites.length;
    await press(w, 'm:ping', { roles: [] });
    assert.deepEqual(rolesOf(w).sort(), [...roles].sort());
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH'], 'one call');
    assert.equal(pickRow(w).pings_off, 0);
  });
  test('while off, a new pick (menu or reaction) is saved without a role; staff changing their picks keep them quiet too', async () => {
    const w = await world();
    await picked(w, ['cs2']);
    await press(w, 'm:ping', { roles: rolesOf(w) });
    await press(w, 'm:pick', { values: ['cs2', 'deadlock'] });
    assert.deepEqual(JSON.parse(pickRow(w).picks).sort(), ['cs2', 'deadlock']);
    assert.deepEqual(rolesOf(w), [], 'still no roles');
    await w.select(`p:${PLAYER}`, ['fortnite']); // staff, /updates picks
    assert.deepEqual(rolesOf(w), []);
    await press(w, 'm:ping', { roles: [] });
    assert.deepEqual(rolesOf(w), [roleOf(w, 'fortnite')]);
  });
  test('the lock: picks are final, but Ping me here still works (it is their own notifications)', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', [opt('lock', 'on')]);
    await press(w, 'm:pick', { values: ['cs2'] });
    w.db.db.prepare('UPDATE panel_picks SET first_at = ? WHERE guild_id = ? AND user_id = ?').run(Date.now() - 3600000, G, PLAYER);
    const locked = await press(w, 'm:pick', { values: ['valorant'] });
    assert.match(locked.json.data.content, /locked by the server's staff/);
    await press(w, 'm:ping', { roles: rolesOf(w) });
    assert.deepEqual(rolesOf(w), []);
    assert.deepEqual(JSON.parse(pickRow(w).picks), ['cs2']);
    await press(w, 'm:ping', { roles: [] });
    assert.deepEqual(rolesOf(w), [roleOf(w, 'cs2')]);
  });
  test('roles given by hand (no saved picks) come back too: their picks are read from the roles first', async () => {
    const w = await world();
    await picked(w, []);
    const handGiven = [roleOf(w, 'cs2'), roleOf(w, 'deadlock')];
    w.discord.members[G][FRIEND] = [...handGiven, '600000000000000005'];
    await press(w, 'm:ping', { user: FRIEND, roles: rolesOf(w, FRIEND) });
    assert.deepEqual(rolesOf(w, FRIEND), ['600000000000000005'], 'only the picker roles went; the Mods role stays');
    await press(w, 'm:ping', { user: FRIEND, roles: rolesOf(w, FRIEND) });
    assert.deepEqual(rolesOf(w, FRIEND).sort(), [...handGiven, '600000000000000005'].sort());
  });
  test('/mysettings pings:off does the same; in DMs it says it is about one server', async () => {
    const w = await world();
    await picked(w, ['cs2']);
    w.db.db.exec("DELETE FROM cooldowns WHERE k LIKE 'pingme:%'");
    const r = await command(w, 'mysettings', { options: [opt('pings', 'off')], roles: rolesOf(w) });
    assert.equal(r.json.type, 5);
    assert.match(w.lastEdit().content, /Ping me here: off/);
    assert.deepEqual(rolesOf(w), []);
    const d = await command(w, 'mysettings', { guild: null, options: [opt('pings', 'off')] });
    assert.match(d.json.data.content, /\*\*Ping me here\*\* is about one server/);
  });
  test('Discord says slow down for too long: saved, marked "to fix", and the heal pass finishes it (still quiet)', async () => {
    const w = await world();
    await picked(w, ['cs2']);
    w.discord.limits.push({ kind: 'member', retry_after: 40 });
    await press(w, 'm:ping', { roles: rolesOf(w) });
    assert.match(w.lastEdit().content, /Discord asked PatchPing to slow down/);
    assert.equal(pickRow(w).pings_off, 1, 'saved');
    assert.deepEqual(rolesOf(w), [roleOf(w, 'cs2')], 'not yet');
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM panel_heal')[0].n, 1, 'marked "to fix"');
    const t = Date.now() + 5 * MIN; w.gateway.now = () => t;
    await w.gateway.heal(); await w.gateway.idle();
    assert.deepEqual(rolesOf(w), [], 'healed: their roles are gone');
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM panel_heal')[0].n, 0);
  });
});

describe('leaving a server', () => {
  test('/updates leave asks first; Cancel changes nothing; members can\'t; Confirm leaves, keeps the settings 30 days', async () => {
    const w = await world();
    await ownerServer(w);
    assert.match(content(w, await w.cmd('leave', [], { user: MEMBER, perms: NOTHING })), /managed by this server's admins/);
    const r = await w.cmd('leave', []);
    assert.match(r.json.data.content, /Make PatchPing leave this server\?\*\*/);
    assert.match(r.json.data.content, /kept 30 days/);
    assert.deepEqual(ids(r.json.data), [`lv:yes:${G}`, 'lv:no']);
    assert.deepEqual(w.discord.left, [], 'nothing until confirmed');
    const c = await press(w, 'lv:no', { user: OWNER, perms: MANAGE });
    assert.match(c.json.data.content, /Cancelled/);
    const m = await press(w, `lv:yes:${G}`, { user: MEMBER, perms: NOTHING });
    assert.match(m.json.data.content, /managed by this server's admins/);
    const other = await press(w, `lv:yes:${G2}`, { user: OWNER, perms: MANAGE });
    assert.match(other.json.data.content, /out of date/, 'a button only works in its own server');
    assert.deepEqual(w.discord.left, []);
    const y = await press(w, `lv:yes:${G}`, { user: OWNER, perms: MANAGE });
    assert.equal(y.json.type, 6);
    assert.deepEqual(w.discord.left, [G]);
    assert.match(w.lastEdit().content, /PatchPing left this server\.\*\* Its settings are kept 30 days/);
    const g = w.rows('SELECT removed_at, left_by FROM guilds WHERE id = ?', G)[0];
    assert.ok(g.removed_at > 0);
    assert.equal(g.left_by, OWNER);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM subs WHERE guild_id = ? AND enabled = 1', G)[0].n, 4, 'settings kept');
  });
  test('after leaving nothing is sent there; added back (a command, or the listener sees the server) = settings restored', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cron(T0);
    await press(w, `lv:yes:${G}`, { user: OWNER, perms: MANAGE });
    const n = posts(w).length;
    await cs2Update(w, 1);
    assert.equal(posts(w).length, n, 'nothing posted in a server it left');
    // added back: the listener's GUILD_CREATE restores it
    w.discord.kicked.delete(G);
    await w.gateway.dispatch('GUILD_CREATE', { id: G, owner_id: OWNER, roles: [] });
    assert.equal(w.rows('SELECT removed_at FROM guilds WHERE id = ?', G)[0].removed_at, null);
    await cs2Update(w, 2);
    assert.equal(posts(w).length, n + 1, 'posting again, with the kept settings');
  });
  test('the tidy-up deletes a left server\'s rows after 30 days (its picker DM games too), not before', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    await press(w, `lv:yes:${G}`, { user: OWNER, perms: MANAGE });
    const at = w.rows('SELECT removed_at FROM guilds WHERE id = ?', G)[0].removed_at;
    await purge(w.env, at + (KEEP_DAYS - 1) * DAY);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM subs WHERE guild_id = ? AND enabled = 1', G)[0].n, 4);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE via_server = ?', G)[0].n, 1);
    await purge(w.env, at + (KEEP_DAYS + 1) * DAY);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM guilds WHERE id = ?', G)[0].n, 0);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM subs WHERE guild_id = ?', G)[0].n, 0);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE via_server = ?', G)[0].n, 0);
  });
  test('Discord refuses the leave: nothing changes and staff are told; the bot\'s owner (OWNER_ID) may make it leave', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.refuseLeave = true;
    await press(w, `lv:yes:${G}`, { user: OWNER, perms: MANAGE });
    assert.match(w.lastEdit().content, /couldn't leave this server/);
    assert.equal(w.rows('SELECT removed_at FROM guilds WHERE id = ?', G)[0].removed_at, null);
    w.discord.refuseLeave = false;
    w.env.OWNER_ID = FRIEND;
    const r = await w.cmd('leave', [], { user: FRIEND, perms: NOTHING });
    assert.match(r.json.data.content, /Make PatchPing leave this server\?/);
    await press(w, `lv:yes:${G}`, { user: FRIEND, perms: NOTHING });
    assert.deepEqual(w.discord.left.at(-1), G);
  });
  test('the website: Your servers → Leave server needs confirm:true, a server you manage now, and leaves', async () => {
    const w = await world({ signIn: true });
    await ownerServer(w);
    const login = await w.api('/auth/login');
    const state = new URL(login.headers.get('location')).searchParams.get('state');
    const sc = (login.headers.getSetCookie?.() || []).find((c) => c.startsWith('pp_oauth=')).split(';')[0];
    w.discord.oauthCodes.c1 = OWNER;
    const back = await w.api(`/auth/callback?code=c1&state=${state}`, { headers: { cookie: sc } });
    const cookie = (back.headers.getSetCookie?.() || []).find((c) => c.startsWith('pp_session=')).split(';')[0];
    const leave = (body) => w.api('/api/session/leave', { method: 'POST', body, headers: { cookie } });
    assert.equal((await leave({ guild: G })).status, 400, 'no confirm: nothing happens');
    assert.equal((await leave({ guild: G2, confirm: true })).status, 403, 'not a server they manage');
    assert.equal((await w.api('/api/session/leave', { method: 'POST', body: { guild: G, confirm: true } })).status, 401, 'signed in only');
    assert.deepEqual(w.discord.left, []);
    const r = await leave({ guild: G, confirm: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.days, 30);
    assert.deepEqual(w.discord.left, [G]);
    assert.equal((await w.api('/api/session', { headers: { cookie } })).json.servers.find((s) => s.id === G).bot, false);
  });
});

describe('help: one source of truth', () => {
  test('every command, subcommand and option has its help, and nothing extra; Discord\'s limits hold', () => {
    const registered = [];
    for (const c of COMMANDS) {
      const subs = (c.options || []).filter((o) => o.type === 1);
      assert.ok((c.options || []).length <= 25, `/${c.name}: at most 25 options`);
      assert.ok(c.description.length <= 100 && c.description.length > 0);
      if (subs.length) for (const s of subs) registered.push({ cmd: `${c.name} ${s.name}`, desc: s.description, options: s.options || [] });
      else registered.push({ cmd: c.name, desc: c.description, options: c.options || [] });
    }
    assert.deepEqual(registered.map((x) => x.cmd).sort(), COMMAND_HELP.map((h) => h.cmd).sort(), 'help.js lists exactly the registered commands');
    for (const r of registered) {
      const h = COMMAND_HELP.find((x) => x.cmd === r.cmd);
      assert.equal(r.desc, h.short, `/${r.cmd}: the slash description comes from help.js`);
      assert.ok(h.short.length <= 100 && h.what && h.example.startsWith('/' + r.cmd.split(' ')[0]), `/${r.cmd}: short, what, example`);
      assert.deepEqual(r.options.map((o) => o.name), Object.keys(h.options || {}), `/${r.cmd}: options`);
      assert.ok(r.options.length <= 25);
      for (const o of r.options) { assert.equal(o.description, h.options[o.name]); assert.ok(o.description.length <= 100, `${r.cmd} ${o.name}`); }
    }
    for (const s of SETTING_HELP) assert.ok(s.name && s.where && s.what && ['staff', 'members'].includes(s.who));
    // the settings a staff member can change from a command are all explained
    for (const n of ['DMs from this server', 'Pings in this server', 'Lock', 'DM me', 'Ping All', 'Staff role', 'Leave server', 'Ping me here', 'Stop these DMs']) assert.ok(SETTING_HELP.some((s) => s.name === n), n);
  });
  test('every page fits Discord: ≤ 2000 characters, one row of ≤ 5 buttons, custom_id ≤ 100, each page has its own button', () => {
    const invite = inviteUrl('3000000000000000031');
    for (const [p] of HELP_PAGES) {
      const m = helpPage(p, { invite });
      assert.ok(m.content.length <= 2000, `${p}: ${m.content.length}`);
      assert.ok(m.components.length <= 5);
      for (const row of m.components) { assert.ok(row.components.length <= 5); for (const c of row.components) assert.ok(c.custom_id.length <= 100); }
      assert.equal(m.components[0].components.find((c) => c.custom_id === `h:${p}`).disabled, true, 'the page you are on');
    }
    assert.match(helpPage('members').content, /\/mysettings/);
    assert.match(helpPage('staff').content, /\/updates leave/);
    assert.match(helpPage('settings').content, /DMs from this server/);
  });
  test('/help for everyone (members: For members, staff: For staff), its buttons switch sections; /updates help still works', async () => {
    const w = await world();
    await ownerServer(w);
    const m = await command(w, 'help', { user: MEMBER, perms: NOTHING });
    assert.equal(m.json.data.flags & 64, 64);
    assert.match(m.json.data.content, /PatchPing for members/);
    const s = await command(w, 'help', { user: OWNER, perms: MANAGE });
    assert.match(s.json.data.content, /PatchPing for staff/);
    const b = await press(w, 'h:staff', { user: MEMBER, perms: NOTHING });
    assert.equal(b.json.type, 7);
    assert.match(b.json.data.content, /PatchPing for staff/, 'a member may read the staff section');
    assert.match((await press(w, 'h:settings', { user: MEMBER })).json.data.content, /Staff settings/);
    assert.match((await w.cmd('help', [])).json.data.content, /PatchPing for staff/);
    assert.match((await command(w, 'help', { guild: null })).json.data.content, /PatchPing for members/);
  });
  test('the website gets the same help (/api/public) and the home page has its place', async () => {
    const w = await world();
    const p = (await w.api('/api/public')).json;
    assert.deepEqual(p.help, JSON.parse(JSON.stringify(helpData())));
    assert.ok(p.help.staff.some((c) => c.cmd === '/updates server') && p.help.members.some((c) => c.cmd === '/mysettings'));
    const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
    assert.match(html, /id="help"/);
    assert.match(readFileSync(new URL('../public/js/home.js', import.meta.url), 'utf8'), /For members.*For staff/);
  });
});

describe('every send path respects the server switches', () => {
  test('every file that mentions roles in a post also reads "Pings in this server"; every server DM passes its server', () => {
    const dir = new URL('../src/', import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
      const s = readFileSync(new URL(f, dir), 'utf8');
      if (/allowed_mentions: \{ roles/.test(s)) assert.match(s, /pings_off/, `${f} pings roles: it must check pings_off`);
    }
    // DMs that come from a server: the picker's hello (panel.js) and the test DM asked in a server (interactions.js)
    for (const f of ['panel.js', 'interactions.js']) {
      const calls = readFileSync(new URL(f, dir), 'utf8').split('\n').filter((l) => /await sendDm\(/.test(l));
      assert.ok(calls.length >= 1);
      for (const l of calls) assert.match(l, /server/, `${f}: ${l.trim()}`);
    }
    // the cron: its queueing, outbox read and gate all use the same rule
    const c = readFileSync(new URL('checker.js', dir), 'utf8');
    assert.equal((c.match(/viaServerOff\(/g) || []).length, 2, 'FAN_DMS and the outbox read');
    assert.match(readFileSync(new URL('dm.js', dir), 'utf8'), /srv_off/);
  });
});

describe('migration 0008 is additive', () => {
  test('applied on top of 0001-0007 with data: existing rows unchanged, new columns default on; the picker\'s DM games learn their server', () => {
    const dir = new URL('../migrations/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const at = files.indexOf('0008_server_switches.sql');
    assert.ok(at > 0, '0008 is there (later migrations may follow)');
    const sql = readFileSync(new URL('0008_server_switches.sql', dir), 'utf8').replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, /\b(DROP|DELETE|RENAME)\b/i);
    assert.deepEqual([...sql.matchAll(/\bUPDATE\s+(\w+)\s+SET\s+(\w+)/gi)].map((m) => [m[1], m[2]]), [['dm_subs', 'via_server']], 'the one UPDATE only fills the new column');
    const db = new FakeD1();
    for (const f of files.slice(0, at)) db.db.exec(readFileSync(new URL(f, dir), 'utf8'));
    db.db.exec(`INSERT INTO guilds (id, channel_id, created_at, updated_at) VALUES ('${G}', '${CH1}', 1, 1);
      INSERT INTO dm_subs (user_id, source_id, created_at) VALUES ('${PLAYER}', 'cs2', 1), ('${PLAYER}', 'fortnite', 1), ('${FRIEND}', 'cs2', 1);
      INSERT INTO panel_picks (guild_id, user_id, picks, dm, dm_games, updated_at) VALUES ('${G}', '${PLAYER}', '["cs2"]', 1, '["cs2"]', 1)`);
    const before = JSON.stringify([db.rows('SELECT * FROM guilds'), db.rows('SELECT user_id, source_id, created_at FROM dm_subs'), db.rows('SELECT * FROM panel_picks')]);
    db.db.exec(readFileSync(new URL('0008_server_switches.sql', dir), 'utf8'));
    const g = db.rows('SELECT * FROM guilds')[0];
    assert.deepEqual([g.dms_off, g.pings_off, g.left_by], [0, 0, null], 'on by default');
    assert.equal(db.rows('SELECT pings_off FROM panel_picks')[0].pings_off, 0);
    assert.deepEqual(db.rows('SELECT user_id, source_id, via_server FROM dm_subs ORDER BY user_id, source_id'), [
      { user_id: PLAYER, source_id: 'cs2', via_server: G }, { user_id: PLAYER, source_id: 'fortnite', via_server: null }, { user_id: FRIEND, source_id: 'cs2', via_server: null },
    ].sort((a, b) => (a.user_id + a.source_id).localeCompare(b.user_id + b.source_id)));
    const strip = (rows, cols) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !cols.includes(k))));
    assert.equal(JSON.stringify([strip(db.rows('SELECT * FROM guilds'), ['dms_off', 'pings_off', 'left_by']), db.rows('SELECT user_id, source_id, created_at FROM dm_subs'), strip(db.rows('SELECT * FROM panel_picks'), ['pings_off'])]), before);
  });
});

describe('review fixes (M1, M2, L3)', () => {
  test('M1: a picker DM game the member took over by hand stays when they un-pick or turn DM me off; one they did not take over still goes', async () => {
    const w = await world();
    await pickerWithDmMe(w);
    await press(w, 'm:pick', { values: ['cs2', 'valorant'] });
    const sub = (g) => w.rows('SELECT via_server FROM dm_subs WHERE user_id = ? AND source_id = ?', PLAYER, g)[0];
    assert.equal(sub('valorant')?.via_server, G);
    const tok = await w.link('u', PLAYER);
    const r = await w.api('/api/me/game', { token: tok, method: 'POST', body: { id: 'cs2', enabled: true } }); // on by hand (their page)
    assert.equal(r.status, 200);
    assert.equal(sub('cs2').via_server, null, 'theirs now');
    assert.deepEqual(JSON.parse(pickRow(w).dm_games), ['valorant'], 'the picker no longer counts it as its own');
    await press(w, 'm:pick', { values: [] }); // un-picks everything
    assert.ok(sub('cs2'), 'their own game stays');
    assert.equal(sub('valorant'), undefined, "the picker's own game goes");
    await press(w, 'm:pick', { values: ['cs2'] });
    await press(w, 'm:dm'); // DM me off
    assert.ok(sub('cs2'), 'still theirs after DM me off');
  });
  test('M2: a stale roles copy in the press never leaves the roles wrong (Discord is read); a quick second press waits, nothing changes', async () => {
    const w = await world();
    await ownerServer(w);
    w.discord.members[G][PLAYER] = [];
    await w.cmd('panel', []);
    await press(w, 'm:pick', { values: ['cs2'] });
    const role = roleOf(w, 'cs2');
    let from = w.discord.roleWrites.length;
    await press(w, 'm:ping', { roles: [] }); // the press says "no roles", Discord says cs2's role: off must still take it
    assert.deepEqual(rolesOf(w), []);
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH'], 'one call');
    from = w.discord.roleWrites.length;
    await press(w, 'm:ping', { roles: [role] }); // the press says "has it", Discord says none: on must still give it
    assert.deepEqual(rolesOf(w), [role]);
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH']);
    // a double press: the second one waits
    from = w.discord.roleWrites.length;
    await press(w, 'm:ping', { roles: [role] });
    const second = await press(w, 'm:ping', { roles: [], wait: true });
    assert.equal(second.json.type, 4);
    assert.match(second.json.data.content, /One moment/);
    assert.equal(pickRow(w).pings_off, 1, 'the first change stands');
    assert.deepEqual(rolesOf(w), []);
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH'], 'one call for the two presses');
    const cmd = await command(w, 'mysettings', { options: [opt('pings', 'on')] });
    assert.match(cmd.json.data.content, /One moment/, '/mysettings pings waits too');
  });
  test('L3: the staff page with a real-length invite link keeps room under 2000 characters', () => {
    const m = helpPage('staff', { invite: inviteUrl('1234567890123456789') });
    assert.ok(m.content.length <= 1950, `staff page: ${m.content.length} characters (keep at least 50 spare)`);
  });
});
