// The game picker (05/12, the owner): a message in a channel where members can't type, listing the games the server
// follows, each with its emoji. Reacting gives that game's role (the role its updates mention); removing the
// reaction takes it back. "All games" gives the All role (update posts mention it too). "DM me" also sends the
// games they pick to their DMs (only if their DMs are open: if not, the reaction is simply removed).
//   Picking EVERY game on the picker = "All games": their game reactions and game roles go, the All role comes.
//   (Discord never lets a bot react for someone, so their own reaction can't be moved onto All.)
//   Lock (off by default): a member's picks are final LOCK_GRACE after their first reaction. After that, a reaction
//   they add is removed again and one they remove changes nothing (they keep the role); only staff (Manage Server,
//   or the staff role) change their picks, from the dashboard or /updates picks. "DM me" stays theirs to change.
// Reactions come from the gateway listener (src/gateway.js). Everything here takes `io` = { env, dc, q, now }:
// the database, a Discord caller, a reaction line (src/rq.js) and the clock, so the listener, the commands and the
// website share it (and the tests drive it directly).
import { serverGames, getGuild, ensureGuild, setSub, setGuildChannel, failureStmt, cooldown, ensureCatalogSource } from './store.js';
import { BY_ID } from './catalog.js';
import { DEFAULT_EMOJI, POOL, ALL_EMOJI, DM_EMOJI, emojiKey, keyOf, emojiShow } from './emoji.js';
import { PERMS, PERM_NAMES, reinviteUrl } from './site.js';
import { explain, CANNOT_DM, MISSING_PERMS } from './discord.js';
import { ReactionQueue } from './rq.js';
import { parse, clip, safe, MINUTE } from './util.js';

export const ALL = '*all';
export const LOCK_GRACE = 10 * MINUTE;
export const MAX_REACTIONS = 20; // Discord: at most 20 different reactions on one message
export const DM_GAP = 30000; // one "DM me" hello per member and server every 30 s
const COLOR = 0x5865f2;

export const makeIo = (env, dc, q = new ReactionQueue(dc)) => ({ env, dc, q, now: () => Date.now() });

// ---- permissions
export const has = (perms, name) => perms != null && (BigInt(perms) & (PERMS[name] | PERMS.ADMINISTRATOR)) !== 0n;
export const missingOf = (perms, names) => (perms == null ? [] : names.filter((n) => !has(perms, n)));
export const PICKER_NEEDS = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'EMBED_LINKS', 'ADD_REACTIONS', 'READ_MESSAGE_HISTORY', 'MANAGE_ROLES'];
export const PICKER_WANTS = ['MANAGE_MESSAGES']; // tidying members' reactions (the lock, the swap to All)
export const permNames = (list) => list.map((n) => PERM_NAMES[n] || n);
// what the bot may do in the whole server: @everyone's permissions + its roles' (Administrator = everything)
export async function botPerms(dc, env, gid) {
  const [g, m] = await Promise.all([dc('GET', `/guilds/${gid}`), dc('GET', `/guilds/${gid}/members/${env.APP_ID}`)]);
  if (!g.ok || !m.ok) return null;
  const roles = new Map((g.data?.roles || []).map((r) => [r.id, BigInt(r.permissions || '0')]));
  let p = roles.get(gid) || 0n;
  for (const r of m.data?.roles || []) p |= roles.get(r) || 0n;
  return p;
}
// what to tell an admin when a permission is missing (Discord text) + a button that asks Discord for them again
export const permsHelp = (env, gid, missing, what = 'do that') => ({
  content: `**PatchPing can't ${what}: it is missing ${permNames(missing).map((n) => `**${n}**`).join(', ')} in this server.**\nFix it in **Server Settings → Roles → PatchPing** (switch ${missing.length > 1 ? 'them' : 'it'} on), or press **Re-invite PatchPing** below: Discord asks for the new permissions and every setting stays as it is.`,
  components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Re-invite PatchPing', url: reinviteUrl(env.APP_ID, gid) }] }],
});

// ---- the picker's settings (one row per server)
export const getPanel = (env, gid) => env.DB.prepare('SELECT * FROM panels WHERE guild_id = ?1').bind(gid).first();
const COLS = ['channel_id', 'message_id', 'lock', 'dm', 'ping_all', 'all_role_id', 'all_emoji', 'dm_emoji', 'staff_role_id', 'made_channel_id'];
export async function savePanel(env, gid, patch, now = Date.now()) {
  const keys = Object.keys(patch).filter((k) => COLS.includes(k));
  const val = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v ?? null);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO panels (guild_id, created_at, updated_at) VALUES (?1, ?2, ?2)').bind(gid, now),
    ...(keys.length ? [env.DB.prepare(`UPDATE panels SET ${keys.map((k, n) => `${k} = ?${n + 2}`).join(', ')}, updated_at = ?${keys.length + 2} WHERE guild_id = ?1`).bind(gid, ...keys.map((k) => val(patch[k])), now)] : []),
  ]);
  return getPanel(env, gid);
}

// Everything the picker needs, worked out from the database:
//   games    the games shown (on, shown on the picker, with a role and an emoji), at most MAX_REACTIONS - 1 - (dm ? 1 : 0)
//   noRole   games that would be shown but have no role yet (posting the picker makes them)
//   left     games that don't fit (Discord's 20 reactions)
//   all      every game that could be on it, with the emoji it gets (the dashboard's list)
export async function panelConfig(env, gid, list = null) {
  const [row, g] = await Promise.all([getPanel(env, gid), getGuild(env, gid)]);
  const p = row || {};
  const dm = row ? !!row.dm : true;
  const allEmoji = p.all_emoji || ALL_EMOJI, dmEmoji = p.dm_emoji || DM_EMOJI;
  const games = (list || (await serverGames(env, gid))).filter((x) => x.enabled && x.onPanel);
  // a game's own emoji, else its default, else the next free one from the pool: never twice on one picker
  const used = new Set([keyOf(allEmoji), ...(dm ? [keyOf(dmEmoji)] : [])]);
  const all = games.map((x) => { const k = x.emoji && keyOf(x.emoji); if (k && !used.has(k)) { used.add(k); return { ...x, pick: x.emoji, own: true }; } return { ...x, pick: null, own: false }; });
  for (const x of all) if (!x.pick) { const d = DEFAULT_EMOJI[x.id]; x.pick = d && !used.has(keyOf(d)) ? d : POOL.find((c) => !used.has(keyOf(c))) || null; if (x.pick) used.add(keyOf(x.pick)); }
  const cap = MAX_REACTIONS - 1 - (dm ? 1 : 0);
  const fits = all.filter((x) => x.pick).slice(0, cap);
  const view = (x) => ({ id: x.id, name: x.name, short: x.short || null, role: x.role || null, emoji: x.pick, color: x.color ?? null });
  return {
    gid, exists: !!row, channel: p.channel_id || null, message: p.message_id || null, updateChannel: g?.channel_id || null,
    lock: !!p.lock, dm, pingAll: row ? !!row.ping_all : true, allRole: p.all_role_id || null, staffRole: p.staff_role_id || null,
    allEmoji, dmEmoji, madeChannel: p.made_channel_id || null, cap,
    games: fits.filter((x) => x.role).map(view), noRole: fits.filter((x) => !x.role).map(view),
    left: all.filter((x) => !fits.includes(x)).map(view), all: all.map((x) => ({ ...view(x), own: x.own, fits: fits.includes(x) })),
  };
}

// which picker reaction this is → { type: 'game', game } | { type: 'all' } | { type: 'dm' } | null
export function targetOf(cfg, emoji) {
  const k = emojiKey(emoji);
  if (!k) return null;
  const game = cfg.games.find((x) => keyOf(x.emoji) === k);
  if (game) return { type: 'game', game };
  if (cfg.allRole && k === keyOf(cfg.allEmoji)) return { type: 'all' };
  if (cfg.dm && k === keyOf(cfg.dmEmoji)) return { type: 'dm' };
  return null;
}

// ---- the message
export function panelEmbed(cfg) {
  const lines = cfg.games.map((x) => `${emojiShow(x.emoji)}  **${safe(x.short || x.name)}** · <@&${x.role}>`);
  const extra = [];
  if (cfg.allRole) extra.push(`${emojiShow(cfg.allEmoji)}  **All games** · <@&${cfg.allRole}> (every update)`);
  if (cfg.dm) extra.push(`${emojiShow(cfg.dmEmoji)}  **DM me too**: also get the games you pick in your DMs (your DMs must be open to PatchPing)`);
  const how = cfg.lock ? `🔒 **You pick once.** Your picks are final ${LOCK_GRACE / MINUTE} minutes after your first reaction; to change them later, ask the staff.` : 'Remove a reaction to stop that game.';
  return {
    title: '🎮 Pick your games',
    description: clip(['React to get pinged when a game you play gets an update.', '', ...lines, ...(extra.length ? ['', ...extra] : []), '', how].join('\n'), 4000),
    color: COLOR,
    footer: { text: cfg.allRole && cfg.games.length >= 2 ? 'PatchPing · picking every game puts you on All games' : 'PatchPing' },
  };
}

// ---- a member's picks
export const getPicks = (env, gid, uid) => env.DB.prepare('SELECT * FROM panel_picks WHERE guild_id = ?1 AND user_id = ?2').bind(gid, uid).first();
const readPicks = (row) => new Set(parse(row?.picks, []));
function savePicks(env, gid, uid, row, { picks, dm, dmGames, firstAt, name, by = null }, now) {
  return env.DB.prepare(`INSERT INTO panel_picks (guild_id, user_id, name, picks, dm, dm_games, first_at, by_staff, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET name = COALESCE(?3, name), picks = ?4, dm = ?5, dm_games = ?6, first_at = ?7, by_staff = ?8, updated_at = ?9`)
    .bind(gid, uid, name ? clip(name, 80) : null, JSON.stringify([...picks]), dm ? 1 : 0, JSON.stringify(dmGames ?? parse(row?.dm_games, [])), firstAt ?? null, by, now).run();
}
const rolesOf = (cfg, set) => (set.has(ALL) ? (cfg.allRole ? [cfg.allRole] : []) : cfg.games.filter((x) => set.has(x.id)).map((x) => x.role));
const everyGame = (cfg, set) => !!cfg.allRole && cfg.games.length >= 2 && cfg.games.every((x) => set.has(x.id));

// give and take roles → { given, taken, failed: [{ role, why }] }; a refusal is written in the server's problems
async function applyRoles(io, cfg, uid, add, remove) {
  const out = { given: [], taken: [], failed: [] };
  for (const [method, list, done] of [['PUT', add, out.given], ['DELETE', remove, out.taken]]) {
    for (const role of list) {
      const r = await io.dc(method, `/guilds/${cfg.gid}/members/${uid}/roles/${role}`);
      if (r.ok) done.push(role);
      else out.failed.push({ role, why: r.code === MISSING_PERMS || r.status === 403 ? 'perms' : r.status === 404 ? 'gone' : explain(r) });
    }
  }
  if (out.failed.length && (await cooldown(io.env, 'rolefail:' + cfg.gid, 10 * MINUTE, io.now()))) {
    const f = out.failed[0];
    const why = f.why === 'perms' ? `PatchPing needs **Manage Roles**, and its own role must be above <@&${f.role}> (Server Settings → Roles: drag PatchPing above the game roles)`
      : f.why === 'gone' ? `the role <@&${f.role}> no longer exists (pick or make another one on the dashboard)` : f.why;
    await failureStmt(io.env, { guild: cfg.gid, user: uid, error: `The game picker couldn't change a member's roles: ${why}.` }, io.now()).run();
  }
  return out;
}

// the picker's DM subscriptions for a member: the games they pick (every picker game for All), or none.
// Only the ones the picker added are ever removed (a game they follow with /updates dm stays). → the new dm_games
async function syncDm(io, cfg, uid, picks, row, on) {
  const ids = new Set(cfg.games.map((x) => x.id));
  const want = !on ? [] : picks.has(ALL) ? [...ids] : [...picks].filter((x) => ids.has(x));
  const mine = new Set(parse(row?.dm_games, []));
  const keep = [...mine].filter((x) => want.includes(x));
  const st = [];
  for (const id of mine) if (!want.includes(id)) st.push(io.env.DB.prepare('DELETE FROM dm_subs WHERE user_id = ?1 AND source_id = ?2').bind(uid, id));
  const add = want.filter((x) => !mine.has(x));
  if (add.length) {
    const already = new Set(((await io.env.DB.prepare('SELECT source_id FROM dm_subs WHERE user_id = ?1').bind(uid).all()).results || []).map((r) => r.source_id));
    for (const id of add) {
      if (already.has(id)) continue; // they follow it themselves: not the picker's
      if (BY_ID.has(id)) await ensureCatalogSource(io.env, id, io.now());
      st.push(io.env.DB.prepare('INSERT OR IGNORE INTO dm_subs (user_id, source_id, created_at) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?2)').bind(uid, id, io.now()));
      keep.push(id);
    }
  }
  if (on) st.push(io.env.DB.prepare('INSERT INTO dm_users (user_id, created_at) VALUES (?1, ?2) ON CONFLICT (user_id) DO NOTHING').bind(uid, io.now()));
  if (st.length) await io.env.DB.batch(st);
  return keep;
}

// "DM me": a short DM says it works (and checks the DMs are open)
async function dmHello(io, cfg, uid, picks) {
  const ch = await io.dc('POST', '/users/@me/channels', { recipient_id: uid });
  if (!ch.ok || !ch.data?.id) return { ok: false, closed: ch.code === CANNOT_DM || ch.status === 403, why: explain(ch) };
  const names = picks.has(ALL) ? 'every game on the picker' : cfg.games.filter((x) => picks.has(x.id)).map((x) => x.short || x.name).join(', ') || 'the games you pick next';
  const r = await io.dc('POST', `/channels/${ch.data.id}/messages`, { content: `📩 **PatchPing will DM you** the updates of the games you pick on the game picker (now: ${safe(names)}). Remove the ${emojiShow(cfg.dmEmoji)} reaction to stop.`, allowed_mentions: { parse: [] } });
  if (!r.ok) return { ok: false, closed: r.code === CANNOT_DM || r.status === 403, why: explain(r) };
  await io.env.DB.prepare('INSERT INTO dm_users (user_id, dm_channel_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (user_id) DO UPDATE SET dm_channel_id = ?2, blocked_at = NULL').bind(uid, ch.data.id, io.now()).run();
  return { ok: true };
}

// ---- a reaction on the picker. ev = { add, channel, message, user, emoji: { id, name }, name?, bot?, staff? }
// → what happened (for the tests and the listener's counts)
export async function onReaction(io, cfg, ev) {
  const { env, q } = io, now = io.now();
  if (!cfg?.message || ev.message !== cfg.message) return { skip: 'not the picker' };
  if (ev.user === env.APP_ID || ev.bot) return { skip: 'a bot' }; // its own reactions (and other bots'): never acted on
  const t = targetOf(cfg, ev.emoji);
  if (!t) { if (ev.add) q.removeUser(ev.channel, ev.message, ev.emoji, ev.user); return { skip: 'not a picker reaction', removed: !!ev.add }; }
  const row = await getPicks(env, cfg.gid, ev.user);
  const picks = readPicks(row);
  if (t.type === 'dm') return dmReaction(io, cfg, ev, row);

  const locked = cfg.lock && !ev.staff && row?.first_at != null && now - row.first_at >= LOCK_GRACE;
  if (locked) {
    const matches = t.type === 'all' ? picks.has(ALL) : picks.has(t.game.id);
    if (ev.add && !matches) q.removeUser(ev.channel, ev.message, ev.emoji, ev.user);
    return { locked: true, undone: !!ev.add && !matches, picks: [...picks] };
  }
  let next = new Set(picks), silly = false;
  const tidy = []; // this member's reactions the bot removes
  if (t.type === 'game') {
    if (ev.add) {
      if (picks.has(ALL)) { next = new Set([t.game.id]); tidy.push(cfg.allEmoji); } // on All and picks a game: just the games they pick from now on
      else next.add(t.game.id);
      if (everyGame(cfg, next)) { silly = true; next = new Set([ALL]); for (const x of cfg.games) tidy.push(x.emoji); }
    } else {
      if (!picks.has(t.game.id)) return { skip: 'not picked', picks: [...picks] }; // e.g. the bot just removed it (a swap to All, the lock)
      next.delete(t.game.id);
    }
  } else if (ev.add) { next = new Set([ALL]); for (const x of cfg.games) if (picks.has(x.id)) tidy.push(x.emoji); }
  else { if (!picks.has(ALL)) return { skip: 'not on All', picks: [...picks] }; next = new Set(); }

  const before = rolesOf(cfg, picks), after = rolesOf(cfg, next);
  const add = after.filter((r) => !before.includes(r));
  const again = t.type === 'game' ? t.game.role : cfg.allRole; // reacting again makes sure they have it
  if (ev.add && after.includes(again) && !add.includes(again)) add.push(again);
  const remove = before.filter((r) => !after.includes(r));
  const dmGames = row?.dm ? await syncDm(io, cfg, ev.user, next, row, true) : undefined;
  await savePicks(env, cfg.gid, ev.user, row, { picks: next, dm: !!row?.dm, dmGames, firstAt: row?.first_at ?? now, name: ev.name }, now);
  const roles = await applyRoles(io, cfg, ev.user, add, remove);
  for (const e of tidy) q.removeUser(ev.channel, ev.message, e, ev.user);
  return { picks: [...next], add, remove, silly, tidied: tidy.length, failed: roles.failed };
}

async function dmReaction(io, cfg, ev, row) {
  if (ev.add && row?.dm) return { dm: 'already' };
  if (!ev.add && !row?.dm) return { skip: 'DM was off' };
  const r = await setDmFor(io, cfg, ev.user, ev.add, { name: ev.name });
  if (!r.ok) { io.q.removeUser(ev.channel, ev.message, ev.emoji, ev.user); return { dm: 'closed', removed: true }; } // the least noise: no message in the channel
  return { dm: ev.add ? 'on' : 'off', games: r.games };
}

// "DM me" for a member (the reaction, or /games): on = a short DM checks their DMs are open, then the games they pick
// also come to their DMs; closed DMs = it stays off and the reason is logged. → { ok, closed?, why?, games }
export async function setDmFor(io, cfg, uid, on, { name = null } = {}) {
  const { env } = io, now = io.now();
  const row = await getPicks(env, cfg.gid, uid);
  const picks = readPicks(row);
  if (on) {
    let ok = { ok: true };
    if (await cooldown(env, `pdm:${cfg.gid}:${uid}`, DM_GAP, now)) ok = await dmHello(io, cfg, uid, picks);
    else { const u = await env.DB.prepare('SELECT blocked_at, dm_channel_id FROM dm_users WHERE user_id = ?1').bind(uid).first(); if (!u?.dm_channel_id || u.blocked_at) ok = { ok: false, closed: true, why: 'DMs closed' }; }
    if (!ok.ok) {
      await failureStmt(env, { guild: cfg.gid, user: uid, error: `A member's "DM me" stayed off: ${ok.closed ? 'their DMs are closed to PatchPing' : ok.why}.` }, now).run();
      return ok;
    }
  }
  const dmGames = await syncDm(io, cfg, uid, picks, row, on);
  await savePicks(env, cfg.gid, uid, row, { picks, dm: on, dmGames, firstAt: row?.first_at ?? null, name, by: row?.by_staff || null }, now);
  return { ok: true, games: dmGames };
}

// picks are final for this member now (the lock is on and their first pick is older than LOCK_GRACE)
export const isLocked = (cfg, row, now = Date.now()) => !!cfg.lock && row?.first_at != null && now - row.first_at >= LOCK_GRACE;

// ---- staff: set a member's picks (the dashboard, /updates picks). Not bound by the lock. Picking every game = All.
// Their reactions that no longer match are removed (a bot can't add a reaction for someone).
export async function setPicks(io, cfg, uid, wanted, { by = null, name = null } = {}) {
  const now = io.now();
  const row = await getPicks(io.env, cfg.gid, uid);
  const picks = readPicks(row);
  const ids = new Set(cfg.games.map((x) => x.id));
  let next = new Set(wanted.includes(ALL) && cfg.allRole ? [ALL] : wanted.filter((x) => ids.has(x)));
  if (everyGame(cfg, next)) next = new Set([ALL]);
  const before = rolesOf(cfg, picks), after = rolesOf(cfg, next);
  const add = after.filter((r) => !before.includes(r)), remove = before.filter((r) => !after.includes(r));
  const dmGames = row?.dm ? await syncDm(io, cfg, uid, next, row, true) : undefined;
  await savePicks(io.env, cfg.gid, uid, row, { picks: next, dm: !!row?.dm, dmGames, firstAt: row?.first_at ?? now, name, by }, now);
  const roles = await applyRoles(io, cfg, uid, add, remove);
  if (cfg.message && cfg.channel) {
    for (const x of cfg.games) if (picks.has(x.id) && !next.has(x.id)) io.q.removeUser(cfg.channel, cfg.message, x.emoji, uid);
    if (picks.has(ALL) && !next.has(ALL)) io.q.removeUser(cfg.channel, cfg.message, cfg.allEmoji, uid);
  }
  return { ok: true, picks: [...next], add, remove, failed: roles.failed };
}

// ---- the bot's own reactions on the picker: one per game (+ All, + DM me), in order; any other reaction is cleared
export async function syncReactions(io, cfg) {
  if (!cfg.message || !cfg.channel) return { ok: false, error: 'not posted' };
  const m = await io.dc('GET', `/channels/${cfg.channel}/messages/${cfg.message}`);
  if (!m.ok) return { ok: false, error: explain(m), status: m.status };
  const want = [...cfg.games.map((x) => x.emoji), ...(cfg.allRole ? [cfg.allEmoji] : []), ...(cfg.dm ? [cfg.dmEmoji] : [])];
  const keys = new Set(want.map(keyOf));
  const have = Array.isArray(m.data?.reactions) ? m.data.reactions : [];
  const mine = new Set(have.filter((r) => r.me).map((r) => emojiKey(r.emoji)));
  const jobs = [];
  for (const r of have) {
    if (keys.has(emojiKey(r.emoji))) continue;
    jobs.push(io.q.clearEmoji(cfg.channel, cfg.message, r.emoji).then((x) => (x.ok || !r.me ? x : io.q.removeOwn(cfg.channel, cfg.message, r.emoji))).then((x) => ({ x, kind: 'removed' })));
  }
  for (const e of want) if (!mine.has(keyOf(e))) jobs.push(io.q.addOwn(cfg.channel, cfg.message, e).then((x) => ({ x, kind: 'added' })));
  const done = await Promise.all(jobs);
  const failed = done.filter((d) => !d.x.ok);
  return { ok: !failed.length, added: done.filter((d) => d.kind === 'added' && d.x.ok).length, removed: done.filter((d) => d.kind === 'removed' && d.x.ok).length, failed: failed.length, error: failed[0] ? explain(failed[0].x) : null };
}

// the listener does the reactions when there is one (env.GATEWAY: its line is the only one), else here
export async function syncSomewhere(io, gid) {
  if (io.env.GATEWAY) {
    try {
      const r = await io.env.GATEWAY.get(io.env.GATEWAY.idFromName('gateway')).fetch(`https://gateway/panel?g=${gid}`, { method: 'POST' });
      if (r.ok) return await r.json();
    } catch (e) { console.error('picker sync via the listener', e?.message || e); }
  }
  const r = await syncReactions(io, await panelConfig(io.env, gid));
  await io.q.idle();
  return r;
}
// a member's picks set by staff: through the listener too (one member's changes, one at a time)
export async function setPicksSomewhere(io, gid, uid, picks, opts = {}) {
  if (io.env.GATEWAY) {
    try {
      const r = await io.env.GATEWAY.get(io.env.GATEWAY.idFromName('gateway')).fetch('https://gateway/picks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ g: gid, u: uid, picks, by: opts.by || null, name: opts.name || null }) });
      if (r.ok) return await r.json();
    } catch (e) { console.error('picks via the listener', e?.message || e); }
  }
  const r = await setPicks(io, await panelConfig(io.env, gid), uid, picks, opts);
  await io.q.idle();
  return r;
}
// tell the listener a server's picker settings changed (it keeps them a minute otherwise)
export async function forgetSomewhere(env, gid) {
  if (!env.GATEWAY) return;
  try { await env.GATEWAY.get(env.GATEWAY.idFromName('gateway')).fetch(`https://gateway/forget?g=${gid}`, { method: 'POST' }); } catch { /* within a minute anyway */ }
}

// ---- "make it for me": the update channel. @everyone can read and react but not write (no threads either); the
// bot can post, embed, react and tidy reactions. Only permissions the bot has itself are set (Discord refuses others).
const P = PERMS;
export const EVERYONE_ALLOW = P.VIEW_CHANNEL | P.READ_MESSAGE_HISTORY | P.ADD_REACTIONS;
export const EVERYONE_DENY = P.SEND_MESSAGES | P.CREATE_PUBLIC_THREADS | P.CREATE_PRIVATE_THREADS | P.SEND_MESSAGES_IN_THREADS;
export const BOT_ALLOW = P.VIEW_CHANNEL | P.SEND_MESSAGES | P.EMBED_LINKS | P.ADD_REACTIONS | P.READ_MESSAGE_HISTORY | P.MANAGE_MESSAGES;
export function channelOverwrites(gid, botId, perms = null) {
  const mask = perms == null || (BigInt(perms) & P.ADMINISTRATOR) ? -1n : BigInt(perms);
  return [
    { id: gid, type: 0, allow: String(EVERYONE_ALLOW & mask), deny: String(EVERYONE_DENY & mask) },
    { id: botId, type: 1, allow: String(BOT_ALLOW & mask), deny: '0' },
  ];
}
export const CHANNEL_TOPIC = 'Game updates from PatchPing. React on the game picker to get pinged for the games you play.';
const refused = (r, perm) => (r.code === MISSING_PERMS || r.status === 403 ? { ok: false, missing: [perm], error: explain(r) } : { ok: false, error: explain(r) });

// → { ok, channel, existed?, category? } | { ok: false, missing?, error }
export async function makeChannel(io, gid, { category = false, name = 'game-updates', perms = null } = {}) {
  const { env, dc } = io;
  if (missingOf(perms, ['MANAGE_CHANNELS']).length) return { ok: false, missing: ['MANAGE_CHANNELS'] };
  const row = await getPanel(env, gid);
  if (row?.made_channel_id) { // made before and still there: that one (pressing the button twice makes one channel)
    const c = await dc('GET', `/channels/${row.made_channel_id}`);
    if (c.ok) { await ensureGuild(env, gid, c.data.id); await setGuildChannel(env, gid, c.data.id); return { ok: true, channel: c.data.id, existed: true }; }
  }
  let parent = null;
  if (category) {
    const c = await dc('POST', `/guilds/${gid}/channels`, { name: 'Game updates', type: 4 });
    if (!c.ok) return refused(c, 'MANAGE_CHANNELS');
    parent = c.data.id;
  }
  perms = (await botPerms(dc, env, gid)) ?? perms; // the server-wide ones (the overwrites can't go past them)
  const clean = String(name || 'game-updates').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'game-updates';
  const r = await dc('POST', `/guilds/${gid}/channels`, { name: clean, type: 0, topic: CHANNEL_TOPIC, ...(parent ? { parent_id: parent } : {}), permission_overwrites: channelOverwrites(gid, env.APP_ID, perms) });
  if (!r.ok) return refused(r, 'MANAGE_CHANNELS');
  await ensureGuild(env, gid, r.data.id);
  await setGuildChannel(env, gid, r.data.id);
  await savePanel(env, gid, { made_channel_id: r.data.id });
  return { ok: true, channel: r.data.id, category: parent };
}

// ---- "make it for me": a role per game ("Fortnite updates") and the All role ("All game updates"). A role of the
// same name that is already there is used instead (pressing twice makes nothing twice). Mentionable when the bot
// can't mention every role itself (else update posts couldn't ping it).
// games: game objects (serverGames / panelConfig) → { ok, made: [names], reused: [names], failed: [], mentionable }
export async function makeRoles(io, gid, { games = [], all = false, perms = null } = {}) {
  const { env, dc } = io;
  if (missingOf(perms, ['MANAGE_ROLES']).length) return { ok: false, missing: ['MANAGE_ROLES'] };
  const list = await dc('GET', `/guilds/${gid}/roles`);
  if (!list.ok) return { ok: false, error: explain(list) };
  const roles = Array.isArray(list.data) ? [...list.data] : [];
  const mentionable = perms == null ? true : !has(perms, 'MENTION_EVERYONE');
  const out = { ok: true, made: [], reused: [], failed: [], mentionable, roles: {} };
  const one = async (name, color) => {
    const found = roles.find((r) => !r.managed && r.id !== gid && String(r.name).toLowerCase() === name.toLowerCase());
    if (found) { out.reused.push(name); return found.id; }
    const r = await dc('POST', `/guilds/${gid}/roles`, { name, color: color || 0, mentionable, hoist: false, permissions: '0' });
    if (!r.ok) { if (r.code === MISSING_PERMS || r.status === 403) { out.ok = false; out.missing = ['MANAGE_ROLES']; } else out.failed.push(`${name}: ${explain(r)}`); return null; }
    roles.push(r.data); out.made.push(name);
    return r.data.id;
  };
  for (const g of games) {
    if (out.missing) break;
    const id = await one(clip(`${g.short || g.name} updates`, 100), g.color);
    if (id) { await setSub(env, gid, g.id, { role: id }); out.roles[g.id] = id; }
  }
  if (all && !out.missing) {
    const p = await getPanel(env, gid);
    const still = p?.all_role_id && roles.some((r) => r.id === p.all_role_id);
    const id = still ? p.all_role_id : await one('All game updates', COLOR);
    if (id && !still) await savePanel(env, gid, { all_role_id: id });
    if (id) out.roles[ALL] = id;
  }
  return out;
}

// ---- post the picker, or update it where it is. Idempotent: a second run edits the same message.
// opts: { channel (default: where it is, else the update channel; none at all = one is made), perms (the bot's, for
// plain "missing X" answers), roles (true: make the missing game roles and the All role first) }
export async function postPanel(io, gid, { channel = null, perms = null, roles = true } = {}) {
  const { env, dc } = io;
  let cfg = await panelConfig(env, gid);
  const out = { ok: true, made: null, madeChannel: null, warn: permNames(missingOf(perms, PICKER_WANTS)) };
  let target = channel || cfg.channel || cfg.updateChannel;
  if (!target) {
    const mc = await makeChannel(io, gid, { perms });
    if (!mc.ok) return mc;
    target = mc.channel; out.madeChannel = target;
    cfg = await panelConfig(env, gid);
  }
  const miss = missingOf(perms, PICKER_NEEDS);
  if (miss.length) return { ok: false, missing: miss };
  if (roles && (cfg.noRole.length || !cfg.allRole)) {
    const m = await makeRoles(io, gid, { games: cfg.noRole, all: true, perms });
    if (m.missing) return { ok: false, missing: m.missing };
    out.made = m;
    cfg = await panelConfig(env, gid);
  }
  if (!cfg.games.length) return { ok: false, error: cfg.noRole.length ? 'the games on it have no role yet' : 'no game is on for this server yet (turn some on with /updates games, or on the website)' };
  const body = { embeds: [panelEmbed(cfg)], allowed_mentions: { parse: [] } };
  let message = null;
  if (cfg.message && cfg.channel === target) {
    const r = await dc('PATCH', `/channels/${target}/messages/${cfg.message}`, body);
    if (r.ok) message = cfg.message;
    else if (r.status !== 404) return refused(r, 'SEND_MESSAGES');
  }
  if (!message) {
    const r = await dc('POST', `/channels/${target}/messages`, body);
    if (!r.ok) return refused(r, 'SEND_MESSAGES');
    message = r.data.id; out.created = true;
    if (cfg.message && cfg.channel && cfg.channel !== target) await dc('DELETE', `/channels/${cfg.channel}/messages/${cfg.message}`); // the old one, best effort
  }
  await savePanel(env, gid, { channel_id: target, message_id: message });
  out.channel = target; out.message = message;
  out.sync = await syncSomewhere(io, gid);
  out.cfg = await panelConfig(env, gid);
  return out;
}
// after a change (settings, a game's role, games switched on or off): a posted picker is updated in place.
// roles: true also makes the roles of games newly on it (only when a picker is already posted).
export async function refreshPanel(io, gid, { roles = false, perms = null } = {}) {
  await forgetSomewhere(io.env, gid);
  const cfg = await panelConfig(io.env, gid);
  if (!cfg.message) return { ok: true, posted: false };
  return postPanel(io, gid, { roles: roles && (cfg.noRole.length > 0 || !cfg.allRole), perms });
}
