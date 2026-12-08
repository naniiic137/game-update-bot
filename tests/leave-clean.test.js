// Leaving cleans up (08/12, the owner: "when PatchPing leaves a server, it should delete the channels and roles it
// created, and then leave, so nothing of it is left in the server"). Only what PatchPing made is deleted; refusals and
// 429s leave that item and still leave; the confirms list it first; the database forgets what is gone.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { world, ownerServer, G, OWNER, CH1, ROLE, MANAGE } from './kit/world.js';
import { FakeD1 } from './kit/fake-d1.js';
import { madePlan, cleanUp } from '../src/cleanup.js';
import { makeDiscord } from '../src/discord.js';

const opt = (name, value, type = 3) => ({ type, name, value });
const press = (w, custom_id) => w.post({ ...w.payload({ type: 3, custom_id, user: OWNER, perms: MANAGE, message: { id: '990000000000000001', flags: 64, components: [] } }), data: { custom_id, component_type: 2 } });
const roleNames = (w) => w.discord.guilds[G].roles.map((r) => r.name);
const chanIds = (w) => w.discord.guilds[G].channels.map((c) => c.id);
const madeCh = (w) => w.rows('SELECT made_channel_id FROM panels WHERE guild_id = ?', G)[0].made_channel_id;

// a server where PatchPing made a #game-updates channel and roles for three games + the All role; the staff gave
// Fortnite their own "Fortnite fans" role, and a "Deadlock updates" role of theirs was there first (PatchPing reused it)
async function setUp({ create = true } = {}) {
  const w = await world();
  w.discord.guilds[G].roles.push({ id: '600000000000000077', name: 'Deadlock updates', position: 1, mentionable: true, permissions: '0' });
  if (create) await w.cmd('setup', [opt('create', true, 5)]); else await w.cmd('setup', []);
  await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock']);
  await w.post(w.payload({ sub: 'ping', options: [opt('game', 'fortnite'), opt('role', ROLE, 8)], resolved: { roles: { [ROLE]: { id: ROLE, mentionable: true } } } }));
  await w.cmd('panel', []);
  return w;
}

describe('what PatchPing made is recorded, and only that', () => {
  test('the made channel and the roles it created are recorded; a staff role and a reused role are not', async () => {
    const w = await setUp();
    const plan = await madePlan(w.env, G);
    assert.deepEqual(plan.channels.map((c) => c.name), ['game-updates']);
    assert.deepEqual(plan.roles.map((r) => r.name).sort(), ['All game updates', 'CS2 updates', 'VALORANT updates']);
    assert.equal(plan.unsure, 2, '"Fortnite fans" (the staff\'s) and "Deadlock updates" (reused): not sure PatchPing made them');
    assert.equal(plan.picker, null, 'the picker sits in the made channel: deleted with it');
  });
});

describe('/updates leave: the confirm lists it, the press deletes it, then leaves', () => {
  test('created items go, staff-made ones stay; the database forgets the deleted ids; the settings are kept', async () => {
    const w = await setUp();
    const made = madeCh(w);
    const r = await w.cmd('leave', []);
    assert.match(r.json.data.content, /deletes 1 channel and 3 roles PatchPing made\*\*/);
    assert.match(r.json.data.content, /2 roles it uses but can't be sure it made stay/);
    assert.match(r.json.data.content, /make new ones/);
    assert.deepEqual(w.discord.deleted, [], 'nothing before the press');
    await press(w, `lv:yes:${G}`);
    assert.deepEqual(w.discord.left, [G]);
    assert.ok(!chanIds(w).includes(made));
    assert.ok(chanIds(w).includes(CH1), 'the staff channels stay');
    for (const n of ['All game updates', 'CS2 updates', 'VALORANT updates']) assert.ok(!roleNames(w).includes(n), n);
    for (const n of ['Fortnite fans', 'Deadlock updates']) assert.ok(roleNames(w).includes(n), n + ' stays');
    assert.ok(w.discord.deleted.every((d) => /PatchPing is leaving/.test(decodeURIComponent(d.reason || ''))), 'the audit log says why');
    const leftAt = w.discord.calls.findIndex((c) => c.method === 'DELETE' && c.path === `/users/@me/guilds/${G}`);
    assert.ok(w.discord.calls.findIndex((c) => c.method === 'DELETE' && c.path.startsWith('/guilds/') && c.path.includes('/roles/')) < leftAt, 'deleted first, then left');
    const text = w.lastEdit().content;
    assert.match(text, /Deleted 1 channel, 3 roles/);
    assert.match(text, /can't be sure it made \(kept\): @Fortnite fans, @Deadlock updates/);
    // the database
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM made_items WHERE guild_id = ?', G)[0].n, 0);
    assert.equal(w.rows('SELECT channel_id FROM guilds WHERE id = ?', G)[0].channel_id, null);
    const subs = Object.fromEntries(w.rows('SELECT source_id, role_id, enabled FROM subs WHERE guild_id = ?', G).map((s) => [s.source_id, s]));
    assert.equal(subs.fortnite.role_id, ROLE, 'the staff\'s role is kept in the settings');
    assert.equal(subs.deadlock.role_id, '600000000000000077');
    assert.equal(subs.cs2.role_id, null); assert.equal(subs.valorant.role_id, null);
    assert.equal(subs.cs2.enabled, 1, 'games kept 30 days');
    const p = w.rows('SELECT all_role_id, made_channel_id, message_id FROM panels WHERE guild_id = ?', G)[0];
    assert.deepEqual([p.all_role_id, p.made_channel_id, p.message_id], [null, null, null]);
  });
  test('the picker message in a channel that stays is deleted; the channel is not', async () => {
    const w = await setUp({ create: false });
    const plan = await madePlan(w.env, G);
    assert.equal(plan.channels.length, 0);
    assert.ok(plan.picker);
    assert.match((await w.cmd('leave', [])).json.data.content, /3 roles PatchPing made, and the game picker message/);
    await press(w, `lv:yes:${G}`);
    assert.ok(w.discord.messages.find((m) => m.id === plan.picker.message).deleted);
    assert.ok(chanIds(w).includes(CH1), 'the staff update channel stays');
  });
  test('Discord refuses (Manage Roles / a role above PatchPing\'s): those stay and are named; PatchPing still leaves', async () => {
    const w = await setUp();
    w.discord.noPerms.add('deleteRoles');
    const made = madeCh(w);
    await w.cmd('leave', []);
    await press(w, `lv:yes:${G}`);
    assert.deepEqual(w.discord.left, [G], 'it still leaves');
    assert.ok(!chanIds(w).includes(made), 'the channel went');
    const text = w.lastEdit().content;
    assert.match(text, /Left behind \(delete by hand\): .*@CS2 updates \(PatchPing is missing Manage Roles, or the role is above PatchPing's own role\)/);
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM made_items WHERE guild_id = ? AND kind = 'role'", G)[0].n, 3, 'what is still there stays recorded');
  });
  test('missing Manage Channels: the channel stays and is named', async () => {
    const w = await setUp();
    w.discord.noPerms.add('deleteChannels');
    await w.cmd('leave', []);
    await press(w, `lv:yes:${G}`);
    assert.match(w.lastEdit().content, /#game-updates \(PatchPing is missing Manage Channels\)/);
    assert.deepEqual(w.discord.left, [G]);
  });
  test('a 429 is waited out and tried again; a deleted-by-hand item counts as done', async () => {
    const w = await setUp();
    const cs2 = w.discord.guilds[G].roles.find((r) => r.name === 'CS2 updates');
    w.discord.guilds[G].roles = w.discord.guilds[G].roles.filter((r) => r !== cs2); // deleted by hand already
    w.discord.limits.push({ kind: 'delete', retry_after: 2 }, { kind: 'delete', retry_after: 2 });
    const naps = [];
    const c = await cleanUp(w.env, makeDiscord(w.env), G, { nap: async (ms) => { naps.push(ms); } });
    assert.equal(naps.length, 2, 'two waits');
    assert.deepEqual(c.left, []);
    assert.equal(c.deleted.channels.length, 1);
    assert.equal(c.deleted.roles.length, 2, 'the two still there');
    assert.equal(w.rows("SELECT COUNT(*) AS n FROM made_items WHERE guild_id = ?", G)[0].n, 0);
  });
});

describe('Discord\'s limits: never more than 50 requests in one go; what is deleted is always forgotten', () => {
  test('30 roles and a 429 on every other call: each Leave stays under 50 requests, stops with "press Leave again" (not left yet), the next one carries on, the last one leaves', async () => {
    const w = await setUp();
    const t = await w.link('g', G);
    for (let n = 0; n < 30; n++) {
      const id = String(650000000000000000n + BigInt(n));
      w.discord.guilds[G].roles.push({ id, name: `Extra ${n} updates`, position: 1, mentionable: true, permissions: '0' });
      w.db.db.prepare("INSERT INTO made_items (guild_id, item_id, kind, name, created_at) VALUES (?, ?, 'role', ?, 1)").run(G, id, `Extra ${n} updates`);
    }
    const total = () => w.rows('SELECT COUNT(*) AS n FROM made_items WHERE guild_id = ?', G)[0].n;
    assert.equal(total(), 34);
    let rounds = 0, r;
    w.discord.flip429 = 'delete'; // every other delete call answers 429
    do {
      w.db.db.exec("DELETE FROM cooldowns WHERE k LIKE 'danger:%'");
      const before = w.discord.calls.length, left = total();
      r = await w.api('/api/manage/leave', { token: t, method: 'POST', body: { confirm: true } });
      const used = w.discord.calls.length - before;
      assert.ok(used <= 50, `round ${rounds + 1}: ${used} requests`);
      assert.ok(total() < left, 'every round deletes some, and the database forgets them');
      if (r.status === 409) { assert.equal(r.json.code, 'more'); assert.match(r.json.error, /press Leave again/i); assert.deepEqual(w.discord.left, [], 'not left while things remain'); }
    } while (r.status === 409 && ++rounds < 6);
    assert.equal(r.status, 200, r.text);
    assert.ok(rounds >= 1, 'it took more than one go');
    assert.deepEqual(w.discord.left, [G]);
    assert.equal(total(), 0);
    assert.ok(!roleNames(w).some((n) => /^Extra /.test(n)));
  });
  test('a throw half way (the database fails during the clean-up): what was deleted is still forgotten', async () => {
    const w = await setUp();
    const real = w.env.DB.prepare.bind(w.env.DB);
    let broke = false;
    w.env.DB.prepare = (sql) => { if (/UNION SELECT all_role_id/.test(sql)) { broke = true; throw new Error('D1 is down'); } return real(sql); };
    await assert.rejects(cleanUp(w.env, makeDiscord(w.env), G), /D1 is down/);
    w.env.DB.prepare = real;
    assert.ok(broke);
    assert.equal(w.rows('SELECT COUNT(*) AS n FROM made_items WHERE guild_id = ?', G)[0].n, 0, 'deleted in Discord = forgotten here');
  });
  test('the channel list can\'t be read: no channel is deleted blind, they are named as left behind', async () => {
    const w = await setUp();
    w.discord.failList.add('channels');
    const c = await cleanUp(w.env, makeDiscord(w.env), G, { nap: async () => {} });
    assert.equal(c.deleted.channels.length, 0);
    assert.ok(!w.discord.deleted.some((d) => d.kind === 'channel'));
    assert.match(c.left.find((x) => x.kind === 'channel').why, /couldn't read the server's channels/);
    assert.equal(c.deleted.roles.length, 3, 'the roles still go');
  });
  test('code deployed before migration 0010: making a channel still works (not recorded, logged)', async () => {
    const w = await world();
    w.db.db.exec('DROP TABLE made_items');
    const errors = []; const was = console.error; console.error = (...a) => errors.push(a.join(' '));
    try { await w.cmd('setup', [opt('create', true, 5)]); } finally { console.error = was; }
    assert.ok(w.rows('SELECT made_channel_id FROM panels WHERE guild_id = ?', G)[0].made_channel_id, 'the channel was made');
    assert.ok(errors.some((e) => /apply migration 0010/.test(e)));
  });
});

describe('the website shows the same list before leaving', () => {
  test('dashboard: { preview: true } lists it and changes nothing; the leave answer says what was deleted', async () => {
    const w = await setUp();
    const t = await w.link('g', G);
    const pv = await w.api('/api/manage/leave', { token: t, method: 'POST', body: { preview: true } });
    assert.equal(pv.status, 200);
    assert.deepEqual(pv.json.plan, { channels: ['game-updates'], roles: 3, picker: false, unsure: 2 });
    assert.match(pv.json.text, /deletes 1 channel and 3 roles PatchPing made/);
    assert.deepEqual(w.discord.deleted, []); assert.deepEqual(w.discord.left, []);
    const r = await w.api('/api/manage/leave', { token: t, method: 'POST', body: { confirm: true } });
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.text, /Deleted 1 channel, 3 roles/);
  });
  test('Your servers: the same preview for a server you manage', async () => {
    const w = await setUp();
    w.env.DISCORD_CLIENT_SECRET = 'pretend-client-secret';
    const login = await w.api('/auth/login');
    const state = new URL(login.headers.get('location')).searchParams.get('state');
    w.discord.oauthCodes.c1 = OWNER;
    const get = (r, n) => r.headers.getSetCookie().find((c) => c.startsWith(n + '=')).split(';')[0];
    const back = await w.api(`/auth/callback?code=c1&state=${state}`, { headers: { cookie: get(login, 'pp_oauth') } });
    const r = await w.api('/api/session/leave', { method: 'POST', body: { guild: G, preview: true }, headers: { cookie: get(back, 'pp_session') } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.plan.roles, 3);
    assert.deepEqual(w.discord.left, []);
  });
});

test('migration 0010: the channels recorded before (made_channel_id, picker_channel_id) become made items; nothing else changes', () => {
  const dir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const at = files.indexOf('0010_made_items.sql');
  assert.ok(at > 0);
  const db = new FakeD1();
  for (const f of files.slice(0, at)) db.db.exec(readFileSync(new URL(f, dir), 'utf8'));
  db.db.exec(`INSERT INTO panels (guild_id, channel_id, made_channel_id, picker_channel_id, all_role_id, created_at, updated_at) VALUES ('${G}', '${CH1}', '700000000000000050', '700000000000000051', '600000000000000050', 1, 5)`);
  db.db.exec(readFileSync(new URL('0010_made_items.sql', dir), 'utf8'));
  assert.deepEqual(db.rows('SELECT item_id, kind FROM made_items ORDER BY item_id').map((r) => [r.item_id, r.kind]), [['700000000000000050', 'channel'], ['700000000000000051', 'channel']]);
  assert.equal(db.rows('SELECT all_role_id FROM panels')[0].all_role_id, '600000000000000050', 'untouched (roles before 08/12 were not recorded: kept)');
});
