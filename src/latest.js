// /updates latest and the dashboard's "Re-send latest" (06/12, the owner: "a command that re-sends all the latest
// update messages, with when they dropped, so I know it's an old one").
//
// Each game's last update message is kept on its source (sources.last_post, migration 0005): the cron writes it every
// time it records a new update (src/checker.js). A game whose last update came before that (or that never had one
// since PatchPing follows it) is rebuilt from the source itself, with the same read and message code as the cron,
// then kept. Nothing here ever decides what is new: `state`, `seen`, `updates` and `deliveries` are never touched, so
// a re-send is never announced again and nobody following the game in DMs gets anything.
//
// A re-sent message is the real message plus a marker: "🔁 Re-sent · " before its title, a first field "Dropped <date>
// (<how long ago>)" in Discord's own timestamps, and the footer "Re-sent by an admin · not a new update". No ping
// unless asked (ping:True: the game's role and the picker's All role, exactly like a real update).
// Limits: one re-send per server (or per person in DMs) every LATEST.gap; at most LATEST.reads web reads and
// LATEST.calls subrequests in all (Workers free plan: 50 per run); posts wait out Discord's rate limits (patient()) for
// LATEST.wallMs at most. Whatever doesn't fit is named in the answer ("run it again in a minute").
import { KINDS, makeNet } from './sources.js';
import { buildEmbed, titleOf } from './embeds.js';
import { patient, explain, CANNOT_DM } from './discord.js';
import { serverGames, userGames, getGuild, ensureCatalogSource } from './store.js';
import { BY_ID } from './catalog.js';
import { sendDm, dmsOff, OFF_TEXT } from './dm.js';
import { clip, parse, safe, httpUrl, sleep, DAY } from './util.js';

export const LATEST = { gap: 60000, reads: 20, calls: 44, wallMs: 20000, tries: 4, nap: sleep };

// ---- when an update dropped: the source's own release time when it gives one (Steam and feed posts, Minecraft's
// release time), else null (the caller then uses when PatchPing first saw it)
export function releasedAt(kind, info, now = Date.now()) {
  let t = null;
  if (kind === 'steam' || kind === 'rss') t = Number(info?.date) || null;
  else if (kind === 'minecraft') t = Date.parse(String(info?.released || '')) || null;
  return t && t > 0 && t <= now + DAY ? t : null;
}

// what the cron keeps for a game when it records an update → { post, at }
export function postOf(src, key, info, embed, seenAt) {
  const rel = releasedAt(src.kind, info, seenAt);
  return { post: { key, title: titleOf(src, info), url: httpUrl(info.url) || null, embed, how: rel ? 'released' : 'seen' }, at: rel || seenAt };
}
export const recordStmt = (env, id, p) => env.DB.prepare('UPDATE sources SET last_post = ?2, last_post_at = ?3 WHERE id = ?1').bind(id, JSON.stringify(p.post), p.at ?? null);

// ---- the latest update of a source, read from the source now (for games with nothing kept yet)
function latestEvent(row, snap) {
  if (row.kind === 'steam' || row.kind === 'rss') {
    const top = (snap.items || [])[0];
    return top ? { key: 'n:' + top.id, info: { ...top, kind: 'update' } } : null;
  }
  if (snap.version == null) return null;
  if (row.kind === 'fortnite') { // a hotfix PatchPing announced for this exact build is shown as that hotfix
    const hot = snap.cl && snap.cl !== '?' && new Set(parse(row.seen, [])).has(`hotfix:${snap.release}:${snap.cl}`);
    return { key: hot ? `hotfix:${snap.release}:${snap.cl}` : 'update:' + snap.release, info: { ...snap, kind: hot ? 'hotfix' : 'update' } };
  }
  return { key: 'v:' + snap.version, info: { ...snap, kind: 'update' } };
}
export const readCost = (row) => { const k = KINDS[row.kind]; return k ? k.cost(parse(row.config, {})) + (k.enrichCost || 0) : 0; };
// → { post, at } | { none: true } (the source has nothing yet) | { error } (it couldn't be read)
export async function rebuildLatest(row, net, now = Date.now(), site = '') {
  const k = KINDS[row.kind];
  if (!k) return { none: true };
  const cfg = parse(row.config, {});
  const before = net.errors.length;
  let snap = null;
  try { snap = await k.read(cfg, net); } catch (e) { net.errors.push(String(e?.message || e)); }
  if (!snap) return { error: net.errors.slice(before).join('; ').slice(0, 200) || 'no answer' };
  const ev = latestEvent(row, snap);
  if (!ev) return { none: true };
  let info = ev.info;
  if (k.enrich) { try { info = await k.enrich(info, net); } catch { /* flavour text only */ } }
  const src = { ...(BY_ID.get(row.id) || {}), id: row.id, name: row.name, kind: row.kind, cfg };
  const rel = releasedAt(row.kind, info, now);
  // no release time from the source: when PatchPing last recorded an update for it, else it was already out when
  // PatchPing started following the game
  const how = rel ? 'released' : row.last_change ? 'seen' : 'before';
  const at = rel || row.last_change || row.created_at || null;
  const embed = buildEmbed(src, info, at || now, site);
  return { post: { key: ev.key, title: titleOf(src, info), url: httpUrl(info.url) || null, embed, how }, at };
}

// ---- the re-sent message: the real one + the marker
const ts = (at, f) => `<t:${Math.floor(at / 1000)}:${f}>`;
export function droppedLine(p, at) {
  if (!at) return 'Dropped: date unknown';
  if (p.how === 'before') return `Dropped before ${ts(at, 'F')} (${ts(at, 'R')}): it was already out when PatchPing started following the game`;
  return `Dropped ${ts(at, 'F')} (${ts(at, 'R')})` + (p.how === 'seen' ? ' · when PatchPing first saw it' : '');
}
export function resentEmbed(p, at, { dm = false } = {}) {
  const { timestamp, ...e } = p.embed && typeof p.embed === 'object' ? p.embed : {};
  return {
    ...e,
    title: clip('\u{1f501} Re-sent · ' + (e.title || p.title || 'Update'), 256),
    fields: [{ name: '\u{1f501} Old update', value: droppedLine(p, at), inline: false }, ...(Array.isArray(e.fields) ? e.fields : [])].slice(0, 25),
    footer: { text: dm ? 'Re-sent because you asked · not a new update' : 'Re-sent by an admin · not a new update' },
    ...(at ? { timestamp: new Date(at).toISOString() } : {}),
  };
}

// ---- what to re-send, checked before anything is posted → { error } | { items }
// item: { id, name, target (channel id, null = none), roles: [role ids to mention] }
export async function planServer(env, gid, { game = null, where = 'channels', here = null, ping = false } = {}) {
  const g = await getGuild(env, gid);
  const games = await serverGames(env, gid);
  let list = games.filter((x) => x.enabled);
  if (game) {
    const gm = games.find((x) => x.id === game) || games.find((x) => x.name.toLowerCase() === String(game).toLowerCase());
    if (!gm) return { error: 'Pick a game from the list (start typing its name).' };
    if (!gm.enabled) return { error: `**${safe(gm.name)}** is off in this server. Turn it on with \`/updates games\` first.` };
    list = [gm];
  }
  if (!list.length) return { error: 'No game is on in this server yet. Pick some with `/updates games`.' };
  let allRole = null;
  if (ping && g?.pings_off) return { pingsOff: true, items: list.map((gm) => ({ id: gm.id, name: gm.short || gm.name, target: where === 'here' ? here : gm.channel || g?.channel_id || null, roles: [] })) }; // round 2: "Pings in this server: off"
  if (ping) { const p = await env.DB.prepare('SELECT ping_all, all_role_id FROM panels WHERE guild_id = ?1').bind(gid).first(); allRole = p?.ping_all ? p.all_role_id || null : null; }
  return { items: list.map((gm) => ({ id: gm.id, name: gm.short || gm.name, target: where === 'here' ? here : gm.channel || g?.channel_id || null, roles: ping ? [...new Set([gm.role, allRole].filter(Boolean))] : [] })) };
}
export async function planDm(env, uid, { game = null } = {}) {
  const games = await userGames(env, uid);
  let list = games.filter((x) => x.enabled);
  if (game) {
    const gm = games.find((x) => x.id === game) || games.find((x) => x.name.toLowerCase() === String(game).toLowerCase());
    if (!gm) return { error: 'Pick a game from the list (start typing its name).' };
    if (!gm.enabled) return { error: `You don't get **${safe(gm.name)}** in your DMs. Turn it on with \`/updates dm\` first.` };
    list = [gm];
  }
  if (!list.length) return { error: "You don't follow any game in your DMs yet. Pick some with `/updates dm`." };
  return { items: list.map((gm) => ({ id: gm.id, name: gm.short || gm.name, target: null, roles: [] })) };
}

// ---- re-send: find each game's latest message (kept, or rebuilt from its source), then post them.
// dm: a user id (all go to their DMs). → { sent: [{ id, name, channel, at, how, pinged }], none, unread, noChannel,
// failed: [{ name, channel, error }], later, dmError }
export async function resend(env, dc, items, { dm = null, site = '', now = Date.now(), net = makeNet({ timeout: 5000 }) } = {}) {
  const t0 = Date.now();
  const out = { sent: [], none: [], unread: [], noChannel: [], failed: [], later: [], dmError: null, dmOff: false };
  if (!items.length) return out;
  const off = dm ? await dmsOff(env, dm) : false; // 08/12: "Stop these DMs" wins, even over a request
  if (off) { out.dmOff = true; return out; }
  // the sources (a catalogue game without its row yet gets it)
  const ids = items.map((x) => x.id);
  let rows = (await env.DB.prepare(`SELECT * FROM sources WHERE id IN (${ids.map((_, n) => '?' + (n + 1)).join(', ')})`).bind(...ids).all()).results || [];
  const missing = ids.filter((id) => BY_ID.has(id) && !rows.some((r) => r.id === id));
  for (const id of missing) { const r = await ensureCatalogSource(env, id, now); if (r) rows.push(r); }
  const byId = new Map(rows.map((r) => [r.id, r]));

  // 1. each game's message: kept, or rebuilt now (within the read budget, all at once)
  const found = new Map(), rebuild = [];
  for (const it of items) {
    const row = byId.get(it.id);
    if (!row) { out.none.push(it.name); continue; }
    const kept = parse(row.last_post, null);
    if (kept && kept.embed) { found.set(it.id, { post: kept, at: row.last_post_at || null }); continue; }
    if (net.used + rebuild.reduce((n, x) => n + readCost(x.row), 0) + readCost(row) > LATEST.reads) { out.later.push(it.name); found.set(it.id, 'later'); continue; }
    rebuild.push({ it, row });
  }
  const built = await Promise.all(rebuild.map(({ row }) => rebuildLatest(row, net, now, site).catch((e) => ({ error: String(e?.message || e) }))));
  const keep = [];
  rebuild.forEach(({ it, row }, n) => {
    const b = built[n];
    if (b.post) { found.set(it.id, b); keep.push(env.DB.prepare('UPDATE sources SET last_post = ?2, last_post_at = ?3 WHERE id = ?1 AND last_post IS NULL').bind(row.id, JSON.stringify(b.post), b.at ?? null)); }
    else if (b.none) out.none.push(it.name);
    else out.unread.push(it.name);
  });
  if (keep.length) await env.DB.batch(keep);

  // 2. post them, one by one, waiting out Discord's rate limits (within the time and subrequest budgets)
  const budget = { left: LATEST.wallMs }, dead = new Map(), readyAt = new Map();
  const spent = () => net.used + dc.calls >= LATEST.calls || Date.now() - t0 > LATEST.wallMs;
  let dmChannel = null; // their DM channel, opened by the first DM (src/dm.js)
  const call = (method, path, body) => patient(dc, method, path, body, { nap: LATEST.nap, budget, tries: LATEST.tries });
  for (const it of items) {
    const f = found.get(it.id);
    if (!f || f === 'later') continue;
    const channel = dm ? 'dm' : it.target; // (in DMs: one key for their DM channel in the maps below)
    if (!channel) { out.noChannel.push(it.name); continue; }
    if (dead.has(channel)) { out.failed.push({ name: it.name, channel, error: dead.get(channel) }); continue; }
    if (spent()) { out.later.push(it.name); continue; }
    budget.left = Math.max(0, LATEST.wallMs - (Date.now() - t0)); // the reads took some of the time already
    const wait = (readyAt.get(channel) || 0) - Date.now(); // that channel's bucket was spent by the last post
    if (wait > 0) { if (wait > budget.left) { out.later.push(it.name); continue; } budget.left -= wait; await LATEST.nap(wait); }
    const roles = dm ? [] : it.roles || [];
    const embed = resentEmbed(f.post, f.at, { dm: !!dm });
    const body = roles.length ? { content: roles.map((r) => `<@&${r}>`).join(' '), embeds: [embed], allowed_mentions: { roles } } : { embeds: [embed], allowed_mentions: { parse: [] } };
    let r;
    if (dm) {
      const s = await sendDm(env, dc, dm, body, { channel: dmChannel, game: { id: it.id, name: it.name }, off, call });
      if (s.off) { out.dmOff = true; return out; }
      if (s.stage === 'open') { out.dmError = s.res; return out; }
      dmChannel = s.channel; r = s.res;
    } else r = await call('POST', `/channels/${channel}/messages`, body);
    if (r.ok) {
      out.sent.push({ id: it.id, name: it.name, channel: dm ? dmChannel : channel, at: f.at, how: f.post.how, pinged: roles });
      if (r.remaining === 0 && r.resetAfter) readyAt.set(channel, Date.now() + Math.min(r.resetAfter, 5000));
      continue;
    }
    if (r.status === 429 || r.network || r.status >= 500) { out.later.push(it.name); continue; }
    if (dm && (r.code === CANNOT_DM || r.status === 403)) { out.dmError = r; return out; } // their DMs are closed
    const why = explain(r);
    if (r.status === 403 || r.status === 404) dead.set(channel, why);
    out.failed.push({ name: it.name, channel, error: why });
  }
  return out;
}

// ---- the private answer (Discord)
const names = (list) => clip(list.map((n) => safe(n)).join(', '), 400);
export function summaryText(res, { dm = false, ping = false, where = 'channels', pingsOff = false } = {}) {
  const lines = [];
  if (res.dmOff) return OFF_TEXT;
  if (res.dmError) return res.dmError.code === CANNOT_DM || res.dmError.status === 403
    ? '❌ Discord refused the DM: your DMs are closed to PatchPing. Allow direct messages from a server you share with it, then try again.'
    : `❌ Your DMs couldn't be reached: ${explain(res.dmError)}. Try again in a minute.`;
  const when = (x) => (x.at ? ` (${x.how === 'before' ? 'already out' : 'dropped'} <t:${Math.floor(x.at / 1000)}:R>)` : '');
  const one = new Set(res.sent.map((x) => x.channel)).size === 1;
  if (res.sent.length) {
    const head = `✅ Re-sent ${res.sent.length} update${res.sent.length === 1 ? '' : 's'}${dm ? ' to your DMs' : one ? ` to <#${res.sent[0].channel}>` : ''}, marked as old: `;
    lines.push(head + res.sent.map((x) => `${safe(x.name)}${when(x)}${!dm && !one ? ` → <#${x.channel}>` : ''}`).join(', ') + '.');
    if (!dm && pingsOff) lines.push('Nobody was pinged: **pings in this server are off** (`/updates server pings:on` turns them on).');
    else if (!dm) lines.push(ping ? (res.sent.some((x) => x.pinged.length) ? 'Their ping roles were mentioned.' : 'None of these games has a ping role, so nobody was mentioned.') : 'Nobody was pinged (add `ping:True` to mention their roles).');
  } else lines.push('Nothing was re-sent.');
  if (res.none.length) lines.push(`No update seen yet for ${names(res.none)}.`);
  if (res.unread.length) lines.push(`⚠️ Couldn't read ${names(res.unread)} right now (the game's source didn't answer). Try again later.`);
  if (res.noChannel.length) lines.push(`⚠️ No update channel for ${names(res.noChannel)}: pick one with \`/updates setup\`.`);
  const byWhy = new Map();
  for (const f of res.failed) { const k = `${f.channel}|${f.error}`; byWhy.set(k, [...(byWhy.get(k) || []), f]); }
  for (const list of byWhy.values()) lines.push(`⚠️ Couldn't post ${names(list.map((f) => f.name))} in ${dm ? 'your DMs' : `<#${list[0].channel}>`}: ${list[0].error}.`);
  if (res.later.length) lines.push(`⏳ Not sent this time (too many at once, or Discord asked to slow down): ${names(res.later)}. Run it again in a minute.`);
  if (where === 'here' && res.sent.length) lines.push('They were posted here instead of each game\'s update channel.');
  return clip(lines.join('\n'), 1900);
}
