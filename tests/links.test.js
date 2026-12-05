// Magic links: signed, short-lived, for one server or one person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLink, readLink, LINK_MINUTES } from '../src/links.js';
import { world, ownerServer, G, G2, OWNER, MEMBER } from './kit/world.js';

const SECRET = 'a-test-secret-that-is-long-enough-123456';

test('a link reads back as what it was made for', async () => {
  const t = await makeLink(SECRET, { kind: 'g', id: G, by: OWNER, gen: 2 }, 1_000_000);
  const r = await readLink(SECRET, t, 1_000_000 + 60_000);
  assert.deepEqual({ ok: r.ok, kind: r.kind, id: r.id, by: r.by, gen: r.gen }, { ok: true, kind: 'g', id: G, by: OWNER, gen: 2 });
  assert.equal(r.exp, 1_000_000 + LINK_MINUTES * 60_000);
});

test('an expired link is refused', async () => {
  const t = await makeLink(SECRET, { kind: 'u', id: OWNER }, 1_000_000);
  assert.deepEqual(await readLink(SECRET, t, 1_000_000 + LINK_MINUTES * 60_000), { ok: false, why: 'expired' });
});

test('a changed link, a link signed with another secret, or rubbish is refused', async () => {
  const t = await makeLink(SECRET, { kind: 'g', id: G }, Date.now());
  const [v, body, sig] = t.split('.');
  // the same payload claiming another server
  const forged = JSON.parse(Buffer.from(body, 'base64url').toString());
  forged.id = G2;
  const swapped = `${v}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`;
  assert.equal((await readLink(SECRET, swapped)).why, 'bad');
  assert.equal((await readLink(SECRET, t.slice(0, -2) + (t.endsWith('AA') ? 'BB' : 'AA'))).why, 'bad');
  assert.equal((await readLink('another-secret-that-is-long-enough-xxxxx', t)).why, 'bad');
  for (const x of ['', 'v1.x.y', 'hello', null, t + '.extra']) assert.equal((await readLink(SECRET, x)).ok, false);
});

test('a missing or short secret is never used', async () => {
  await assert.rejects(() => makeLink('short', { kind: 'g', id: G }));
  await assert.rejects(() => makeLink(undefined, { kind: 'g', id: G }));
  await assert.rejects(() => makeLink(SECRET, { kind: 'x', id: G }));
});

test('the website only opens the server or person of the link', async () => {
  const w = await world();
  await ownerServer(w);
  await w.cmd('setup', [], { guild: G2, channel: '710000000000000001' });
  const g1 = await w.link('g', G), g2 = await w.link('g', G2), u = await w.link('u', MEMBER);
  assert.equal((await w.api('/api/manage', { token: g1 })).json.guild.id, G);
  assert.equal((await w.api('/api/manage', { token: g2 })).json.guild.id, G2);
  // a person's link is not a server link, and the other way round
  assert.equal((await w.api('/api/manage', { token: u })).status, 403);
  assert.equal((await w.api('/api/me', { token: g1 })).status, 403);
  // no token, an expired one
  assert.equal((await w.api('/api/manage')).status, 401);
  const old = await w.link('g', G, { now: Date.now() - 31 * 60000 });
  const r = await w.api('/api/manage', { token: old });
  assert.equal(r.status, 401);
  assert.match(r.json.error, /expired/);
  // a server link can't change another server's settings: there is no server id to pass, only the link's own
  const before = w.rows('SELECT * FROM subs WHERE guild_id = ?', G2).length;
  await w.api('/api/manage/game', { token: g1, method: 'POST', body: { id: 'rust', enabled: true, guild: G2 } });
  assert.equal(w.rows('SELECT * FROM subs WHERE guild_id = ?', G2).length, before);
  assert.equal(w.rows("SELECT enabled FROM subs WHERE guild_id = ? AND source_id = 'rust'", G)[0].enabled, 1);
});

test('/updates web revoke:true cancels the older links of that server only', async () => {
  const w = await world();
  await ownerServer(w);
  await w.cmd('setup', [], { guild: G2, channel: '710000000000000001' });
  const old = await w.link('g', G), other = await w.link('g', G2);
  const r = await w.cmd('web', [{ type: 5, name: 'revoke', value: true }]);
  assert.match(r.json.data.content, /Older links/);
  assert.equal((await w.api('/api/manage', { token: old })).status, 401);
  assert.equal((await w.api('/api/manage', { token: other })).status, 200);
  const fresh = new URL(r.json.data.components[0].components[0].url).hash.slice(3);
  assert.equal((await w.api('/api/manage', { token: fresh })).status, 200);
});
