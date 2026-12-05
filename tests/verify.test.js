// Discord's Ed25519 signature check on /interactions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, SITE } from './kit/world.js';
import worker from '../src/worker.js';

test('a signed PING gets a PONG', async () => {
  const w = await world();
  const r = await w.post({ type: 1 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { type: 1 });
});

test('a bad signature, a missing one, a changed body or an old timestamp get a 401', async () => {
  const w = await world();
  assert.equal((await w.post({ type: 1 }, { badSig: true })).status, 401);
  assert.equal((await w.post({ type: 1 }, { sign: false })).status, 401);
  assert.equal((await w.post({ type: 1 }, { timestamp: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  // signed for one body, another body sent
  const ts = String(Math.floor(Date.now() / 1000)), good = JSON.stringify({ type: 1 }), bad = JSON.stringify({ type: 2 });
  const sig = [...new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, w.keys.privateKey, new TextEncoder().encode(ts + good)))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const r = await worker.fetch(new Request(SITE + '/interactions', { method: 'POST', headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts }, body: bad }), w.env, w.ctx);
  assert.equal(r.status, 401);
  // a key that isn't the bot's
  const other = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const sig2 = [...new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, other.privateKey, new TextEncoder().encode(ts + good)))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const r2 = await worker.fetch(new Request(SITE + '/interactions', { method: 'POST', headers: { 'x-signature-ed25519': sig2, 'x-signature-timestamp': ts }, body: good }), w.env, w.ctx);
  assert.equal(r2.status, 401);
  assert.equal(w.discord.calls.length, 0, 'nothing reached Discord');
});

test('only POST is accepted on /interactions', async () => {
  const w = await world();
  const r = await worker.fetch(new Request(SITE + '/interactions'), w.env, w.ctx);
  assert.equal(r.status, 405);
});
