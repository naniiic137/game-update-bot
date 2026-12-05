import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, CH1 } from './kit/world.js';

test('smoke: set up, first run seeds, a new Fortnite release is posted once', async () => {
  const w = await world();
  await ownerServer(w);
  assert.equal(w.discord.messages.length, 1); // the setup confirmation
  const t0 = Date.parse('2026-12-05T20:00:00Z');
  const s1 = await w.cron(t0);
  assert.equal(s1.events.length, 0);
  w.net.epic = { version: '43.20' };
  const s2 = await w.cron(t0 + 16 * 60000);
  assert.deepEqual(s2.events.map((e) => e.key), ['update:43.20']);
  const posted = w.discord.messages.filter((m) => m.embeds?.[0]?.title?.includes('Fortnite'));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].channel, CH1);
});
