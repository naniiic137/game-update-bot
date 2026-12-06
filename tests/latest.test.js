// /updates latest and the dashboard's "Re-send latest" (06/12): each game's latest update again, marked as old, where
// a real update goes (or here), no ping unless asked, never announced as new, one a minute.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, OWNER, MEMBER, FRIEND, CH1, CH2, CH3, ROLE, ROLE_QUIET, MANAGE, NOTHING } from './kit/world.js';
import { FIX } from './kit/fake-net.js';
import { LATEST, releasedAt, resentEmbed, droppedLine } from '../src/latest.js';

const T0 = Date.parse('2026-12-05T20:01:00Z'), MIN = 60000, STEP = 16 * MIN;
const opt = (name, value, type = 3) => ({ type, name, value });
const RESENT = /^\u{1f501} Re-sent · /u;
const resent = (w) => w.discord.messages.filter((m) => RESENT.test(m.embeds?.[0]?.title || ''));
const real = (w, word = '') => w.discord.messages.filter((m) => m.embeds?.[0]?.title && !RESENT.test(m.embeds[0].title) && !/TEST|will be posted here/.test(m.embeds[0].title) && m.embeds[0].title.includes(word));
const titleOf = (m) => m.embeds[0].title.replace(RESENT, '');
const noCooldown = (w) => w.db.db.exec('DELETE FROM cooldowns');
// what decides what is new: never touched by a re-send
const truth = (w) => JSON.stringify([w.rows('SELECT id, state, seen, primed, next_check, last_check, last_change, fails FROM sources ORDER BY id'), w.rows('SELECT * FROM updates ORDER BY id'), w.rows('SELECT * FROM deliveries ORDER BY id'), w.rows('SELECT * FROM dm_users ORDER BY user_id')]);
const chan = (id, type = 0) => ({ [id]: { id, type, name: 'c' } });

// the owner's server: Fortnite, VALORANT, CS2 (its own channel CH2), Deadlock on; read once (primed); then a new
// VALORANT version, posted for real (so VALORANT has a kept message, the others none yet)
async function setup(w) {
  await ownerServer(w);
  await w.post(w.payload({ sub: 'channel', options: [opt('game', 'cs2'), opt('channel', CH2, 7)], resolved: { channels: chan(CH2) } }));
  await w.cron(T0);
  w.net.valorant.data.version = '13.12.00.1'; w.net.valorant.data.branch = 'release-13.12';
  await w.cron(T0 + STEP);
  assert.equal(real(w, 'VALORANT').length, 1);
}

describe('the cron keeps each game\'s last update message (every kind)', () => {
  test('Fortnite, VALORANT, CS2, Deadlock, Minecraft, Roblox, LoL, a Steam game and a feed: the exact message, and when it dropped', async () => {
    const w = await world();
    await w.cmd('setup', []);
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock', 'minecraft', 'roblox', 'lol', 'valheim']);
    const FEED = 'https://store.steampowered.com/feeds/news/app/892970/';
    await w.cmd('add', [opt('feed', FEED), opt('name', 'Valheim blog')]);
    const rss = w.rows("SELECT id FROM sources WHERE kind = 'rss'")[0].id;
    w.db.db.exec("UPDATE sources SET next_check = 0 WHERE kind = 'rss'"); // added just now (today's clock): due in the tests' past
    await w.cron(T0);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM sources WHERE last_post IS NOT NULL')[0].n, 0, 'a first read only saves');
    // every source gets something new
    const sec = Math.floor(T0 / 1000) - 600;
    w.net.epic = { version: '43.20' };
    w.net.valorant.data.version = 'v2';
    const cs2 = structuredClone(FIX.steam['730_all']);
    cs2.appnews.newsitems.unshift({ gid: '1859999999999999', title: 'Counter-Strike 2 Update', url: 'https://store.steampowered.com/news/app/730/view/1', date: sec, tags: ['patchnotes'] });
    w.net.steam['730_all'] = cs2;
    const dl = structuredClone(FIX.steam['1422450']);
    dl.appnews.newsitems.unshift({ gid: '1859999999999998', title: 'Minor Update - 12-05-2026', url: 'https://store.steampowered.com/news/app/1422450/view/2', date: sec, tags: ['patchnotes'] });
    w.net.steam['1422450'] = dl;
    const vh = structuredClone(FIX.steam['892970']);
    vh.appnews.newsitems.unshift({ gid: '1859999999999997', title: 'Patch 1.0.33', url: 'https://store.steampowered.com/news/app/892970/view/3', date: sec, tags: ['patchnotes'] });
    w.net.steam['892970'] = vh;
    w.net.minecraft.latest = { ...w.net.minecraft.latest, release: '26.9' };
    w.net.minecraft.versions.unshift({ id: '26.9', type: 'release', releaseTime: '2026-12-05T19:00:00+00:00' });
    w.net.roblox = { version: '0.750', clientVersionUpload: 'version-new' };
    w.net.lol = ['16.24.1', '16.23.1'];
    w.net.feeds[FEED] = FIX.valheimRss.replace('<item>', `<item><title>Patch 1.0.33 is out</title><link>https://store.steampowered.com/news/app/892970/view/4</link><pubDate>${new Date(sec * 1000).toUTCString()}</pubDate><guid>https://store.steampowered.com/news/app/892970/view/4</guid></item><item>`);
    const s = await w.cron(T0 + STEP);
    const ids = ['fortnite', 'valorant', 'cs2', 'deadlock', 'minecraft', 'roblox', 'lol', 'valheim', rss];
    assert.deepEqual(new Set(s.events.map((e) => e.id)), new Set(ids));
    const released = { cs2: sec * 1000, deadlock: sec * 1000, valheim: sec * 1000, [rss]: sec * 1000, minecraft: Date.parse('2026-12-05T19:00:00Z') };
    for (const id of ids) {
      const row = w.rows('SELECT last_post, last_post_at FROM sources WHERE id = ?', id)[0];
      assert.ok(row.last_post, id);
      const p = JSON.parse(row.last_post);
      const u = w.rows('SELECT * FROM updates WHERE source_id = ? ORDER BY created_at DESC, id DESC LIMIT 1', id)[0];
      assert.deepEqual(p.embed, JSON.parse(u.embed), `${id}: the message exactly as it was posted`);
      assert.equal(p.key, u.ukey);
      assert.equal(p.title, u.title);
      assert.equal(row.last_post_at, released[id] ?? T0 + STEP, `${id}: the source's own time when it has one, else when PatchPing saw it`);
      assert.equal(p.how, released[id] ? 'released' : 'seen', id);
    }
  });
  test('when it dropped: Steam and feed posts and Minecraft give their time; a date in the future or none is not trusted', () => {
    const now = T0;
    assert.equal(releasedAt('steam', { date: now - 5000 }, now), now - 5000);
    assert.equal(releasedAt('rss', { date: 0 }, now), null);
    assert.equal(releasedAt('minecraft', { released: '2026-12-05T19:00:00+00:00' }, now), Date.parse('2026-12-05T19:00:00Z'));
    assert.equal(releasedAt('minecraft', { released: 'soon' }, now), null);
    assert.equal(releasedAt('steam', { date: now + 3 * 86400000 }, now), null);
    for (const k of ['fortnite', 'valorant', 'roblox', 'lol']) assert.equal(releasedAt(k, { date: now, version: '1' }, now), null, k);
  });
  test('the marker: title, a first "Dropped" field in Discord timestamps, the footer; the message itself unchanged', () => {
    const embed = { title: 'A', description: 'd', color: 1, fields: [{ name: 'x', value: 'y' }], footer: { text: 'f' }, timestamp: 'old', thumbnail: { url: 'https://i' } };
    const e = resentEmbed({ embed, how: 'released' }, T0);
    assert.equal(e.title, '\u{1f501} Re-sent · A');
    assert.deepEqual(e.fields[0], { name: '\u{1f501} Old update', value: `Dropped <t:${T0 / 1000}:F> (<t:${T0 / 1000}:R>)`, inline: false });
    assert.deepEqual(e.fields.slice(1), embed.fields);
    assert.deepEqual([e.description, e.color, e.thumbnail], [embed.description, embed.color, embed.thumbnail]);
    assert.equal(e.footer.text, 'Re-sent by an admin · not a new update');
    assert.equal(e.timestamp, new Date(T0).toISOString());
    assert.match(resentEmbed({ embed, how: 'seen' }, T0, { dm: true }).footer.text, /not a new update/);
    assert.match(droppedLine({ how: 'seen' }, T0), /when PatchPing first saw it/);
    assert.match(droppedLine({ how: 'before' }, T0), /^Dropped before <t:\d+:F> \(<t:\d+:R>\): it was already out/);
    const unknown = resentEmbed({ embed, how: 'seen' }, null);
    assert.equal(unknown.timestamp, undefined, 'no date: no timestamp (it would say "today")');
    assert.match(unknown.fields[0].value, /date unknown/);
    assert.equal(resentEmbed({ embed: { title: 'x'.repeat(300) }, how: 'seen' }, T0).title.length, 256);
  });
});

describe('/updates latest in a server', () => {
  test('every game that is on, each in its own update channel, marked as old, no ping, nothing announced as new', async () => {
    const w = await world();
    await setup(w);
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: FRIEND }); // someone following CS2 in DMs
    const before = truth(w), original = real(w, 'VALORANT')[0];
    w.discord.messages.length = 0;
    const r = await w.cmd('latest', []);
    assert.equal(r.json.type, 5);
    assert.equal(r.json.data.flags & 64, 64, 'the answer is private');
    const msgs = resent(w);
    assert.equal(msgs.length, 4);
    assert.equal(w.discord.messages.length, 4, 'nothing else was posted (no DM to anyone)');
    assert.deepEqual(msgs.map((m) => [titleOf(m).match(/Fortnite|VALORANT|CS2|Deadlock/)[0], m.channel]).sort(), [['CS2', CH2], ['Deadlock', CH1], ['Fortnite', CH1], ['VALORANT', CH1]]);
    for (const m of msgs) {
      const e = m.embeds[0];
      assert.match(e.fields[0].value, /^Dropped (before )?<t:\d+:F> \(<t:\d+:R>\)/);
      assert.equal(e.footer.text, 'Re-sent by an admin · not a new update');
      assert.equal(m.content, undefined, 'no ping');
      assert.deepEqual(m.allowed_mentions, { parse: [] });
    }
    // VALORANT: its kept message, exactly (plus the marker), dropped when PatchPing saw it
    const v = msgs.find((m) => /VALORANT/.test(m.embeds[0].title)).embeds[0];
    assert.deepEqual(v.fields.slice(1), original.embeds[0].fields);
    assert.equal(v.description, original.embeds[0].description);
    assert.equal(v.fields[0].value, `Dropped <t:${(T0 + STEP) / 1000}:F> (<t:${(T0 + STEP) / 1000}:R>) · when PatchPing first saw it`);
    // CS2: rebuilt from its source (Steam's own time), then kept
    const c = msgs.find((m) => /CS2/.test(m.embeds[0].title)).embeds[0];
    assert.match(c.fields[1].value, /Counter-Strike 2 Update/);
    assert.equal(c.fields[0].value, `Dropped <t:1795474927:F> (<t:1795474927:R>)`);
    const kept = w.rows("SELECT last_post, last_post_at FROM sources WHERE id = 'cs2'")[0];
    assert.equal(kept.last_post_at, 1795474927000);
    assert.equal(JSON.parse(kept.last_post).how, 'released');
    // Fortnite: no release time and never announced here: "dropped before" PatchPing followed it
    const f = msgs.find((m) => /Fortnite/.test(m.embeds[0].title)).embeds[0];
    assert.match(f.fields[0].value, /already out when PatchPing started following/);
    assert.match(f.description, /43\.11/);
    // the private answer
    const text = w.lastEdit().content;
    assert.match(text, /^✅ Re-sent 4 updates, marked as old: /);
    assert.match(text, /VALORANT \(dropped <t:\d+:R>\) → <#700000000000000002>/);
    assert.match(text, /CS2 \(dropped <t:1795474927:R>\) → <#700000000000000003>/);
    assert.match(text, /Nobody was pinged/);
    // nothing is new: state, seen, updates, deliveries untouched; the next run announces nothing
    assert.equal(truth(w), before);
    const n = w.discord.messages.length;
    const s = await w.cron(T0 + 2 * STEP);
    assert.equal(s.events.length, 0);
    assert.equal(w.discord.messages.length, n);
  });
  test('one game (game:), and where:here puts them all in this channel', async () => {
    const w = await world();
    await setup(w);
    w.discord.messages.length = 0;
    await w.cmd('latest', [opt('game', 'cs2')]);
    assert.deepEqual(resent(w).map((m) => m.channel), [CH2]);
    assert.match(w.lastEdit().content, /^✅ Re-sent 1 update to <#700000000000000003>, marked as old: CS2 \(dropped <t:\d+:R>\)\./);
    noCooldown(w);
    w.discord.messages.length = 0;
    await w.cmd('latest', [opt('where', 'here')], { channel: CH3, channelType: 5 });
    assert.equal(resent(w).length, 4);
    assert.ok(resent(w).every((m) => m.channel === CH3));
    assert.match(w.lastEdit().content, /posted here instead/);
    // a game that is off, or unknown
    noCooldown(w);
    assert.match((await w.cmd('latest', [opt('game', 'rust')])).json.data.content, /Rust\*\* is off in this server/);
    assert.match((await w.cmd('latest', [opt('game', 'nope')])).json.data.content, /Pick a game from the list/);
  });
  test('ping:True mentions exactly each game\'s role and the All role (when "ping All" is on); the default pings nobody', async () => {
    const w = await world();
    await setup(w);
    await w.post(w.payload({ sub: 'ping', options: [opt('game', 'cs2'), opt('role', ROLE, 8)], resolved: { roles: { [ROLE]: { id: ROLE, mentionable: true } } } }));
    w.db.db.exec(`INSERT INTO panels (guild_id, ping_all, all_role_id, created_at, updated_at) VALUES ('${G}', 1, '${ROLE_QUIET}', 1, 1)`);
    w.discord.messages.length = 0;
    await w.cmd('latest', []);
    assert.ok(resent(w).every((m) => m.content === undefined && m.allowed_mentions.parse?.length === 0), 'no ping by default');
    noCooldown(w);
    w.discord.messages.length = 0;
    await w.cmd('latest', [opt('ping', true, 5)]);
    const cs2 = resent(w).find((m) => /CS2/.test(m.embeds[0].title));
    assert.equal(cs2.content, `<@&${ROLE}> <@&${ROLE_QUIET}>`);
    assert.deepEqual(cs2.allowed_mentions, { roles: [ROLE, ROLE_QUIET] });
    for (const m of resent(w).filter((x) => x !== cs2)) { assert.equal(m.content, `<@&${ROLE_QUIET}>`); assert.deepEqual(m.allowed_mentions, { roles: [ROLE_QUIET] }); }
    assert.match(w.lastEdit().content, /Their ping roles were mentioned/);
    // "ping All" off: only the game's own role
    w.db.db.exec('UPDATE panels SET ping_all = 0');
    noCooldown(w);
    w.discord.messages.length = 0;
    await w.cmd('latest', [opt('ping', true, 5)]);
    assert.equal(resent(w).find((m) => /CS2/.test(m.embeds[0].title)).content, `<@&${ROLE}>`);
    assert.equal(resent(w).filter((m) => m.content).length, 1);
  });
  test('a game with nothing kept is rebuilt from its source once, then kept (the source is not read again)', async () => {
    const w = await world();
    await setup(w);
    assert.equal(w.rows("SELECT last_post FROM sources WHERE id = 'fortnite'")[0].last_post, null);
    await w.cmd('latest', [opt('game', 'fortnite')]);
    const p = JSON.parse(w.rows("SELECT last_post FROM sources WHERE id = 'fortnite'")[0].last_post);
    assert.equal(p.key, 'update:43.11');
    assert.equal(p.how, 'before');
    noCooldown(w);
    w.net.calls.length = 0;
    w.net.epic = { version: '99.99' }; // a read now would show this
    w.discord.messages.length = 0;
    await w.cmd('latest', [opt('game', 'fortnite')]);
    assert.equal(w.net.calls.length, 0, 'no web read: the kept message');
    assert.match(resent(w)[0].embeds[0].description, /43\.11/);
  });
  test('a source that can\'t be read, one with nothing yet, a missing channel: each said, the rest still sent', async () => {
    const w = await world();
    await ownerServer(w);
    await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock', 'rust']);
    await w.cron(T0);
    w.net.down.add('valorant-api.com');
    w.net.steam['252490'] = { appnews: { appid: 252490, newsitems: [], count: 0 } };
    const before = truth(w);
    await w.cmd('latest', []);
    const text = w.lastEdit().content;
    assert.match(text, /Re-sent 3 updates/);
    assert.match(text, /Couldn't read VALORANT right now/);
    assert.match(text, /No update seen yet for Rust\./);
    assert.equal(w.rows("SELECT last_post FROM sources WHERE id = 'valorant'")[0].last_post, null, 'nothing kept for it');
    assert.equal(truth(w), before, 'a failed read is not counted as a failure of the source either');
    // no update channel at all
    const w2 = await world();
    await w2.select('g:cat:0', ['lol']);
    w2.db.db.exec('UPDATE guilds SET channel_id = NULL');
    await w2.cmd('latest', []);
    assert.match(w2.lastEdit().content, /Nothing was re-sent\.\n⚠️ No update channel for League of Legends: pick one with `\/updates setup`/);
  });
  test('missing permissions in a channel: listed in the answer, not a crash; where:here checks this channel first', async () => {
    const w = await world();
    await setup(w);
    w.discord.refuse.set(CH2, 50013);
    w.discord.messages.length = 0;
    await w.cmd('latest', []);
    assert.equal(resent(w).length, 3);
    assert.match(w.lastEdit().content, /⚠️ Couldn't post CS2 in <#700000000000000003>: the bot is missing a permission there \(Send Messages \/ Embed Links\)\./);
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM failures")[0].n, 0, "a re-send doesn't fill the server's problems");
    noCooldown(w);
    const r = await w.cmd('latest', [opt('where', 'here')], { appPerms: String(1024) });
    assert.equal(r.json.type, 4);
    assert.match(r.json.data.content, /missing \*\*Send Messages\*\*, \*\*Embed Links\*\* here/);
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM cooldowns WHERE k LIKE 'latest:%'")[0].n, 0, 'refused before the wait starts');
  });
  test('one re-send a minute per server (the website too)', async () => {
    const w = await world();
    await setup(w);
    await w.cmd('latest', []);
    w.discord.messages.length = 0;
    const r = await w.cmd('latest', [opt('game', 'cs2')]);
    assert.equal(r.json.type, 4);
    assert.match(r.json.data.content, /One re-send a minute per server/);
    const t = await w.link('g', G);
    assert.equal((await w.api('/api/manage/latest', { token: t, method: 'POST', body: {} })).status, 429);
    assert.equal(resent(w).length, 0);
    const until = w.rows("SELECT until FROM cooldowns WHERE k = ?", 'latest:' + G)[0].until;
    assert.ok(until - Date.now() > 55000 && until - Date.now() <= LATEST.gap);
  });
  test("Discord's rate limits are waited out; what doesn't fit is named, never lost silently", async () => {
    const w = await world();
    await setup(w);
    const nap = LATEST.nap, naps = [];
    LATEST.nap = async (ms) => { naps.push(ms); };
    try {
      w.discord.limits.push({ retry_after: 3 });
      w.discord.messages.length = 0;
      await w.cmd('latest', []);
      assert.deepEqual(naps, [3000]);
      assert.equal(resent(w).length, 4);
      // longer than the time it may wait: named in the answer
      noCooldown(w);
      w.discord.limits.push({ retry_after: 40 });
      await w.cmd('latest', [opt('game', 'valorant')]);
      assert.match(w.lastEdit().content, /Nothing was re-sent\.[\s\S]*⏳ Not sent this time \(too many at once, or Discord asked to slow down\): VALORANT\. Run it again in a minute\./);
      // more web reads than allowed in one go
      noCooldown(w);
      w.db.db.exec('UPDATE sources SET last_post = NULL');
      const reads = LATEST.reads;
      LATEST.reads = 2;
      try { await w.cmd('latest', []); } finally { LATEST.reads = reads; }
      assert.match(w.lastEdit().content, /⏳ Not sent this time \(too many at once, or Discord asked to slow down\): Fortnite, Deadlock\./);
      assert.equal(resent(w).filter((m) => /VALORANT|CS2/.test(m.embeds[0].title)).length >= 2, true);
    } finally { LATEST.nap = nap; }
  });
  test('admins only: a member is refused and nothing is posted', async () => {
    const w = await world();
    await setup(w);
    w.discord.messages.length = 0;
    for (const options of [[], [opt('ping', true, 5)], [opt('where', 'here')]]) {
      const r = await w.cmd('latest', options, { user: MEMBER, perms: NOTHING });
      assert.match(r.json.data.content, /managed by this server's admins/);
    }
    assert.equal(w.discord.messages.length, 0);
    const r = await w.auto('latest', [{ type: 3, name: 'game', value: 'c', focused: true }], { user: MEMBER, perms: NOTHING });
    assert.deepEqual(r.json.data.choices, []);
    const a = await w.auto('latest', [{ type: 3, name: 'game', value: 'cs', focused: true }], { perms: MANAGE });
    assert.equal(a.json.data.choices[0].value, 'cs2', 'admins: the server games');
  });
});

describe('/updates latest in DMs', () => {
  test("the person's DM games, to their DMs, same marker, no ping; one a minute per person", async () => {
    const w = await world();
    await setup(w);
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: FRIEND });
    await w.cmd('dm', [opt('game', 'valorant')], { guild: null, user: FRIEND });
    const before = truth(w);
    w.discord.messages.length = 0;
    const r = await w.cmd('latest', [], { guild: null, user: FRIEND });
    assert.equal(r.json.type, 5);
    const msgs = resent(w);
    assert.equal(msgs.length, 2);
    assert.ok(msgs.every((m) => m.dmUser === FRIEND && m.content === undefined && m.embeds[0].footer.text === 'Re-sent because you asked · not a new update'));
    assert.match(w.lastEdit().content, /^✅ Re-sent 2 updates to your DMs, marked as old: /);
    assert.doesNotMatch(w.lastEdit().content, /ping/);
    const keepNow = w.rows('SELECT id FROM sources WHERE last_post IS NOT NULL ORDER BY id').map((x) => x.id);
    assert.ok(keepNow.includes('cs2'), 'CS2 rebuilt and kept');
    assert.equal(truth(w), before);
    // one a minute for them; someone else isn't held up
    assert.match((await w.cmd('latest', [], { guild: null, user: FRIEND })).json.data.content, /One re-send a minute/);
    await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER });
    w.discord.messages.length = 0;
    await w.cmd('latest', [opt('game', 'cs2')], { guild: null, user: MEMBER });
    assert.equal(resent(w).length, 1);
    assert.equal(resent(w)[0].dmUser, MEMBER);
  });
  test('no DM games yet; closed DMs; the autocomplete shows their DM games', async () => {
    const w = await world();
    assert.match((await w.cmd('latest', [], { guild: null, user: MEMBER })).json.data.content, /don't follow any game in your DMs yet/);
    await w.cmd('dm', [opt('game', 'lol')], { guild: null, user: MEMBER });
    assert.match((await w.cmd('latest', [opt('game', 'cs2')], { guild: null, user: MEMBER })).json.data.content, /don't get \*\*Counter-Strike 2\*\* in your DMs/);
    w.discord.closedDms.add(MEMBER);
    w.discord.messages.length = 0;
    await w.cmd('latest', [], { guild: null, user: MEMBER });
    assert.equal(resent(w).length, 0);
    assert.match(w.lastEdit().content, /Discord refused the DM: your DMs are closed/);
    const a = await w.auto('latest', [{ type: 3, name: 'game', value: 'leag', focused: true }], { guild: null, user: MEMBER });
    assert.equal(a.json.data.choices[0].value, 'lol');
    assert.match(a.json.data.choices[0].name, /on in your DMs/);
  });
});

describe('the dashboard: POST /api/manage/latest', () => {
  test('all games or one, no ping unless asked, the same rules; a structured answer for the page', async () => {
    const w = await world();
    await setup(w);
    const t = await w.link('g', G);
    w.discord.messages.length = 0;
    const r = await w.api('/api/manage/latest', { token: t, method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.sent.length, 4);
    assert.ok(r.json.sent.every((x) => x.id && x.name && x.channel && typeof x.at === 'number' && x.pinged === false));
    assert.deepEqual(r.json.sent.find((x) => x.id === 'cs2'), { id: 'cs2', name: 'CS2', channel: CH2, at: 1795474927000, how: 'released', pinged: false });
    assert.ok(resent(w).every((m) => m.allowed_mentions.parse?.length === 0));
    noCooldown(w);
    await w.post(w.payload({ sub: 'ping', options: [opt('game', 'cs2'), opt('role', ROLE, 8)], resolved: { roles: { [ROLE]: { id: ROLE, mentionable: true } } } }));
    w.discord.messages.length = 0;
    const one = await w.api('/api/manage/latest', { token: t, method: 'POST', body: { id: 'cs2', ping: true } });
    assert.equal(one.status, 200);
    assert.deepEqual(one.json.sent.map((x) => [x.id, x.pinged]), [['cs2', true]]);
    assert.equal(resent(w)[0].content, `<@&${ROLE}>`);
    noCooldown(w);
    assert.equal((await w.api('/api/manage/latest', { token: t, method: 'POST', body: { id: 'nope' } })).status, 404);
    const off = await w.api('/api/manage/latest', { token: t, method: 'POST', body: { id: 'rust' } });
    assert.equal(off.status, 400);
    assert.match(off.json.error, /^Rust is off in this server/);
    assert.equal((await w.api('/api/manage/latest', { token: t, method: 'POST', body: { id: 5 } })).status, 404);
    assert.equal((await w.api('/api/manage/latest', { method: 'POST', body: {} })).status, 401, 'needs the link');
    // a refused channel comes back in the answer
    noCooldown(w);
    w.discord.refuse.set(CH1, 50001);
    const bad = await w.api('/api/manage/latest', { token: t, method: 'POST', body: {} });
    assert.deepEqual(bad.json.sent.map((x) => x.id), ['cs2']);
    assert.equal(bad.json.failed.length, 3);
    assert.match(bad.json.failed[0].error, /can't see that channel/);
  });
  test('the page has the buttons: "Re-send latest" in each game\'s sheet, "Re-send all latest" with a ping switch', async () => {
    const { readFileSync } = await import('node:fs');
    const js = readFileSync(new URL('../public/js/manage.js', import.meta.url), 'utf8');
    assert.match(js, /Re-send all latest/);
    assert.match(js, /Re-send latest/);
    assert.match(js, /call\('\/latest'/);
    assert.match(js, /switchEl\(/);
  });
});
