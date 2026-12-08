// Web round 3 (08/12, the owner: "add the controls to the website"): the APIs the website's new controls use.
// Staff (a server link) vs a member (a personal link) vs another server; validation; the waits. Pretend Discord only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, G2, OWNER, MEMBER, FRIEND, CH1, CH2, ROLE, SITE } from './kit/world.js';
import { makeLink } from '../src/links.js';
import { LOCK_GRACE, ALL } from '../src/panel.js';

const PLAYER = '200000000000000011';
const post = (w, t, path, body, headers = {}) => w.api(path, { token: t, method: 'POST', body, headers });
const cookieOf = (r, name) => (r.headers.getSetCookie?.() || [r.headers.get('set-cookie')]).map(String).find((c) => c.startsWith(name + '='));
const noWait = (w, k) => w.db.db.exec(`DELETE FROM cooldowns WHERE k LIKE '${k}%'`);
const roleOf = (w, game) => (game === ALL ? w.rows('SELECT all_role_id FROM panels WHERE guild_id = ?', G)[0].all_role_id : w.rows('SELECT role_id FROM subs WHERE guild_id = ? AND source_id = ?', G, game)[0].role_id);

async function signIn(w, uid) {
  w.env.DISCORD_CLIENT_SECRET = 'pretend-client-secret';
  const login = await w.api('/auth/login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const code = 'code-' + Math.random().toString(36).slice(2);
  w.discord.oauthCodes[code] = uid;
  const back = await w.api(`/auth/callback?code=${code}&state=${state}`, { headers: { cookie: cookieOf(login, 'pp_oauth').split(';')[0] } });
  return cookieOf(back, 'pp_session').split(';')[0];
}
// the owner's server with the game picker posted (it made the roles); PLAYER is a member
async function pickerServer() {
  const w = await world();
  await ownerServer(w);
  w.discord.members[G][PLAYER] = [];
  await w.cmd('panel', []);
  return { w, staff: await w.link('g', G), me: await w.link('u', PLAYER) };
}

describe('the dashboard: what the bot may do, and the numbers', () => {
  test('GET /api/manage: the bot (name, every permission it has or lacks, a re-invite link) and counts only (never who)', async () => {
    const { w, staff, me } = await pickerServer();
    await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2', 'fortnite'] });
    const r = await w.api('/api/manage', { token: staff });
    assert.equal(r.status, 200);
    assert.equal(r.json.bot.name, 'PatchPing');
    for (const k of ['VIEW_CHANNEL', 'SEND_MESSAGES', 'EMBED_LINKS', 'MANAGE_ROLES', 'MANAGE_CHANNELS']) assert.equal(r.json.bot.perms[k], true, k);
    assert.equal(r.json.bot.perms.MENTION_EVERYONE, false, 'the first invite has no Mention All Roles');
    assert.ok(!r.json.bot.missing.some((x) => /Mention/.test(x)), '"Mention All Roles" is optional: not listed as missing');
    assert.match(r.json.bot.reinvite, new RegExp(`guild_id=${G}`));
    assert.equal(r.json.stats.members, 1);
    assert.deepEqual(r.json.stats.followers, { cs2: 1, fortnite: 1 });
    assert.equal(r.json.me, OWNER, 'the person the link was made for');
    assert.ok(!JSON.stringify(r.json.stats).includes(PLAYER), 'counts only: no member ids in the numbers');
  });
  test('a missing permission is named (Manage Roles taken away from PatchPing\'s role)', async () => {
    const { w, staff } = await pickerServer();
    const bot = w.discord.guilds[G].roles.find((x) => x.name === 'PatchPing');
    bot.permissions = String(BigInt(bot.permissions) & ~268435456n);
    const r = await w.api('/api/manage', { token: staff });
    assert.equal(r.json.bot.perms.MANAGE_ROLES, false);
    assert.ok(r.json.bot.missing.includes('Manage Roles'));
  });
});

describe('staff: test DM, re-send in one channel, leave, reset', () => {
  test('test DM: to the person the link was made for; once every 30 s; DMs off and the server\'s DMs off say so', async () => {
    const { w, staff } = await pickerServer();
    let r = await post(w, staff, '/api/manage/test-dm', { id: 'cs2' });
    assert.equal(r.status, 200, r.text);
    assert.equal(w.discord.messages.filter((m) => m.dmUser === OWNER).length, 1);
    r = await post(w, staff, '/api/manage/test-dm', {});
    assert.equal(r.status, 429);
    noWait(w, 'dmtest:');
    await post(w, staff, '/api/manage/server', { dms: false });
    r = await post(w, staff, '/api/manage/test-dm', {});
    assert.equal(r.status, 409); assert.equal(r.json.serverOff, true);
    await post(w, staff, '/api/manage/server', { dms: true });
    assert.equal((await post(w, staff, '/api/manage/test-dm', { id: 'nope' })).status, 404);
    const nobody = await makeLink(w.env.LINK_SECRET, { kind: 'g', id: G, by: null });
    assert.equal((await post(w, nobody, '/api/manage/test-dm', {})).status, 400, 'a link without a person: nobody to DM');
  });
  test('re-send latest in one channel (= where:here): a text channel of this server only; once a minute', async () => {
    const { w, staff } = await pickerServer();
    assert.equal((await post(w, staff, '/api/manage/latest', { channel: '799999999999999999' })).status, 400);
    const r = await post(w, staff, '/api/manage/latest', { channel: CH2 });
    assert.equal(r.status, 200, r.text);
    assert.equal((await post(w, staff, '/api/manage/latest', { channel: CH2 })).status, 429);
  });
  test('leave: needs confirm; asks Discord again whether the link\'s person still manages the server; then leaves (kept 30 days)', async () => {
    const { w } = await pickerServer();
    const memberLink = await makeLink(w.env.LINK_SECRET, { kind: 'g', id: G, by: MEMBER }); // e.g. lost Manage Server since
    const staff = await w.link('g', G);
    assert.equal((await post(w, staff, '/api/manage/leave', {})).status, 400);
    let r = await post(w, memberLink, '/api/manage/leave', { confirm: true });
    assert.equal(r.status, 403); assert.match(r.json.error, /can't manage/);
    assert.deepEqual(w.discord.left, []);
    r = await post(w, staff, '/api/manage/leave', { confirm: true });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.days, 30);
    assert.deepEqual(w.discord.left, [G]);
    assert.ok(w.rows('SELECT removed_at FROM guilds WHERE id = ?', G)[0].removed_at);
    assert.equal((await w.api('/api/manage', { token: staff })).status, 410, 'the link stops working');
  });
  test('the bot\'s owner (OWNER_ID) may leave without managing the server', async () => {
    const { w } = await pickerServer();
    w.env.OWNER_ID = MEMBER;
    const r = await post(w, await makeLink(w.env.LINK_SECRET, { kind: 'g', id: G, by: MEMBER }), '/api/manage/leave', { confirm: true });
    assert.equal(r.status, 200, r.text);
  });
  test('reset switches: server switches and picker switches back to default, games and roles kept; everything: games off too', async () => {
    const { w, staff } = await pickerServer();
    await post(w, staff, '/api/manage/server', { dms: false, pings: false });
    await post(w, staff, '/api/manage/panel/settings', { lock: true, pingAll: false });
    await post(w, staff, '/api/manage/game', { id: 'cs2', channel: CH2 });
    assert.equal((await post(w, staff, '/api/manage/reset', { scope: 'switches' })).status, 400, 'confirm first');
    assert.equal((await post(w, staff, '/api/manage/reset', { confirm: true, scope: 'all of it' })).status, 400);
    let r = await post(w, staff, '/api/manage/reset', { confirm: true, scope: 'switches' });
    assert.equal(r.status, 200, r.text);
    let d = (await w.api('/api/manage', { token: staff })).json;
    assert.deepEqual(d.server, { dms: true, pings: true });
    assert.equal(d.picker.lock, false); assert.equal(d.picker.pingAll, true);
    const cs2 = d.games.find((g) => g.id === 'cs2');
    assert.equal(cs2.channel, CH2, 'only the switches: a game\'s own channel stays'); assert.equal(cs2.enabled, true); assert.ok(cs2.role, 'ping roles kept');
    assert.equal(d.channel, CH1);
    assert.ok(d.picker.allRole, 'the All games role stays');
    assert.equal((await post(w, staff, '/api/manage/reset', { confirm: true, scope: 'everything' })).status, 429, 'one every 10 s');
    noWait(w, 'danger:');
    const notStaff = await makeLink(w.env.LINK_SECRET, { kind: 'g', id: G, by: MEMBER });
    assert.equal((await post(w, notStaff, '/api/manage/reset', { confirm: true, scope: 'everything' })).status, 403);
    r = await post(w, staff, '/api/manage/reset', { confirm: true, scope: 'everything' });
    assert.equal(r.status, 200);
    d = (await w.api('/api/manage', { token: staff })).json;
    assert.equal(d.games.filter((g) => g.enabled).length, 0); assert.equal(d.channel, null);
    assert.equal(d.games.find((g) => g.id === 'cs2').channel, null); assert.equal(d.games.find((g) => g.id === 'cs2').role, null);
    assert.equal(d.picker.allRole, null, 'everything: the All games role is cleared too (the role itself stays in Discord)');
  });
  test('another site\'s Origin is refused on every POST; this site\'s is fine', async () => {
    const { w, staff, me } = await pickerServer();
    assert.equal((await post(w, staff, '/api/manage/server', { pings: false }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post(w, me, '/api/me/dms', { on: false }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post(w, staff, '/api/manage/server', { pings: false }, { origin: SITE })).status, 200);
    assert.equal((await w.api('/api/manage/server', { token: staff, method: 'POST', body: 'pings=false', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415, 'JSON only');
  });
});

describe('members: their own picks, Ping me here, DM me, unmute', () => {
  test('a personal link can\'t open a server\'s dashboard, and a server link can\'t open a person\'s page', async () => {
    const { w, staff, me } = await pickerServer();
    assert.equal((await w.api('/api/manage', { token: me })).status, 403);
    assert.equal((await w.api('/api/me', { token: staff })).status, 403);
    assert.equal((await post(w, me, '/api/manage/leave', { confirm: true })).status, 403);
  });
  test('their server: games on the picker, their picks; not a member → refused; PatchPing not there → 404', async () => {
    const { w, me } = await pickerServer();
    let r = await w.api(`/api/me/server?g=${G}`, { token: me });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.server.games.map((g) => g.id), ['fortnite', 'valorant', 'cs2', 'deadlock']);
    assert.equal(r.json.server.games[0].icon, '/icons/fortnite.png');
    assert.deepEqual(r.json.server.picks, []);
    assert.ok(r.json.server.all, 'the All games role is offered');
    w.db.db.prepare('INSERT INTO guilds (id, created_at, updated_at) VALUES (?, 1, 1)').run(G2); // PatchPing is in the second server too
    r = await w.api(`/api/me/server?g=${G2}`, { token: me });
    const nobot = await w.api('/api/me/server?g=100000000000000077', { token: me });
    assert.deepEqual([r.status, nobot.status], [404, 404], 'PLAYER is not in the second server / PatchPing is not in that one');
    assert.deepEqual(r.json, nobot.json, 'the same answer: the page can\'t tell which servers PatchPing is in');
    assert.equal((await w.api('/api/me/server?g=abc', { token: me })).status, 400);
    // asked again within 5 s: the last answer, Discord isn't asked again; another server not seen yet: "one moment"
    const calls = w.discord.calls.length;
    r = await w.api(`/api/me/server?g=${G}`, { token: me });
    assert.equal(r.status, 200); assert.equal(w.discord.calls.length, calls, 'from the last answer');
    assert.equal((await w.api(`/api/me/server?g=${G2}`, { token: me })).status, 429);
  });
  test('picks: their roles follow in ONE call; every game = All games; the lock refuses (staff are not locked); a wait between changes', async () => {
    const { w, me } = await pickerServer();
    let from = w.discord.roleWrites.length;
    let r = await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2'] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.server.picks, ['cs2']);
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH'], 'one call');
    assert.ok(w.discord.members[G][PLAYER].includes(roleOf(w, 'cs2')));
    assert.equal((await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2', 'fortnite'] })).status, 429);
    noWait(w, 'webpick:');
    r = await post(w, me, '/api/me/picks', { guild: G, picks: ['fortnite', 'valorant', 'cs2', 'deadlock'] });
    assert.deepEqual(r.json.server.picks, [ALL]); assert.equal(r.json.swapped, true);
    for (const bad of [{ guild: G }, { guild: G, picks: 'cs2' }, { guild: G, picks: [1] }, { guild: 'x', picks: [] }]) assert.equal((await post(w, me, '/api/me/picks', bad)).status, 400, JSON.stringify(bad));
    // the lock
    await post(w, await w.link('g', G), '/api/manage/panel/settings', { lock: true });
    w.db.db.prepare('UPDATE panel_picks SET first_at = ?').run(Date.now() - LOCK_GRACE - 1000);
    noWait(w, 'webpick:');
    r = await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2'] });
    assert.equal(r.status, 403); assert.equal(r.json.code, 'locked');
    // a member of the staff role isn't locked
    await post(w, await w.link('g', G), '/api/manage/panel/settings', { staffRole: ROLE });
    w.discord.members[G][PLAYER].push(ROLE);
    r = await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2'] });
    assert.equal(r.status, 200, r.text);
    // another person's server: refused before anything changes
    w.db.db.prepare('INSERT INTO guilds (id, created_at, updated_at) VALUES (?, 1, 1)').run(G2);
    const friend = await w.link('u', FRIEND);
    from = w.discord.roleWrites.length;
    assert.equal((await post(w, friend, '/api/me/picks', { guild: G2, picks: ['cs2'] })).status, 409, 'no picker there: nothing to pick');
    assert.equal(w.discord.roleWrites.length, from);
  });
  test('Ping me here: off takes the game roles (one call), picks kept; on gives them back; a 5 s wait between changes', async () => {
    const { w, me } = await pickerServer();
    await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2'] });
    let from = w.discord.roleWrites.length;
    let r = await post(w, me, '/api/me/pings', { guild: G, on: false });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.server.pingsOff, true); assert.deepEqual(r.json.server.picks, ['cs2']);
    assert.ok(!w.discord.members[G][PLAYER].includes(roleOf(w, 'cs2')));
    assert.deepEqual(w.discord.roleWrites.slice(from).map((x) => x.method), ['PATCH']);
    assert.equal((await post(w, me, '/api/me/pings', { guild: G, on: true })).status, 429);
    noWait(w, 'pingme:');
    r = await post(w, me, '/api/me/pings', { guild: G, on: true });
    assert.ok(w.discord.members[G][PLAYER].includes(roleOf(w, 'cs2')));
    assert.equal((await post(w, me, '/api/me/pings', { guild: G, on: 'yes' })).status, 400);
  });
  test('DM me my games: on sends the hello DM; the server\'s DMs off refuses; Stop these DMs refuses', async () => {
    const { w, me, staff } = await pickerServer();
    await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2'] });
    let r = await post(w, me, '/api/me/dmme', { guild: G, on: true });
    assert.equal(r.status, 200, r.text); assert.equal(r.json.server.dm, true);
    assert.ok(w.discord.messages.some((m) => m.dmUser === PLAYER));
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE user_id = ? AND source_id = ?', PLAYER, 'cs2')[0].n, 1);
    r = await post(w, me, '/api/me/dmme', { guild: G, on: false });
    assert.equal(r.json.server.dm, false);
    await post(w, staff, '/api/manage/server', { dms: false });
    assert.equal((await post(w, me, '/api/me/dmme', { guild: G, on: true })).status, 409);
    await post(w, staff, '/api/manage/server', { dms: true });
    await post(w, me, '/api/me/dms', { on: false });
    r = await post(w, me, '/api/me/dmme', { guild: G, on: true });
    assert.equal(r.status, 409); assert.equal(r.json.off, true);
  });
  test('muted games are listed and can be unmuted; a game that isn\'t muted is 404', async () => {
    const w = await world();
    const me = await w.link('u', MEMBER);
    w.db.db.prepare('INSERT INTO dm_mutes (user_id, source_id, created_at) VALUES (?, ?, 1)').run(MEMBER, 'cs2');
    w.db.db.prepare("INSERT INTO sources (id, kind, name, created_at) VALUES ('cs2', 'steam', 'Counter-Strike 2', 1)").run();
    let r = await w.api('/api/me', { token: me });
    assert.deepEqual(r.json.muted.map((x) => x.id), ['cs2']);
    r = await post(w, me, '/api/me/unmute', { id: 'cs2' });
    assert.equal(r.status, 200); assert.deepEqual(r.json.muted, []);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM dm_subs WHERE user_id = ? AND source_id = ?', MEMBER, 'cs2')[0].n, 1, 'back in their DMs');
    assert.equal((await post(w, me, '/api/me/unmute', { id: 'cs2' })).status, 404);
  });
  test('their servers: where they picked, plus (signed in as them) every server they are in that PatchPing is in', async () => {
    const { w, me } = await pickerServer();
    assert.deepEqual((await w.api('/api/me/servers', { token: me })).json.servers, []);
    await post(w, me, '/api/me/picks', { guild: G, picks: ['cs2'] });
    assert.deepEqual((await w.api('/api/me/servers', { token: me })).json.servers.map((s) => s.id), [G]);
    // MEMBER signed in: Discord lists G (PatchPing is there); their page shows it with its name
    const cookie = await signIn(w, MEMBER);
    const mine = await w.link('u', MEMBER);
    const r = await w.api('/api/me/servers', { token: mine, headers: { cookie } });
    assert.deepEqual(r.json.servers.map((s) => [s.id, s.name]), [[G, 'Friends & Co']]);
    // someone else's session doesn't leak into this page
    const other = await w.api('/api/me/servers', { token: await w.link('u', FRIEND), headers: { cookie } });
    assert.deepEqual(other.json.servers, []);
  });
});
