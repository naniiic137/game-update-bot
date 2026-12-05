// Each source's detection, on recorded responses. The Fortnite / CS2 / Deadlock cases are the Python tests
// (tests/test_check_update.py) ported one for one.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  fortniteRead, fortniteCompare, fortniteReleaseOf, steamRead, steamNewsUrl, newsDiff, valorantRead, minecraftRead, robloxRead, lolRead,
  rssRead, parseFeed, KINDS, makeNet, EPIC_VERSION_URL, FORTNITE_AES_URL,
} from '../src/sources.js';
import { deadlockEmbed, fortniteEmbed, cs2Embed, valorantEmbed, buildEmbed } from '../src/embeds.js';
import { CATALOG, BY_ID } from '../src/catalog.js';
import { fakeNet, FIX } from './kit/fake-net.js';

// a net that answers from a map (url → JSON or null), like the Python fake_fetch
const netOf = (map) => ({ used: 0, errors: [], json: async (u) => (u in map ? map[u] : null), text: async (u) => (u in map ? map[u] : null) });
const AES_4230 = { data: { build: '++Fortnite+Release-42.30-CL-58557680' } };
const AES_4220 = { data: { build: '++Fortnite+Release-42.20-CL-58011042' } };
const fn = (epic, aes) => fortniteRead({}, netOf({ [EPIC_VERSION_URL]: epic, [FORTNITE_AES_URL]: aes }));

describe('Fortnite (check_update.py rules)', () => {
  test('Epic release wins while the community API lags', async () => {
    const info = await fn({ version: '42.30' }, AES_4220);
    assert.deepEqual([info.version, info.cl], ['42.30', '?']);
  });
  test('the build number is filled in once the community API catches up', async () => {
    const info = await fn({ version: '42.30' }, AES_4230);
    assert.deepEqual([info.version, info.cl], ['42.30', '58557680']);
  });
  test('falls back to the community API when Epic is down', async () => {
    const info = await fn(null, AES_4230);
    assert.deepEqual([info.version, info.cl], ['42.30', '58557680']);
  });
  test('nothing reachable', async () => { assert.equal(await fn(null, null), null); });
  test('old full build string state migrates', () => {
    const old = { version: '++Fortnite+Release-42.20-CL-58011042', cl: '58011042' };
    assert.equal(fortniteCompare(old, { release: '42.30', cl: '?' }), 'update');
    assert.equal(fortniteCompare(old, { release: '42.20', cl: '58011042' }), null);
    assert.equal(fortniteReleaseOf('42.30'), '42.30');
  });
  test('build number arriving later is silent', () => { assert.equal(fortniteCompare({ version: '42.30', cl: '?' }, { release: '42.30', cl: '58557680' }), 'silent'); });
  test('a new client build on the same release is a hotfix', () => { assert.equal(fortniteCompare({ version: '42.30', cl: '58557680' }, { release: '42.30', cl: '58600000' }), 'hotfix'); });
  test('community API lag after a known build is quiet', () => { assert.equal(fortniteCompare({ version: '42.30', cl: '58557680' }, { release: '42.30', cl: '?' }), null); });
  test('diff: first read seeds, release → one update, late build → nothing, hotfix → hotfix', () => {
    const d = KINDS.fortnite.diff, seen = new Set();
    let r = d(null, { version: '42.20', release: '42.20', cl: '58011042' }, {}, seen);
    assert.equal(r.events.length, 0);
    r = d(r.state, { version: '42.30', release: '42.30', cl: '?' }, {}, seen);
    assert.deepEqual(r.events.map((e) => [e.key, e.info.kind]), [['update:42.30', 'update']]);
    r.seenAdd.forEach((k) => seen.add(k));
    r = d(r.state, { version: '42.30', release: '42.30', cl: '58557680' }, {}, seen);
    assert.equal(r.events.length, 0);
    assert.equal(r.state.cl, '58557680');
    r = d(r.state, { version: '42.30', release: '42.30', cl: '58600000' }, {}, seen);
    assert.deepEqual(r.events.map((e) => e.key), ['hotfix:42.30:58600000']);
  });
  test('embeds: release wording, hotfix wording, news trimmed to 250', () => {
    const at = Date.parse('2026-12-05T00:00:00Z');
    const e = fortniteEmbed({ release: '43.20', cl: '?', motd_title: 'Big', motd_body: 'x'.repeat(300), kind: 'update' }, at);
    assert.equal(e.title, '\u{1f680} Fortnite Update Detected!');
    assert.match(e.description, /43\.20 is out/);
    assert.equal(e.fields[2].value, `**Big**\n${'x'.repeat(250)}...`);
    assert.equal(e.color, 0x00bfff);
    assert.equal(e.timestamp, '2026-12-05T00:00:00.000Z');
    assert.match(fortniteEmbed({ release: '43.20', cl: '1', kind: 'hotfix' }, at).title, /Hotfix/);
  });
});

describe('VALORANT', () => {
  test('reads the version, the release from the branch and the build date', async () => {
    const n = fakeNet();
    globalThis.fetch = (u) => n.handle(String(u));
    const info = await valorantRead({}, makeNet());
    assert.deepEqual(info, { version: '13.11.00.6022148', release: '13.11', build_date: '2026-11-24T00:44:09Z' });
    const e = valorantEmbed(info, 0);
    assert.deepEqual(e.fields.map((f) => f.name), ['Version', 'Build', 'Build Date', '\u{1f4d6} Patch Notes']);
  });
  test('no version → not reachable', async () => { assert.equal(await valorantRead({}, netOf({ 'https://valorant-api.com/v1/version': { data: {} } })), null); });
});

describe('Steam: CS2 and Deadlock (check_update.py rules)', () => {
  const cs2 = BY_ID.get('cs2').cfg, dl = BY_ID.get('deadlock').cfg;
  test('the news URLs are exactly the Python ones', () => {
    assert.equal(steamNewsUrl(cs2), 'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=730&count=10&maxlength=300&format=json');
    assert.equal(steamNewsUrl(dl), 'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=1422450&count=5&maxlength=300&feeds=steam_community_announcements&format=json');
  });
  test('CS2 picks the first patchnotes item', async () => {
    const news = { appnews: { newsitems: [{ gid: '1', title: 'Event', tags: ['event'] }, { gid: '2', title: 'Release Notes', url: 'u', tags: ['patchnotes'] }] } };
    const s = await steamRead(cs2, netOf({ [steamNewsUrl(cs2)]: news }));
    assert.deepEqual([s.items[0].id, s.items[0].title, s.items[0].url], ['2', 'Release Notes', 'u']);
  });
  test('CS2 on the recorded feed: press articles are skipped', async () => {
    const s = await steamRead(cs2, netOf({ [steamNewsUrl(cs2)]: FIX.steam['730_all'] }));
    assert.equal(s.items[0].id, '1849827110444052');
    assert.ok(s.items.every((i) => i.title === 'Counter-Strike 2 Update'));
  });
  test('Deadlock picks the newest official post', async () => {
    const news = { appnews: { newsitems: [{ gid: '10', title: 'Minor Update - 09-16-2026', date: 100, tags: ['patchnotes'], url: 'a' }, { gid: '11', title: 'City Never Sleeps', date: 200, url: 'b' }] } };
    const s = await steamRead(dl, netOf({ [steamNewsUrl(dl)]: news }));
    assert.deepEqual([s.items[0].id, s.items[0].title, s.items[0].patchnotes], ['11', 'City Never Sleeps', false]);
  });
  test('Deadlock embed wording', () => {
    assert.match(deadlockEmbed({ title: 'Minor Update - 10-01-2026', url: 'u', patchnotes: true }, 0).title, /Update Detected/);
    assert.match(deadlockEmbed({ title: 'Matchmaking changes', url: 'u', patchnotes: false }, 0).title, /News/);
  });
  test('CS2 embed: link to the post, or to the Steam news page', () => {
    assert.equal(cs2Embed({ title: 'Counter-Strike 2 Update', url: 'https://x.example/a' }, 0).fields[0].value, '[Counter-Strike 2 Update](https://x.example/a)');
    assert.match(cs2Embed({ title: 'T' }, 0).fields[0].value, /store\.steampowered\.com\/news\/app\/730/);
  });
  test('max 1: only the top post, once; an unchanged top is quiet', () => {
    const now = Date.parse('2026-12-05T00:00:00Z');
    const items = (ids) => ({ items: ids.map((id, n) => ({ id, title: 'T' + id, url: '', date: now - n * 1000 })) });
    const seen = new Set();
    let r = newsDiff(null, items(['3', '2', '1']), cs2, seen, now);
    r.seenAdd.forEach((k) => seen.add(k));
    assert.equal(r.events.length, 0);
    assert.equal(r.state.version, '3');
    r = newsDiff(r.state, items(['3', '2', '1']), cs2, seen, now);
    assert.equal(r.events.length, 0);
    r = newsDiff(r.state, items(['5', '4', '3']), cs2, seen, now);
    assert.deepEqual(r.events.map((e) => e.key), ['n:5']);
    r.seenAdd.forEach((k) => seen.add(k));
    // the newest post is deleted: the one before it shows again, it was announced already → quiet
    r = newsDiff({ version: '6' }, items(['5', '4']), cs2, seen, now);
    assert.equal(r.events.length, 0);
  });
});

describe('Steam: any game (several new posts at once, old posts never "new")', () => {
  const cfg = { appid: 1, feed: 'announcements', count: 10, tag: true, title: 'patch', match: 'filter', pick: 'newest', max: 3 };
  const now = Date.parse('2026-12-05T00:00:00Z');
  test('new posts are announced oldest first, at most 3, nothing twice', () => {
    const seen = new Set(['n:a']);
    const snap = { items: ['e', 'd', 'c', 'b', 'a'].map((id, n) => ({ id, title: id, date: now - n * 60000 })) };
    const r = newsDiff({ version: 'a' }, snap, cfg, seen, now);
    assert.deepEqual(r.events.map((e) => e.key), ['n:c', 'n:d', 'n:e']);
    assert.ok(r.seenAdd.includes('n:b'), 'the one left out is not kept for later (no flood)');
  });
  test('a post older than 7 days is never new', () => {
    const r = newsDiff({ version: 'x' }, { items: [{ id: 'old', title: 'Patch', date: now - 8 * 86400000 }] }, cfg, new Set(), now);
    assert.equal(r.events.length, 0);
  });
  test('generic Steam embed: update or news wording', () => {
    const src = { id: 'steam:1', name: 'Some Game', kind: 'steam', cfg };
    assert.match(buildEmbed(src, { title: 'Patch 1.2', url: 'https://store.steampowered.com/news/x', patchnotes: false }, now).title, /Some Game Update Detected/);
    assert.match(buildEmbed(src, { title: 'Winter sale', url: '' }, now).title, /Some Game News/);
  });
});

describe('the catalogue filters, on recorded announcement feeds', () => {
  // what each filter must pick out of the real feed (recorded 05/12/2026), and must leave out
  const expect = {
    dota2: { yes: ['7.42a Gameplay Patch', '7.42 Gameplay Update'], no: ['The Dark Carnival Returns: Cosmic Chaos is Here'] },
    tf2: { yes: ['Team Fortress 2 Update Released'], no: ['Jump Fortress Jump4Charity'] },
    pubg: { yes: ['Patch Notes - Update 44.2'], no: ['Map Service Report - Update 44.2', 'December Store Update 2026'], feed: '578080_40' },
    apex: { yes: ['Apex Legends: Latest Update 11/25/2026'], no: ['Apex Legends™ Winter Express Event Trailer'] },
    r6: { yes: ['PATCH NOTES: Y11S3 MID-SEASON UPDATE'], no: ["Y11S4 DESIGNER'S NOTES", 'Operation Vital Signal Is Live'], feed: '359550_40' },
    'marvel-rivals': { yes: ['Marvel Rivals Version 20261203 Patch Notes'], no: [] },
    'the-finals': { yes: ['Update 12.6.0'], no: ['From THE FINALS, with love!'] },
    dbd: { yes: ['10.3.1 | Bugfix Patch'], no: ['The Terrifier Chapter is now live!'] },
    valheim: { yes: ['Hotfix 1.0.32', 'Patch 1.0.30'], no: ['Vote For Valheim in the Steam Awards!'] },
    'rocket-league': { yes: ['Rocket League S24 Patch Notes v2.76'], no: [] },
    bg3: { yes: ['Hotfix #36 Now Live!'], no: [] },
    helldivers2: { yes: ['Devoid of Liberty: 7.2.3'], no: [] },
    cod: { yes: [], no: [] },
    terraria: { yes: [], no: ['Terraria State of the Game - November 2026'] },
    rust: { yes: ['SKIN DEEP'], no: [] },
  };
  for (const g of CATALOG.filter((x) => x.kind === 'steam' && !x.builtin)) {
    test(`${g.name} (${g.cfg.appid})`, async () => {
      const e = expect[g.id] || { yes: [], no: [] };
      const data = FIX.steam[e.feed || String(g.cfg.appid)];
      assert.ok(data, 'recorded feed');
      const s = await steamRead(g.cfg, netOf({ [steamNewsUrl(g.cfg)]: data }));
      assert.ok(s.items.length >= 1, 'finds at least one update in the recording');
      const titles = s.items.map((i) => i.title);
      for (const t of e.yes) assert.ok(titles.some((x) => x.startsWith(t.slice(0, 30))), `picks "${t}"`);
      for (const t of e.no) assert.ok(!titles.some((x) => x.startsWith(t.slice(0, 30))), `leaves out "${t}"`);
    });
  }
});

describe('Minecraft, Roblox, League of Legends', () => {
  test('Minecraft: release and snapshot channels', async () => {
    const n = netOf({ 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json': FIX.minecraft });
    assert.equal((await minecraftRead({ channel: 'release' }, n)).version, FIX.minecraft.latest.release);
    const snap = await minecraftRead({ channel: 'snapshot' }, n);
    assert.equal(snap.version, FIX.minecraft.latest.snapshot);
    assert.equal(snap.type, 'snapshot');
    assert.match(buildEmbed(BY_ID.get('minecraft'), { version: '26.4', type: 'release' }, 0).title, /Minecraft 26\.4 is out/);
  });
  test('Roblox: the client upload id is the version', async () => {
    const r = await robloxRead({}, netOf({ 'https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer': { version: '0.749.0.7491426', clientVersionUpload: 'version-a6be0dc9d0dd480e' } }));
    assert.deepEqual(r, { version: 'version-a6be0dc9d0dd480e', release: '0.749.0.7491426' });
  });
  test('League: the first Data Dragon version is the patch', async () => {
    const r = await lolRead({}, netOf({ 'https://ddragon.leagueoflegends.com/api/versions.json': ['16.23.1', '16.22.1'] }));
    assert.deepEqual(r, { version: '16.23.1', patch: '16.23' });
    assert.equal(await lolRead({}, netOf({ 'https://ddragon.leagueoflegends.com/api/versions.json': {} })), null);
  });
  test('version diff: first read seeds, a change is one update, back and forth is not repeated', () => {
    const d = KINDS.lol.diff, seen = new Set();
    let r = d(null, { version: '1' }, {}, seen); r.seenAdd.forEach((k) => seen.add(k));
    assert.equal(r.events.length, 0);
    r = d(r.state, { version: '2' }, {}, seen); r.seenAdd.forEach((k) => seen.add(k));
    assert.equal(r.events.length, 1);
    r = d(r.state, { version: '1' }, {}, seen); r.seenAdd.forEach((k) => seen.add(k));
    assert.equal(r.events.length, 0, 'a rollback to a version already seen is not announced');
  });
});

describe('RSS / Atom', () => {
  test('the recorded Steam RSS feed (Valheim)', async () => {
    const f = parseFeed(FIX.valheimRss);
    assert.equal(f.items[0].title, 'Hotfix 1.0.32');
    assert.match(f.items[0].url, /^https:\/\/store\.steampowered\.com\/news\/app\/892970\/view\//);
    assert.ok(f.items[0].date > 0);
    assert.ok(!/<|&lt;/.test(f.items[0].text), 'plain text, no markup');
    const s = await rssRead({ url: 'https://feeds.test/x', match: 'hotfix' }, netOf({ 'https://feeds.test/x': FIX.valheimRss }));
    assert.deepEqual(s.items.map((i) => i.title), ['Hotfix 1.0.32', 'Hotfix 1.0.31']);
  });
  test('Atom', () => {
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Dev blog</title>
      <entry><id>tag:x,2026:2</id><title type="html">v2 &amp;lt;b&amp;gt;out&amp;lt;/b&amp;gt;</title><link rel="alternate" href="https://x.example/2"/><updated>2026-12-02T00:00:00Z</updated><summary>Second</summary></entry>
      <entry><id>tag:x,2026:1</id><title>v1</title><link href="https://x.example/1"/><updated>2026-12-01T00:00:00Z</updated></entry></feed>`;
    const f = parseFeed(xml);
    assert.equal(f.title, 'Dev blog');
    assert.deepEqual(f.items.map((i) => [i.id, i.url]), [['tag:x,2026:2', 'https://x.example/2'], ['tag:x,2026:1', 'https://x.example/1']]);
    assert.equal(f.items[0].title, 'v2 out');
  });
  test('not a feed', () => { assert.throws(() => parseFeed('<html><body>hi</body></html>'), /isn't an RSS or Atom feed/); });
  test('feed words never become pings or formatting', () => {
    const e = buildEmbed({ id: 'rss:1', name: 'Feed', kind: 'rss', cfg: { url: 'https://x.example' } }, { title: '@everyone [click](https://evil.example)', url: 'https://x.example/1', text: '@here **bold**' }, 0);
    assert.ok(!/@everyone|@here/.test(e.description.replace(/@​/g, '')), 'no live @everyone / @here');
    assert.ok(!e.description.includes('[click]('), 'no nested masked link');
  });
});
