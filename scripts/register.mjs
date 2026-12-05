// Registers /updates with Discord and, with a URL, points Discord's interactions endpoint at the Worker.
// Reads DISCORD_TOKEN and APP_ID from SECRETS.txt (git-ignored, lines like NAME=value). Prints no key.
//   node scripts/register.mjs                                   commands only
//   node scripts/register.mjs https://game-update-bot.<you>.workers.dev   commands + interactions endpoint
import { readFileSync } from 'node:fs';
import { COMMANDS } from '../src/commands.js';

let text;
try { text = readFileSync(new URL('../SECRETS.txt', import.meta.url), 'utf8'); } catch { console.error('SECRETS.txt is missing (see README: Self-hosting).'); process.exit(1); }
const s = Object.fromEntries(text.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
if (!s.DISCORD_TOKEN || !/^\d{15,25}$/.test(s.APP_ID || '')) { console.error('SECRETS.txt needs DISCORD_TOKEN and APP_ID.'); process.exit(1); }
const base = process.argv[2];
const h = { authorization: 'Bot ' + s.DISCORD_TOKEN, 'content-type': 'application/json', 'user-agent': 'DiscordBot (https://github.com/naniiic137/game-update-bot, 4.0)' };

const r = await fetch(`https://discord.com/api/v10/applications/${s.APP_ID}/commands`, { method: 'PUT', headers: h, body: JSON.stringify(COMMANDS) });
const out = await r.json().catch(() => ({}));
console.log('commands:', r.status, Array.isArray(out) ? out.map((c) => '/' + c.name).join(' ') : '');
// 05/12: /updates is hidden in servers for members without Manage Server (default_member_permissions), and
// /updates test has game, ping and where:dm. 05/12: /updates panel + picks, and /games for everyone (no default_member_permissions).
// Discord echoes what it saved: show it, so a mismatch is seen right away.
if (Array.isArray(out)) for (const c of out) {
  const test = (c.options || []).find((o) => o.name === 'test');
  console.log(`  /${c.name}: default_member_permissions=${c.default_member_permissions ?? 'none'} (want ${COMMANDS.find((x) => x.name === c.name)?.default_member_permissions ?? 'none'}), contexts=${JSON.stringify(c.contexts)}, subcommands: ${(c.options || []).map((o) => o.name).join(', ') || 'none'}${test ? `, test options: ${(test.options || []).map((o) => o.name).join(', ')}` : ''}`);
}
if (!r.ok) { console.log('Discord refused:', out.message || '', JSON.stringify(out.errors || {}).slice(0, 2000)); process.exitCode = 1; }
if (base) {
  const a = await fetch('https://discord.com/api/v10/applications/@me', { method: 'PATCH', headers: h, body: JSON.stringify({
    interactions_endpoint_url: base.replace(/\/$/, '') + '/interactions',
    description: 'Game update alerts for any server: Fortnite, VALORANT, CS2, Deadlock, Steam games and RSS feeds. /updates setup to start.',
  }) });
  const j = await a.json().catch(() => ({}));
  console.log('endpoint:', a.status, j.interactions_endpoint_url || j.message || '');
  if (!a.ok) process.exitCode = 1;
}
