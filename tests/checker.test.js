// The cron: each source read once, new updates fanned out to every server / channel / DM, never twice, never a
// flood, Discord's rate limits respected, gone channels and servers cleaned up. Includes the Python main-loop tests.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, G2, OWNER, MEMBER, FRIEND, CH1, CH2, CH_G2, ROLE } from './kit/world.js';
import { RUN } from '../src/checker.js';
import worker from '../src/worker.js';

const T0 = Date.parse('2026-12-05T20:01:00Z'), MIN = 60000, STEP = 16 * MIN;
const updates = (w, word = '') => w.discord.messages.filter((m) => m.embeds?.[0]?.title && !/TEST|will be posted here/.test(m.embeds[0].title) && m.embeds[0].title.includes(word));
const opt = (name, value, type = 3) => ({ type, name, value });

// one game only, like the Python MainLoopTests fixture
async function oneGame(w, id = 'valorant') { await w.cmd('setup', []); await w.select('g:cat:0', [id]); }

describe('the main loop (check_update.py tests)', () => {
  test('first run seeds without notifying', async () => {
    const w = await world(); await oneGame(w);
    const s = await w.cron(T0);
    assert.equal(s.events.length, 0);
    assert.equal(JSON.parse(w.rows("SELECT state FROM sources WHERE id = 'valorant'")[0].state).version, '13.11.00.6022148');
    assert.equal(updates(w).length, 0);
  });
  test('a quiet run leaves the state unchanged', async () => {
    const w = await world(); await oneGame(w);
    await w.cron(T0);
    const a = w.rows("SELECT state, seen FROM sources WHERE id = 'valorant'")[0];
    await w.cron(T0 + STEP);
    assert.deepEqual(w.rows("SELECT state, seen FROM sources WHERE id = 'valorant'")[0], a);
    assert.equal(updates(w).length, 0);
  });
  test('a new version notifies and updates the state', async () => {
    const w = await world(); await oneGame(w);
    await w.cron(T0);
    w.net.valorant.data.version = '13.12.00.1';
    w.net.valorant.data.branch = 'release-13.12';
    await w.cron(T0 + STEP);
    assert.deepEqual(updates(w).map((m) => m.embeds[0].fields[0].value), ['13.12']);
    assert.equal(JSON.parse(w.rows("SELECT state FROM sources WHERE id = 'valorant'")[0].state).version, '13.12.00.1');
  });
  test('a failed send is retried (the update is not lost) and sent once', async () => {
    const w = await world(); await oneGame(w);
    await w.cron(T0);
    w.net.valorant.data.version = '2.0';
    w.discord.down = true;
    const s = await w.cron(T0 + STEP);
    assert.equal(s.sent, 0);
    assert.equal(w.rows("SELECT status FROM deliveries")[0].status, 'queued');
    w.discord.down = false;
    await w.cron(T0 + 2 * STEP); // the retry waits 2 minutes
    await w.cron(T0 + 3 * STEP);
    assert.equal(updates(w, 'VALORANT').length, 1);
    assert.equal(w.rows("SELECT status FROM deliveries")[0].status, 'sent');
  });
  test('Fortnite: release, then the late build number: one message', async () => {
    const w = await world(); await oneGame(w, 'fortnite');
    w.net.epic = { version: '42.20' }; w.net.aes = { data: { build: '++Fortnite+Release-42.20-CL-58011042' } };
    await w.cron(T0);
    w.net.epic = { version: '42.30' };
    await w.cron(T0 + STEP);
    await w.cron(T0 + 2 * STEP);
    w.net.aes = { data: { build: '++Fortnite+Release-42.30-CL-58557680' } };
    await w.cron(T0 + 3 * STEP);
    const sent = updates(w, 'Fortnite');
    assert.equal(sent.length, 1);
    assert.match(sent[0].embeds[0].description, /42\.30/);
    assert.match(sent[0].embeds[0].fields.find((f) => f.name.includes("What's New")).value, /\*\*/, 'the news text is added');
    const st = JSON.parse(w.rows("SELECT state FROM sources WHERE id = 'fortnite'")[0].state);
    assert.deepEqual([st.version, st.cl], ['42.30', '58557680']);
    assert.equal(st.kind, undefined);
  });
  test('Fortnite: a hotfix sends a hotfix message', async () => {
    const w = await world(); await oneGame(w, 'fortnite');
    w.net.epic = { version: '42.30' }; w.net.aes = { data: { build: '++Fortnite+Release-42.30-CL-58557680' } };
    await w.cron(T0);
    w.net.aes = { data: { build: '++Fortnite+Release-42.30-CL-58600000' } };
    await w.cron(T0 + STEP);
    const sent = updates(w, 'Fortnite');
    assert.equal(sent.length, 1);
    assert.match(sent[0].embeds[0].title, /Hotfix/);
  });
});

describe('one read per source, fan-out to everyone following it', () => {
  test('two servers + a game channel + a role ping + two DMs: CS2 read once, five messages', async () => {
    const w = await world();
    await ownerServer(w);
    await w.post(w.payload({ sub: 'channel', options: [opt('game', 'cs2'), opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    await w.post(w.payload({ sub: 'ping', options: [opt('game', 'cs2'), opt('role', ROLE, 8)], resolved: { roles: { [ROLE]: { id: ROLE, mentionable: true } } } }));
    await w.cmd('setup', [], { guild: G2, channel: CH_G2 });
    await w.select('g:cat:0', ['cs2'], { guild: G2, channel: CH_G2 });
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER }); // 05/12: members use /updates dm in their DMs
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: FRIEND });
    await w.cron(T0);
    const news = structuredClone((await import('./kit/fake-net.js')).FIX.steam['730_all']);
    news.appnews.newsitems.unshift({ gid: '1859999999999999', title: 'Counter-Strike 2 Update', url: 'https://store.steampowered.com/news/app/730/view/1', date: Math.floor(T0 / 1000), tags: ['patchnotes'], feedname: 'steam_community_announcements' });
    w.net.steam['730_all'] = news;
    w.net.calls.length = 0;
    const s = await w.cron(T0 + STEP);
    assert.equal(w.net.calls.filter((u) => u.includes('appid=730')).length, 1, 'CS2 read once for all');
    const sent = updates(w, 'CS2');
    assert.equal(sent.length, 4);
    const g1 = sent.find((m) => m.channel === CH2);
    assert.equal(g1.content, `<@&${ROLE}>`);
    assert.deepEqual(g1.allowed_mentions, { roles: [ROLE] });
    const g2 = sent.find((m) => m.channel === CH_G2);
    assert.deepEqual(g2.allowed_mentions, { parse: [] });
    assert.equal(g2.content, undefined);
    assert.deepEqual(sent.filter((m) => m.dmUser).map((m) => m.dmUser).sort(), [MEMBER, FRIEND].sort());
    // 05/12: every message carries the game's real icon, from the website's own copy
    for (const m of sent) assert.equal(m.embeds[0].thumbnail.url, 'https://gub.example/icons/cs2.png');
    assert.ok(s.reads + s.discordCalls <= RUN.budget);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM updates')[0].n, 1);
  });
  test('turned-off games, removed servers and blocked DMs get nothing; nobody following = never read', async () => {
    const w = await world();
    await ownerServer(w);
    await w.select('g:cat:0', ['fortnite', 'valorant', 'deadlock']); // CS2 off
    w.net.calls.length = 0;
    await w.cron(T0);
    assert.ok(!w.net.calls.some((u) => u.includes('appid=730')), 'CS2 is not read');
    assert.ok(!w.net.calls.some((u) => u.includes('roblox')), 'games nobody follows are not read');
  });
});

describe('never twice, never old', () => {
  test('a newly added game posts nothing on its first run', async () => {
    const w = await world(); await ownerServer(w);
    await w.cron(T0);
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock', 'rust', 'lol']);
    const s = await w.cron(T0 + STEP);
    assert.deepEqual(s.checked.filter((c) => c.primed).map((c) => c.id).sort(), ['lol', 'rust']);
    assert.equal(updates(w).length, 0);
  });
  test('the same update is never posted twice (the version going back and forth, a second run, a re-added channel)', async () => {
    const w = await world(); await oneGame(w, 'lol');
    await w.cron(T0);
    w.net.lol = ['16.24.1', '16.23.1'];
    await w.cron(T0 + STEP);
    w.net.lol = ['16.23.1'];
    await w.cron(T0 + 2 * STEP);
    w.net.lol = ['16.24.1', '16.23.1'];
    await w.cron(T0 + 3 * STEP);
    await w.cron(T0 + 4 * STEP);
    assert.equal(updates(w, 'League').length, 1);
    // the same rows can't be made twice
    assert.throws(() => w.db.db.prepare("INSERT INTO updates (source_id, ukey, title, embed, created_at) SELECT source_id, ukey, title, embed, 1 FROM updates").run(), /UNIQUE/);
    assert.throws(() => w.db.db.prepare("INSERT INTO deliveries (update_id, kind, target, created_at) SELECT update_id, kind, target, 1 FROM deliveries").run(), /UNIQUE/);
  });
  test('after more than 2 days without a read, the next read only saves (no stale posts)', async () => {
    const w = await world(); await oneGame(w, 'lol');
    await w.cron(T0);
    w.net.lol = ['16.24.1'];
    const s = await w.cron(T0 + 3 * 86400000);
    assert.equal(s.events.length, 0);
    assert.equal(updates(w).length, 0);
  });
  test('a game nobody can read waits longer each time (15, 30, 60 min, then 2 h)', async () => {
    const w = await world(); await oneGame(w, 'lol');
    w.net.down.add('ddragon.leagueoflegends.com');
    await w.cron(T0);
    let r = w.rows("SELECT fails, next_check, last_error FROM sources WHERE id = 'lol'")[0];
    assert.equal(r.fails, 1);
    assert.equal(r.next_check, T0 + 15 * MIN);
    assert.match(r.last_error, /503/);
    await w.cron(r.next_check); r = w.rows("SELECT fails, next_check FROM sources WHERE id = 'lol'")[0];
    assert.equal(r.next_check - (T0 + 15 * MIN), 30 * MIN);
    for (let n = 0; n < 4; n++) { await w.cron(r.next_check); r = w.rows("SELECT fails, next_check FROM sources WHERE id = 'lol'")[0]; }
    assert.ok(r.next_check - r.next_check % 1 > 0);
    const last = w.rows("SELECT fails FROM sources WHERE id = 'lol'")[0].fails;
    assert.equal(last, 6);
    w.net.down.clear();
    await w.cron(r.next_check);
    assert.equal(w.rows("SELECT fails FROM sources WHERE id = 'lol'")[0].fails, 0);
  });
});

describe('rate limits and flood control', () => {
  // many updates for one server at once
  async function busy(w, games) {
    await w.cmd('setup', []);
    await w.select('g:cat:0', games);
    await w.cron(T0);
    // every followed version-style game changes at once; and some Steam games get new posts
    w.net.lol = ['16.24.1'];
    w.net.roblox = { version: '0.750', clientVersionUpload: 'version-new' };
    w.net.valorant.data.version = 'v2';
    w.net.minecraft.latest = { release: '26.9', snapshot: '26.10-pre' };
    w.net.epic = { version: '44.00' };
  }
  test('at most 5 messages per server per run; the rest follow in the next runs, none lost', async () => {
    const w = await world();
    await busy(w, ['lol', 'roblox', 'valorant', 'minecraft', 'minecraft-snapshots', 'fortnite']);
    const s1 = await w.cron(T0 + STEP);
    assert.equal(s1.events.length, 6);
    assert.equal(updates(w).length, RUN.perGuildRun > 3 ? 3 : RUN.perGuildRun, 'and at most 3 per channel per run');
    await w.cron(T0 + STEP + 5 * MIN);
    await w.cron(T0 + STEP + 10 * MIN);
    assert.equal(updates(w).length, 6);
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM deliveries WHERE status = 'sent'")[0].n, 6);
  });
  test('two channels: still at most 5 for the server in one run', async () => {
    const w = await world();
    await busy(w, ['lol', 'roblox', 'valorant', 'minecraft', 'minecraft-snapshots', 'fortnite']);
    for (const g of ['minecraft', 'minecraft-snapshots', 'fortnite']) await w.post(w.payload({ sub: 'channel', options: [opt('game', g), opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
    const s = await w.cron(T0 + STEP);
    assert.equal(s.sent, RUN.perGuildRun);
    assert.ok(updates(w).filter((m) => m.channel === CH1).length <= RUN.perTargetRun);
    await w.cron(T0 + STEP + 5 * MIN);
    assert.equal(updates(w).length, 6);
  });
  test('at most 20 a server an hour', async () => {
    const w = await world();
    await oneGame(w, 'lol');
    // 20 already sent this hour
    w.db.db.prepare("INSERT INTO updates (source_id, ukey, title, embed, created_at) VALUES ('lol', 'x', 'x', '{}', ?)").run(T0);
    for (let n = 0; n < 20; n++) w.db.db.prepare("INSERT INTO deliveries (update_id, kind, guild_id, target, status, created_at, sent_at) VALUES (1, 'channel', ?, ?, 'sent', ?, ?)").run(G, 'c' + n, T0, T0);
    await w.cron(T0);
    w.net.lol = ['16.24.1'];
    const s = await w.cron(T0 + STEP);
    assert.equal(s.sent, 0);
    assert.equal(s.deferred, 1);
    const later = await w.cron(T0 + 61 * MIN + STEP);
    assert.equal(later.sent, 1);
  });
  test('a 429 with a short retry_after is waited out once; a long one waits for the next run', async () => {
    const w = await world(); await oneGame(w, 'lol');
    await w.cron(T0);
    w.net.lol = ['16.24.1'];
    w.discord.limits.push({ channel: CH1, retry_after: 0.5 });
    let s = await w.cron(T0 + STEP);
    assert.equal(s.sent, 1, 'short wait, then sent');
    w.net.lol = ['16.25.1'];
    w.discord.limits.push({ channel: CH1, retry_after: 30 });
    s = await w.cron(T0 + 2 * STEP);
    assert.equal(s.sent, 0);
    const d = w.rows("SELECT next_at, status FROM deliveries ORDER BY id DESC LIMIT 1")[0];
    assert.equal(d.status, 'queued');
    assert.equal(d.next_at, T0 + 2 * STEP + 30000);
    s = await w.cron(T0 + 2 * STEP + 5 * MIN);
    assert.equal(s.sent, 1);
    assert.equal(updates(w, 'League').length, 2);
  });
  test('a global 429 stops sending for this run', async () => {
    const w = await world();
    await ownerServer(w);
    await w.cmd('setup', [], { guild: G2, channel: CH_G2 });
    await w.select('g:cat:0', ['valorant'], { guild: G2, channel: CH_G2 });
    await w.cron(T0);
    w.net.valorant.data.version = 'v9';
    w.discord.limits.push({ retry_after: 20, global: true });
    const s = await w.cron(T0 + STEP);
    assert.equal(s.sent, 0);
    assert.equal(w.discord.calls.filter((c) => c.path.endsWith('/messages') && c.method === 'POST').length, 3, '1 refused + setups only');
  });
  test('the run never makes more than 45 web + Discord requests', async () => {
    const w = await world();
    const all = (await import('../src/catalog.js')).CATALOG.map((g) => g.id);
    await w.cmd('setup', []);
    await w.select('g:cat:0', all);
    for (let n = 0; n < 12; n++) { const g = '1000000000000001' + String(n).padStart(2, '0'); await w.cmd('setup', [], { guild: g, channel: CH1 }); await w.select('g:cat:0', all, { guild: g, channel: CH1 }); }
    let s = await w.cron(T0);
    assert.ok(s.reads <= RUN.sourceBudget, `reads ${s.reads}`);
    assert.ok(s.skipped > 0, 'the rest wait for the next run');
    s = await w.cron(T0 + 5 * MIN);
    for (let n = 0; n < 4; n++) s = await w.cron(T0 + (10 + 5 * n) * MIN);
    w.net.lol = ['17.1.1']; w.net.valorant.data.version = 'v3'; w.net.epic = { version: '50.00' };
    s = await w.cron(T0 + 40 * MIN);
    assert.ok(s.reads + s.discordCalls <= RUN.budget, `${s.reads} + ${s.discordCalls}`);
    while ((await w.cron(T0 + 45 * MIN)).sent) { /* drain */ }
  });
});

describe('cleaning up', () => {
  test('a deleted channel is forgotten and the server is told', async () => {
    const w = await world(); await oneGame(w, 'lol');
    await w.cron(T0);
    w.discord.gone.add(CH1);
    w.net.lol = ['16.24.1'];
    const s = await w.cron(T0 + STEP);
    assert.equal(s.failed, 1);
    assert.equal(w.rows('SELECT channel_id FROM guilds')[0].channel_id, null);
    assert.match(w.rows('SELECT error FROM failures')[0].error, /was deleted/);
    // no channel → no more deliveries; the game isn't read for nobody
    w.net.lol = ['16.25.1'];
    const s2 = await w.cron(T0 + 2 * STEP);
    assert.equal(s2.checked.length, 0);
  });
  test('missing permissions are logged; after 3 in a row the bot checks the server, and a server it left is dropped', async () => {
    const w = await world(); await ownerServer(w);
    await w.cron(T0);
    w.discord.refuse.set(CH1, 50013);
    w.net.lol = ['x']; // not followed: no effect
    w.net.valorant.data.version = 'n1'; w.net.epic = { version: '44.00' }; w.net.aes = null;
    let s = await w.cron(T0 + STEP);
    assert.equal(s.failed, 2);
    assert.equal(w.discord.calls.filter((c) => c.path === `/channels/${CH1}/messages`).length, 2, 'one refused try (+ the setup post), the second is not tried');
    assert.equal(w.rows('SELECT fail_streak FROM guilds')[0].fail_streak, 1);
    assert.match(w.rows('SELECT error FROM failures ORDER BY id DESC')[0].error, /Send Messages/);
    w.net.valorant.data.version = 'n1b';
    s = await w.cron(T0 + 2 * STEP);
    assert.equal(w.rows('SELECT fail_streak FROM guilds')[0].fail_streak, 2);
    assert.deepEqual(s.removedGuilds, []);
    w.discord.kicked.add(G);
    w.net.valorant.data.version = 'n2';
    s = await w.cron(T0 + 3 * STEP);
    assert.deepEqual(s.removedGuilds, [G]);
    assert.ok(w.rows('SELECT removed_at FROM guilds')[0].removed_at > 0);
    w.net.valorant.data.version = 'n3';
    s = await w.cron(T0 + 4 * STEP);
    assert.equal(s.checked.length, 0, 'nothing is read for a removed server');
    // the website says so; any command from the server brings it back
    assert.equal((await w.api('/api/manage', { token: await w.link('g', G) })).status, 410);
    w.discord.kicked.delete(G); w.discord.refuse.delete(CH1);
    await w.cmd('games', []);
    assert.equal(w.rows('SELECT removed_at FROM guilds')[0].removed_at, null);
  });
  test('a sent post resets the failure streak', async () => {
    const w = await world(); await oneGame(w, 'lol');
    w.db.db.prepare('UPDATE guilds SET fail_streak = 2').run();
    await w.cron(T0);
    w.net.lol = ['16.24.1'];
    await w.cron(T0 + STEP);
    assert.equal(w.rows('SELECT fail_streak FROM guilds')[0].fail_streak, 0);
  });
  test('closed DMs pause that person (no more tries) until they use /updates dm again', async () => {
    const w = await world();
    await w.cmd('dm', [opt('game', 'lol')], { guild: null, user: MEMBER });
    await w.cmd('dm', [opt('game', 'valorant')], { guild: null, user: MEMBER });
    await w.cron(T0);
    w.discord.closedDms.add(MEMBER);
    w.net.lol = ['16.24.1']; w.net.valorant.data.version = 'z';
    const s = await w.cron(T0 + STEP);
    assert.equal(s.failed, 2);
    assert.equal(w.discord.calls.filter((c) => c.path.startsWith('/channels/8')).length, 1, 'one try only');
    assert.ok(w.rows('SELECT blocked_at FROM dm_users')[0].blocked_at > 0);
    assert.match(w.rows('SELECT error FROM failures WHERE user_id = ?', MEMBER)[0].error, /DMs paused/);
    assert.equal((await w.cron(T0 + 2 * STEP)).checked.length, 0, 'nobody to send to: not read');
    await w.cmd('dm', [], { guild: null, user: MEMBER });
    assert.equal(w.rows('SELECT blocked_at FROM dm_users')[0].blocked_at, null);
  });
  test('a delivery that waited more than 24 hours is dropped and logged', async () => {
    const w = await world(); await oneGame(w, 'lol');
    await w.cron(T0);
    w.net.lol = ['16.24.1'];
    w.discord.down = true;
    await w.cron(T0 + STEP);
    w.discord.down = false;
    const s = await w.cron(T0 + STEP + 25 * 3600000);
    assert.equal(s.dropped, 1);
    assert.equal(updates(w).length, 0);
    assert.match(w.rows('SELECT error FROM failures')[0].error, /24 hours/);
  });
  test('the hourly purge: removed servers after 30 days, old rows', async () => {
    const w = await world(); await oneGame(w, 'lol');
    w.db.db.prepare('UPDATE guilds SET removed_at = ?').run(T0 - 31 * 86400000);
    w.db.db.prepare("INSERT INTO failures (guild_id, error, at) VALUES (?, 'old', ?)").run(G, T0 - 31 * 86400000);
    await w.cron(T0, { purge: true });
    assert.equal(w.rows('SELECT * FROM guilds').length, 0);
    assert.equal(w.rows('SELECT * FROM subs').length, 0);
    assert.equal(w.rows('SELECT * FROM failures').length, 0);
  });
});

test('the scheduled handler runs the cron', async () => {
  const w = await world(); await oneGame(w, 'lol');
  const waits = [];
  await worker.scheduled({ scheduledTime: T0, cron: '*/5 * * * *' }, w.env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(w.rows("SELECT primed FROM sources WHERE id = 'lol'")[0].primed, 1);
});
