// The database (D1): servers, games, subscriptions, DMs, the failure log. Shared by the commands and the website.
import { CATALOG, BY_ID, BY_APPID, STEAM_PATCH_TITLE, ICON, ART, sourceLine } from './catalog.js';
import { KINDS, steamApp, steamSearch, parseFeed, SourceError } from './sources.js';
import { parse, clip, safeUrl, sha256hex, MINUTE } from './util.js';
import { unmuteStmt, viaServerOff } from './dm.js';

export const LIMITS = { customPerServer: 25, every: 15 * MINUTE, failuresShown: 10, seenKept: 60 };

// ---- servers
export const getGuild = (env, gid) => env.DB.prepare('SELECT * FROM guilds WHERE id = ?1').bind(gid).first();
// any command from the server proves the bot is there: a row is made, and a "removed" mark is lifted
export async function ensureGuild(env, gid, channel = null, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO guilds (id, channel_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)').bind(gid, channel, now),
    env.DB.prepare('UPDATE guilds SET removed_at = NULL, left_by = NULL, fail_streak = 0, channel_id = COALESCE(channel_id, ?2), updated_at = ?3 WHERE id = ?1 AND (removed_at IS NOT NULL OR channel_id IS NULL)').bind(gid, channel, now),
  ]);
  return getGuild(env, gid);
}
export const setGuildChannel = (env, gid, channel, now = Date.now()) => env.DB.prepare('UPDATE guilds SET channel_id = ?2, fail_streak = 0, updated_at = ?3 WHERE id = ?1').bind(gid, channel, now).run();

// ---- games (sources)
export const getSource = (env, id) => env.DB.prepare('SELECT * FROM sources WHERE id = ?1').bind(id).first();
export const catalogRow = (g, now) => ({ id: g.id, kind: g.kind, name: g.name, config: JSON.stringify(g.cfg || {}) });
export async function ensureCatalogSource(env, id, now = Date.now()) {
  const g = BY_ID.get(id); if (!g) return null;
  await env.DB.prepare('INSERT OR IGNORE INTO sources (id, kind, name, config, created_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(g.id, g.kind, g.name, JSON.stringify(g.cfg || {}), now).run();
  return getSource(env, id);
}
const ensureCatalogStmt = (env, g, now) => env.DB.prepare('INSERT OR IGNORE INTO sources (id, kind, name, config, created_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(g.id, g.kind, g.name, JSON.stringify(g.cfg || {}), now);
export const isCatalog = (id) => BY_ID.has(id);

const view = (g, extra = {}) => ({ id: g.id, name: g.name, short: g.short || null, kind: g.kind, about: g.about || '', source: sourceLine(g.kind, g.cfg), color: g.color ?? null, builtin: !!g.builtin, icon: ICON(g.id), art: ART(g.id), ...extra });
export const catalogView = () => CATALOG.map((g) => view(g, { group: g.builtin ? 'Built-in' : 'Popular' }));
// a game a server added: Steam games get Steam's store image through the site (/api/img/steam/<appid>)
function ownView(r, extra) {
  const c = parse(r.config, {});
  const steamArt = r.kind === 'steam' && Number.isInteger(c.appid) ? `/api/img/steam/${c.appid}` : null;
  return { id: r.source_id, name: r.name, short: null, kind: r.kind, about: describe(r), source: sourceLine(r.kind, c), color: null, builtin: false, icon: null, art: steamArt, group: 'own', ...extra };
}

function describe(row) {
  const c = parse(row.config, {});
  if (row.kind === 'steam') return `Steam app ${c.appid}: ${c.match === 'any' ? 'all official news' : 'patch notes and updates'}`;
  if (row.kind === 'rss') return `RSS/Atom feed: ${c.url}${c.match ? ` (titles with "${c.match}")` : ''}`;
  return row.kind;
}

// every game a server can turn on: the catalogue + the ones it added. → [{ id, name, group: 'cat' | 'own', enabled, channel, role, ... }]
export async function serverGames(env, gid) {
  const subs = (await env.DB.prepare('SELECT s.source_id, s.enabled, s.channel_id, s.role_id, s.emoji, s.on_panel, o.name, o.kind, o.config, o.last_change, o.last_error, o.fails FROM subs s LEFT JOIN sources o ON o.id = s.source_id WHERE s.guild_id = ?1').bind(gid).all()).results || [];
  const by = new Map(subs.map((r) => [r.source_id, r]));
  const sub = (r) => ({ enabled: !!r?.enabled, channel: r?.channel_id || null, role: r?.role_id || null, emoji: r?.emoji || null, onPanel: r ? r.on_panel !== 0 : true, lastChange: r?.last_change || null, problem: r && r.fails >= 3 ? r.last_error : null });
  const out = CATALOG.map((g) => view(g, { group: 'cat', ...sub(by.get(g.id)) }));
  for (const r of subs) if (!BY_ID.has(r.source_id) && r.name) out.push(ownView(r, sub(r)));
  return out;
}

// change one subscription: { enabled?, channel? (null = the server's channel), role? (null = no ping) }
export async function setSub(env, gid, sid, patch, now = Date.now()) {
  if (BY_ID.has(sid)) await ensureCatalogSource(env, sid, now);
  const cur = await env.DB.prepare('SELECT * FROM subs WHERE guild_id = ?1 AND source_id = ?2').bind(gid, sid).first();
  const enabled = 'enabled' in patch ? (patch.enabled ? 1 : 0) : cur ? cur.enabled : 1;
  const channel = 'channel' in patch ? patch.channel || null : cur?.channel_id || null;
  const role = 'role' in patch ? patch.role || null : cur?.role_id || null;
  await env.DB.prepare('INSERT INTO subs (guild_id, source_id, enabled, channel_id, role_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) ON CONFLICT (guild_id, source_id) DO UPDATE SET enabled = ?3, channel_id = ?4, role_id = ?5, updated_at = ?6').bind(gid, sid, enabled, channel, role, now).run();
  return { enabled: !!enabled, channel, role };
}
// many on/off at once (the select menus): { id: true | false }
export async function setEnabledMany(env, gid, map, now = Date.now()) {
  const st = [];
  for (const [sid, on] of Object.entries(map)) {
    const g = BY_ID.get(sid);
    if (g && on) st.push(ensureCatalogStmt(env, g, now));
    st.push(env.DB.prepare('INSERT INTO subs (guild_id, source_id, enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (guild_id, source_id) DO UPDATE SET enabled = ?3, updated_at = ?4').bind(gid, sid, on ? 1 : 0, now));
  }
  if (st.length) await env.DB.batch(st);
}
export const removeSub = (env, gid, sid) => env.DB.prepare('DELETE FROM subs WHERE guild_id = ?1 AND source_id = ?2').bind(gid, sid).run();
export async function customCount(env, gid) {
  const r = (await env.DB.prepare('SELECT source_id FROM subs WHERE guild_id = ?1').bind(gid).all()).results || [];
  return r.filter((x) => !BY_ID.has(x.source_id)).length;
}

// ---- DMs
export const getDmUser = (env, uid) => env.DB.prepare('SELECT * FROM dm_users WHERE user_id = ?1').bind(uid).first();
export async function ensureDmUser(env, uid, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO dm_users (user_id, created_at) VALUES (?1, ?2)').bind(uid, now),
    env.DB.prepare('UPDATE dm_users SET blocked_at = NULL WHERE user_id = ?1 AND blocked_at IS NOT NULL').bind(uid), // using /updates dm again = try DMs again
  ]);
  return getDmUser(env, uid);
}
// what a person can follow in DMs: the catalogue + the added games they follow + (in a server) that server's added games
export async function userGames(env, uid, gid = null) {
  const mine = (await env.DB.prepare(`SELECT d.source_id, o.name, o.kind, o.config, CASE WHEN d.via_server IS NOT NULL AND ${viaServerOff('d')} THEN 1 ELSE 0 END AS paused FROM dm_subs d LEFT JOIN sources o ON o.id = d.source_id WHERE d.user_id = ?1`).bind(uid).all()).results || [];
  const on = new Set(mine.filter((r) => !r.paused).map((r) => r.source_id)); // round 2: a game from a server whose DMs are off doesn't come, so it shows off
  const out = CATALOG.map((g) => view(g, { group: 'cat', enabled: on.has(g.id) }));
  const seen = new Set(out.map((g) => g.id));
  const add = (r) => { if (!seen.has(r.source_id) && r.name) { seen.add(r.source_id); out.push(ownView(r, { enabled: on.has(r.source_id) })); } };
  mine.forEach(add);
  if (gid) (((await env.DB.prepare('SELECT s.source_id, o.name, o.kind, o.config FROM subs s JOIN sources o ON o.id = s.source_id WHERE s.guild_id = ?1').bind(gid).all()).results) || []).forEach(add);
  return out;
}
// round 2: a DM game turned on by hand is the person's own (not from a server's game picker any more), so a server's
// "DMs from this server: off" doesn't stop it
// (and the picker no longer counts it among the DM games it added, so un-reacting or "DM me" off never removes it)
const ownStmts = (env, uid, sid) => [
  env.DB.prepare('UPDATE dm_subs SET via_server = NULL WHERE user_id = ?1 AND source_id = ?2 AND via_server IS NOT NULL').bind(uid, sid),
  env.DB.prepare('UPDATE panel_picks SET dm_games = (SELECT json_group_array(j.value) FROM json_each(panel_picks.dm_games) j WHERE j.value != ?2) WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM json_each(panel_picks.dm_games) k WHERE k.value = ?2)').bind(uid, sid),
];
export async function setDm(env, uid, sid, on, now = Date.now()) {
  if (on) {
    if (BY_ID.has(sid)) await ensureCatalogSource(env, sid, now);
    else if (!(await getSource(env, sid))) return false;
    await env.DB.batch([env.DB.prepare('INSERT OR IGNORE INTO dm_subs (user_id, source_id, created_at) VALUES (?1, ?2, ?3)').bind(uid, sid, now), unmuteStmt(env, uid, sid), ...ownStmts(env, uid, sid)]); // on by hand = not muted, and theirs
  } else await env.DB.prepare('DELETE FROM dm_subs WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid).run();
  return true;
}
export async function setDmMany(env, uid, map, now = Date.now()) {
  const st = [];
  for (const [sid, on] of Object.entries(map)) {
    const g = BY_ID.get(sid);
    if (on) { if (g) st.push(ensureCatalogStmt(env, g, now)); st.push(env.DB.prepare('INSERT OR IGNORE INTO dm_subs (user_id, source_id, created_at) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?2)').bind(uid, sid, now), unmuteStmt(env, uid, sid), ...ownStmts(env, uid, sid)); }
    else st.push(env.DB.prepare('DELETE FROM dm_subs WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid));
  }
  if (st.length) await env.DB.batch(st);
}

// ---- logs and lists
export const failureStmt = (env, { guild = null, user = null, source = null, target = null, error }, now = Date.now()) =>
  env.DB.prepare('INSERT INTO failures (guild_id, user_id, source_id, target, error, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(guild, user, source, target, clip(error, 300), now);
export async function failuresOf(env, { guild = null, user = null }, limit = LIMITS.failuresShown) {
  const r = guild ? await env.DB.prepare('SELECT f.source_id, f.target, f.error, f.at, o.name FROM failures f LEFT JOIN sources o ON o.id = f.source_id WHERE f.guild_id = ?1 ORDER BY f.at DESC, f.id DESC LIMIT ?2').bind(guild, limit).all()
    : await env.DB.prepare('SELECT f.source_id, f.target, f.error, f.at, o.name FROM failures f LEFT JOIN sources o ON o.id = f.source_id WHERE f.user_id = ?1 ORDER BY f.at DESC, f.id DESC LIMIT ?2').bind(user, limit).all();
  return (r.results || []).map((x) => ({ game: x.name || x.source_id || null, target: x.target, error: x.error, at: x.at }));
}
// the last updates of the games a server (or person) follows
export async function recentUpdates(env, { guild = null, user = null }, limit = 10) {
  const r = guild
    ? await env.DB.prepare('SELECT u.source_id, u.title, u.url, u.created_at, o.name FROM updates u JOIN subs s ON s.source_id = u.source_id AND s.guild_id = ?1 AND s.enabled = 1 LEFT JOIN sources o ON o.id = u.source_id ORDER BY u.created_at DESC, u.id DESC LIMIT ?2').bind(guild, limit).all()
    : await env.DB.prepare('SELECT u.source_id, u.title, u.url, u.created_at, o.name FROM updates u JOIN dm_subs d ON d.source_id = u.source_id AND d.user_id = ?1 LEFT JOIN sources o ON o.id = u.source_id ORDER BY u.created_at DESC, u.id DESC LIMIT ?2').bind(user, limit).all();
  return (r.results || []).map((x) => ({ game: x.name || x.source_id, id: x.source_id, title: x.title, url: x.url || null, at: x.created_at }));
}

// the newest update of each of these games → { id: { title, url, at } } (the dashboard's "last update" line)
export async function lastByGame(env, ids) {
  const list = [...new Set(ids)].slice(0, 90);
  if (!list.length) return {};
  const r = await env.DB.prepare(`SELECT source_id, title, url, MAX(created_at) AS at FROM updates WHERE source_id IN (${list.map((_, n) => '?' + (n + 1)).join(', ')}) GROUP BY source_id`).bind(...list).all();
  return Object.fromEntries((r.results || []).map((x) => [x.source_id, { title: x.title, url: x.url || null, at: x.at }]));
}

// a short wait (true = go ahead, false = still waiting)
export async function cooldown(env, k, ms, now = Date.now()) {
  const r = await env.DB.prepare('INSERT INTO cooldowns (k, until) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET until = ?2 WHERE until <= ?3 RETURNING until').bind(k, now + ms, now).all();
  return (r.results || []).length > 0;
}

// ---- adding a game: any Steam game (app id, store link or name) or any RSS / Atom feed.
// The source is read once right away: that checks it works and saves what is there now, so nothing old is posted.
// → { ok: true, source: { id, name }, catalog?: true, existed?: true } | { ok: false, error }
export function steamCfg(appid, mode) {
  return mode === 'all'
    ? { appid, feed: 'announcements', count: 10, tag: false, title: null, match: 'any', pick: 'newest', max: 3 }
    : { appid, feed: 'announcements', count: 10, tag: true, title: STEAM_PATCH_TITLE, match: 'filter', pick: 'newest', max: 3 };
}
export function parseSteamInput(s) {
  const t = String(s || '').trim();
  const m = t.match(/^(\d{1,10})$/) || t.match(/store\.steampowered\.com\/(?:app|news\/app)\/(\d{1,10})/i) || t.match(/steamcommunity\.com\/app\/(\d{1,10})/i);
  return m ? { appid: Number(m[1]) } : t ? { name: t.slice(0, 60) } : null;
}
async function prime(env, row, net, now, readNet = net) {
  const k = KINDS[row.kind], cfg = parse(row.config, {});
  const snap = await k.read(cfg, readNet);
  if (!snap) return { ok: false };
  const d = k.diff(null, snap, cfg, new Set(), now);
  await env.DB.prepare('INSERT OR IGNORE INTO sources (id, kind, name, config, added_by, state, seen, primed, next_check, last_check, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?9, ?9)')
    .bind(row.id, row.kind, row.name, row.config, row.added_by || null, d.state ? JSON.stringify(d.state) : null, JSON.stringify(d.seenAdd.slice(-LIMITS.seenKept)), now + LIMITS.every, now).run();
  return { ok: true };
}
export async function addGame(env, net, { steam = null, feed = null, name = null, only = 'patch', match = null, by = null }, now = Date.now()) {
  if (!!steam === !!feed) return { ok: false, error: 'Give either a Steam game or a feed link (one of the two).' };
  if (steam) {
    const p = parseSteamInput(steam);
    if (!p) return { ok: false, error: 'Type a Steam game name, its app id or its store link.' };
    let appid = p.appid, found = null;
    if (!appid) {
      const hits = await steamSearch(p.name, net);
      if (!hits.length) return { ok: false, error: `Steam found no game called "${clip(p.name, 60)}". Try its app id or store link.` };
      found = hits.find((h) => h.name.toLowerCase() === p.name.toLowerCase()) || hits[0];
      appid = found.appid;
    }
    const cat = BY_APPID.get(appid);
    if (cat) { await ensureCatalogSource(env, cat.id, now); return { ok: true, source: { id: cat.id, name: cat.name }, catalog: true }; }
    const mode = only === 'all' ? 'all' : 'patch';
    const id = `steam:${appid}${mode === 'all' ? ':all' : ''}`;
    const have = await getSource(env, id);
    if (have) return { ok: true, source: { id, name: have.name }, existed: true };
    const app = await steamApp(appid, net);
    if (app?.missing) return { ok: false, error: `Steam has no app ${appid}.` };
    if (app && app.type !== 'game') return { ok: false, error: `Steam app ${appid} is a ${app.type}, not a game.` };
    const nm = clip(String(name || app?.name || found?.name || `Steam app ${appid}`).replace(/[\r\n]+/g, ' ').trim(), 80);
    const row = { id, kind: 'steam', name: nm, config: JSON.stringify(steamCfg(appid, mode)), added_by: by };
    const r = await prime(env, row, net, now);
    if (!r.ok) return { ok: false, error: "Steam's news for that game couldn't be read right now. Try again in a minute." };
    return { ok: true, source: { id, name: nm } };
  }
  const url = safeUrl(feed);
  if (!url) return { ok: false, error: "That link doesn't look right: paste the feed's full https:// address." };
  const word = match ? clip(String(match).trim(), 40) : null;
  const id = 'rss:' + (await sha256hex(url + '|' + (word || '').toLowerCase())).slice(0, 16);
  const have = await getSource(env, id);
  if (have) return { ok: true, source: { id, name: have.name }, existed: true };
  const body = await net.text(url);
  if (body == null) return { ok: false, error: "That feed couldn't be read (it didn't answer, or answered with an error)." };
  let parsed; try { parsed = parseFeed(body); } catch (e) { return { ok: false, error: e instanceof SourceError ? e.message : 'That link isn\'t an RSS or Atom feed.' }; }
  const nm = clip(String(name || parsed.title || new URL(url).hostname).replace(/[\r\n]+/g, ' ').trim(), 80);
  const row = { id, kind: 'rss', name: nm, config: JSON.stringify({ url, ...(word ? { match: word } : {}) }), added_by: by };
  const r = await prime(env, row, net, now, { text: async () => body, errors: [] }); // the text just read, not read twice
  if (!r.ok) return { ok: false, error: "That feed couldn't be read." };
  return { ok: true, source: { id, name: nm } };
}
