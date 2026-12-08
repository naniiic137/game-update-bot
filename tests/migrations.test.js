// The D1 migrations, and the import of the old single-server setup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { FakeD1 } from './kit/fake-d1.js';
import { legacySql } from '../scripts/import-legacy.mjs';
import { world, G, CH1 } from './kit/world.js';

test('the migrations apply to an empty database, in order, and make every table', () => {
  const files = readdirSync(new URL('../migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.length >= 1 && files.every((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)));
  const db = new FakeD1().migrate();
  const tables = db.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  assert.deepEqual(tables, ['cooldowns', 'deliveries', 'dm_mutes', 'dm_prefs', 'dm_subs', 'dm_users', 'failures', 'guilds', 'made_items', 'panel_heal', 'panel_picks', 'panels', 'sources', 'subs', 'updates', 'web_sessions']);
  const idx = db.rows("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  for (const i of ['deliveries_due', 'subs_source', 'dm_subs_source', 'failures_guild']) assert.ok(idx.includes(i), i);
});

test('the database itself refuses duplicates (an update twice, a delivery twice, a subscription twice)', () => {
  const db = new FakeD1().migrate();
  db.db.exec("INSERT INTO updates (source_id, ukey, title, embed, created_at) VALUES ('cs2', 'n:1', 't', '{}', 1)");
  assert.throws(() => db.db.exec("INSERT INTO updates (source_id, ukey, title, embed, created_at) VALUES ('cs2', 'n:1', 't', '{}', 2)"), /UNIQUE/);
  db.db.exec("INSERT INTO deliveries (update_id, kind, target, created_at) VALUES (1, 'channel', '7', 1)");
  assert.throws(() => db.db.exec("INSERT INTO deliveries (update_id, kind, target, created_at) VALUES (1, 'channel', '7', 2)"), /UNIQUE/);
  db.db.exec("INSERT INTO subs (guild_id, source_id, created_at, updated_at) VALUES ('1', 'cs2', 1, 1)");
  assert.throws(() => db.db.exec("INSERT INTO subs (guild_id, source_id, created_at, updated_at) VALUES ('1', 'cs2', 1, 1)"), /UNIQUE|PRIMARY/);
});

// the old bot's version_data.json, as the state branch keeps it
const OLD_STATE = {
  fortnite: { version: '43.11', release: '43.11', cl: '60803671', build: '++Fortnite+Release-43.11-CL-60803671', motd_title: '', motd_body: '', seen_at: '2026-12-05T10:00:00+00:00' },
  valorant: { version: '13.11.00.6022148', release: '13.11', build_date: '2026-11-24T00:44:09Z', seen_at: '2026-11-24T02:00:00+00:00' },
  cs2: { version: '1849827110444052', title: 'Counter-Strike 2 Update', url: 'https://x.example/1', seen_at: '2026-11-23T00:00:00+00:00' },
  deadlock: { version: '1850000000000001', title: 'Minor Update - 11-30-2026', url: 'https://x.example/2', patchnotes: true, seen_at: '2026-11-30T00:00:00+00:00' },
};

test('import: the old server and channel become the first server, the 4 games on, nothing announced twice', async () => {
  const w = await world();
  w.db.db.exec(legacySql({ guild: G, channel: CH1, state: OLD_STATE }));
  assert.equal(w.rows('SELECT channel_id FROM guilds WHERE id = ?', G)[0].channel_id, CH1);
  assert.deepEqual(w.rows('SELECT source_id FROM subs WHERE enabled = 1 ORDER BY source_id').map((r) => r.source_id), ['cs2', 'deadlock', 'fortnite', 'valorant']);
  const fn = w.rows("SELECT * FROM sources WHERE id = 'fortnite'")[0];
  assert.equal(fn.primed, 1);
  assert.equal(JSON.parse(fn.state).cl, '60803671');
  assert.equal(JSON.parse(fn.state).seen_at, undefined);
  // the first run: the versions are the ones the old bot already posted → nothing to say
  const t = Date.now();
  const s = await w.cron(t);
  assert.equal(s.events.filter((e) => e.id !== 'deadlock').length, 0);
  // the next Fortnite release is announced once
  w.net.epic = { version: '43.20' };
  await w.cron(t + 16 * 60000);
  assert.equal(w.discord.messages.filter((m) => /Fortnite Update/.test(m.embeds?.[0]?.title || '')).length, 1);
  // running the import again changes nothing
  w.db.db.exec(legacySql({ guild: G, channel: CH1, state: OLD_STATE }));
  assert.equal(w.rows('SELECT COUNT(*) AS n FROM subs')[0].n, 4);
});

test('import: without the old state, the first run only saves', async () => {
  const w = await world();
  w.db.db.exec(legacySql({ guild: G, channel: CH1 }));
  const s = await w.cron(Date.now());
  assert.equal(s.events.length, 0);
  assert.ok(s.checked.every((c) => c.primed));
  assert.equal(w.discord.messages.length, 0);
});

test('import: the oldest Fortnite-only state format, and bad ids', () => {
  const sql = legacySql({ guild: G, channel: CH1, state: { version: '++Fortnite+Release-42.20-CL-58011042', cl: '58011042' } });
  assert.match(sql, /update:42\.20/);
  assert.throws(() => legacySql({ guild: 'abc', channel: CH1 }), /--guild/);
  assert.throws(() => legacySql({ guild: G, channel: "1'; DROP TABLE x" }), /--channel/);
  assert.doesNotMatch(sql, /BEGIN|COMMIT/, 'D1 refuses explicit transactions');
});
