// Moves the old single-server setup (GitHub Actions + check_update.py) into the Worker's database: the server and
// channel the old bot posted to become the first server, with Fortnite, VALORANT, CS2 and Deadlock turned on.
// With --state (the old bot's version_data.json from the `state` branch) the four games start from the versions the
// old bot already announced, so nothing is announced twice. Without it the Worker's first run only saves the current
// versions (no messages). Prints SQL; nothing is sent anywhere.
//
//   git show origin/state:version_data.json > version_data.json      (optional)
//   node scripts/import-legacy.mjs --guild <server id> --channel <channel id> --state version_data.json > import.sql
//   npx wrangler d1 execute game-update-bot --remote --file import.sql
//
// The ids are not secrets, but they are yours: import.sql and version_data.json are git-ignored.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { BY_ID, BUILTIN } from '../src/catalog.js';
import { fortniteReleaseOf } from '../src/sources.js';

const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const NOW = "CAST(strftime('%s','now') AS INTEGER) * 1000";

export function legacySql({ guild, channel, state = null }) {
  if (!/^\d{15,25}$/.test(String(guild || ''))) throw new Error('--guild must be a Discord server id (digits)');
  if (!/^\d{15,25}$/.test(String(channel || ''))) throw new Error('--channel must be a Discord channel id (digits)');
  if (state && 'version' in state) state = { fortnite: state }; // the oldest format: Fortnite only (check_update.py load_state)
  // (no BEGIN / COMMIT: D1 runs a file as one batch and refuses explicit transactions)
  const out = ['-- Game Update Bot: the old single-server setup, imported'];
  out.push(`INSERT OR IGNORE INTO guilds (id, channel_id, created_at, updated_at) VALUES (${q(guild)}, ${q(channel)}, ${NOW}, ${NOW});`);
  out.push(`UPDATE guilds SET channel_id = ${q(channel)}, removed_at = NULL WHERE id = ${q(guild)};`);
  for (const id of BUILTIN) {
    const g = BY_ID.get(id), old = state?.[id];
    if (old && old.version != null) {
      const { seen_at, kind, ...st } = old; // eslint-disable-line no-unused-vars
      const v = String(st.version);
      const key = id === 'fortnite' ? 'update:' + fortniteReleaseOf(v) : id === 'valorant' ? 'v:' + v : 'n:' + v;
      out.push(`INSERT INTO sources (id, kind, name, config, state, seen, primed, next_check, last_check, created_at) VALUES (${q(id)}, ${q(g.kind)}, ${q(g.name)}, ${q(JSON.stringify(g.cfg))}, ${q(JSON.stringify(st))}, ${q(JSON.stringify([key]))}, 1, 0, ${NOW}, ${NOW})`
        + ` ON CONFLICT (id) DO UPDATE SET state = excluded.state, seen = excluded.seen, primed = 1, last_check = excluded.last_check;`);
    } else {
      out.push(`INSERT OR IGNORE INTO sources (id, kind, name, config, created_at) VALUES (${q(id)}, ${q(g.kind)}, ${q(g.name)}, ${q(JSON.stringify(g.cfg))}, ${NOW});`);
    }
    out.push(`INSERT INTO subs (guild_id, source_id, enabled, created_at, updated_at) VALUES (${q(guild)}, ${q(id)}, 1, ${NOW}, ${NOW}) ON CONFLICT (guild_id, source_id) DO UPDATE SET enabled = 1;`);
  }
  return out.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
  try {
    const file = arg('state');
    const state = file ? JSON.parse(readFileSync(file, 'utf8')) : null;
    process.stdout.write(legacySql({ guild: arg('guild'), channel: arg('channel'), state }));
  } catch (e) {
    console.error('import-legacy:', e.message);
    console.error('usage: node scripts/import-legacy.mjs --guild <server id> --channel <channel id> [--state version_data.json] > import.sql');
    process.exitCode = 1;
  }
}
