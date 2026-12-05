// The website's API (/api/public, /api/manage/*, /api/me/*).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, MEMBER, CH1, CH2, CH3, VOICE, ROLE, APP } from './kit/world.js';

async function ready() {
  const w = await world();
  await ownerServer(w);
  return { w, t: await w.link('g', G) };
}
const post = (w, t, path, body) => w.api('/api/manage' + path, { token: t, method: 'POST', body });

describe('/api/public', () => {
  test('invite links (bot + commands, 19456 / 150528), the user install link, the catalogue', async () => {
    const w = await world();
    const r = await w.api('/api/public');
    assert.equal(r.status, 200);
    assert.equal(r.json.invite, `https://discord.com/oauth2/authorize?client_id=${APP}&scope=bot+applications.commands&permissions=19456&integration_type=0`);
    assert.match(r.json.invitePings, /permissions=150528/);
    assert.match(r.json.userInstall, /integration_type=1&scope=applications\.commands$/);
    assert.equal(r.json.catalog.length, 25);
    assert.deepEqual(r.json.catalog.filter((g) => g.builtin).map((g) => g.id), ['fortnite', 'valorant', 'cs2', 'deadlock']);
  });
});

describe('/api/manage', () => {
  test('the server: name, text channels only, roles (no @everyone, no bot roles), games, updates, problems', async () => {
    const { w, t } = await ready();
    const r = await w.api('/api/manage', { token: t });
    assert.equal(r.status, 200);
    assert.equal(r.json.guild.name, 'Friends & Co');
    assert.equal(r.json.channel, CH1);
    assert.deepEqual(r.json.channels.map((c) => c.id), [CH2, CH1, CH3]);
    assert.ok(!r.json.channels.some((c) => c.id === VOICE));
    assert.deepEqual(r.json.roles.map((x) => x.id), [ROLE, '600000000000000002']);
    assert.equal(r.json.games.filter((g) => g.enabled).length, 4);
    assert.ok(Array.isArray(r.json.updates) && Array.isArray(r.json.failures));
    assert.equal(r.headers?.get?.('cache-control') ?? 'no-store', 'no-store');
  });
  test('settings: the update channel must be a text channel of this server', async () => {
    const { w, t } = await ready();
    assert.equal((await post(w, t, '/settings', { channel: VOICE })).status, 400);
    assert.equal((await post(w, t, '/settings', { channel: '799999999999999999' })).status, 400);
    assert.equal((await post(w, t, '/settings', { channel: CH3 })).status, 200);
    assert.equal(w.rows('SELECT channel_id FROM guilds')[0].channel_id, CH3);
  });
  test('game: on/off, its channel, its ping; checked against the server', async () => {
    const { w, t } = await ready();
    assert.equal((await post(w, t, '/game', { id: 'rust', enabled: true })).json.game.enabled, true);
    assert.equal((await post(w, t, '/game', { id: 'rust', channel: CH2, role: ROLE })).status, 200);
    assert.deepEqual(w.rows("SELECT enabled, channel_id, role_id FROM subs WHERE source_id = 'rust'")[0], { enabled: 1, channel_id: CH2, role_id: ROLE });
    assert.equal((await post(w, t, '/game', { id: 'rust', channel: null, role: null })).status, 200);
    assert.deepEqual(w.rows("SELECT channel_id, role_id FROM subs WHERE source_id = 'rust'")[0], { channel_id: null, role_id: null });
    assert.equal((await post(w, t, '/game', { id: 'rust', channel: VOICE })).status, 400);
    assert.equal((await post(w, t, '/game', { id: 'rust', role: G })).status, 400, '@everyone is not a ping');
    assert.equal((await post(w, t, '/game', { id: 'nope', enabled: true })).status, 404);
    assert.equal((await post(w, t, '/game', { id: 'rust' })).status, 400);
  });
  test('add: a Steam game, an RSS feed; the catalogue is reused; errors explained', async () => {
    const { w, t } = await ready();
    let r = await post(w, t, '/add', { steam: '892970' });
    assert.deepEqual([r.status, r.json.source.id, r.json.catalog], [200, 'valheim', true]);
    r = await post(w, t, '/add', { feed: 'https://store.steampowered.com/feeds/news/app/892970/', name: 'Blog', filter: 'hotfix' });
    assert.equal(r.status, 200);
    assert.match(r.json.source.id, /^rss:[0-9a-f]{16}$/);
    assert.equal(w.rows('SELECT enabled FROM subs WHERE source_id = ?', r.json.source.id)[0].enabled, 1);
    r = await post(w, t, '/add', { feed: 'ftp://x' });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /doesn't look right/);
    assert.equal((await post(w, t, '/add', {})).status, 400);
  });
  test('remove: only games the server added', async () => {
    const { w, t } = await ready();
    const id = (await post(w, t, '/add', { feed: 'https://store.steampowered.com/feeds/news/app/892970/' })).json.source.id;
    assert.equal((await post(w, t, '/remove', { id: 'fortnite' })).status, 400);
    assert.equal((await post(w, t, '/remove', { id })).status, 200);
    assert.equal(w.rows('SELECT * FROM subs WHERE source_id = ?', id).length, 0);
  });
  test('test: posts a sample (no ping) to the game channel, then waits 30 s', async () => {
    const { w, t } = await ready();
    await post(w, t, '/game', { id: 'cs2', channel: CH2 });
    w.discord.messages.length = 0;
    const r = await post(w, t, '/test', { id: 'cs2' });
    assert.deepEqual([r.status, r.json.channel], [200, CH2]);
    assert.match(w.discord.messages[0].embeds[0].title, /TEST/);
    assert.equal((await post(w, t, '/test', {})).status, 429);
  });
  test('search: Steam results, marked when in the catalogue or already on', async () => {
    const { w, t } = await ready();
    const r = await w.api('/api/manage/search?q=valheim', { token: t });
    const v = r.json.results.find((x) => x.appid === 892970);
    assert.deepEqual([v.catalog, v.on], ['valheim', false]);
  });
  test('JSON only, small bodies, known paths, GET/POST only', async () => {
    const { w, t } = await ready();
    assert.equal((await w.api('/api/manage/game', { token: t, method: 'POST', body: 'id=rust', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    assert.equal((await post(w, t, '/game', 'x'.repeat(5000))).status, 413);
    assert.equal((await w.api('/api/manage/game', { token: t, method: 'POST', body: '{bad', headers: { 'content-type': 'application/json' } })).status, 400);
    assert.equal((await post(w, t, '/nothing', {})).status, 404);
    assert.equal((await w.api('/api/manage', { token: t, method: 'DELETE' })).status, 405);
    assert.equal((await w.api('/api/elsewhere')).status, 404);
  });
  test('Discord says the bot left: the server is marked removed', async () => {
    const { w, t } = await ready();
    w.discord.kicked.add(G);
    const r = await w.api('/api/manage', { token: t });
    assert.equal(r.status, 410);
    assert.ok(w.rows('SELECT removed_at FROM guilds')[0].removed_at > 0);
  });
});

describe('/api/me', () => {
  test('the personal page: name, games, toggles, unblock', async () => {
    const w = await world();
    await w.cmd('dm', [{ type: 3, name: 'game', value: 'cs2' }], { guild: null, user: MEMBER });
    const t = await w.link('u', MEMBER);
    let r = await w.api('/api/me', { token: t });
    assert.equal(r.json.user.name, 'member');
    assert.deepEqual(r.json.games.filter((g) => g.enabled).map((g) => g.id), ['cs2']);
    r = await w.api('/api/me/game', { token: t, method: 'POST', body: { id: 'fortnite', enabled: true } });
    assert.equal(r.status, 200);
    await w.api('/api/me/game', { token: t, method: 'POST', body: { id: 'cs2', enabled: false } });
    assert.deepEqual(w.rows('SELECT source_id FROM dm_subs').map((x) => x.source_id), ['fortnite']);
    assert.equal((await w.api('/api/me/game', { token: t, method: 'POST', body: { id: 'rss:unknown', enabled: true } })).status, 404);
    w.db.db.prepare('UPDATE dm_users SET blocked_at = 5').run();
    assert.equal((await w.api('/api/me', { token: t })).json.blocked, true);
    await w.api('/api/me/unblock', { token: t, method: 'POST', body: {} });
    assert.equal(w.rows('SELECT blocked_at FROM dm_users')[0].blocked_at, null);
  });
  test('a person link with an old generation is refused', async () => {
    const w = await world();
    await w.cmd('dm', [], { guild: null, user: MEMBER });
    w.db.db.prepare('UPDATE dm_users SET link_gen = 1').run();
    assert.equal((await w.api('/api/me', { token: await w.link('u', MEMBER) })).status, 401);
  });
});
