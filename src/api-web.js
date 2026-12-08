// Web round 3 (08/12, the owner: "add the controls to the website, it's still bland, lacking features and buttons"):
// what the website needed on top of src/api.js so that everything staff do with /updates, and everything members do
// with /mysettings, can be done on the site too. Same auth as the rest (src/api.js auth()):
//   /api/manage/*   a server link (kind 'g', from /updates web or "Your servers"). The two "danger zone" actions also
//                   ask Discord again, right then, whether the person the link was made for still manages the server
//                   (Manage Server / Administrator / owner; or the bot's owner, OWNER_ID), like /api/session/leave.
//   /api/me/*       a personal link (kind 'u'): only ever that person's own settings. Changing their picks or pings in
//                   a server first asks Discord whether they are a member there (the bot reads the member).
// Every change goes through the same code as the commands (src/panel.js: one role PATCH per change, healed later when
// Discord didn't take it), with the same waits: test DM 30 s, Ping me here 5 s, re-send a minute (src/api.js).
import { makeDiscord, explain } from './discord.js';
import { PERMS, PERM_NAMES, reinviteUrl, siteOf } from './site.js';
import { serverGames, cooldown, getGuild } from './store.js';
import { json, ID, parse } from './util.js';
import { managesNow, sessionOf } from './auth.js';
import { isOwner, leaveServer, leavePlanText, KEEP_DAYS } from './server.js';
import { madePlan, cleanText } from './cleanup.js';
import { dmsOff, serverDmsOff, mutedList, unmuteGame } from './dm.js';
import { sendTestDm, sourceFor, TEST_GAP, PING_GAP } from './interactions.js';
import { ALL, LOCK_GRACE, makeIo, panelConfig, getPicks, isLocked, setPicksSomewhere, setPingsFor, setDmFor, refreshPanel } from './panel.js';

const isId = (s) => ID.test(String(s ?? ''));
const bad = (error, status = 400, extra = {}) => json({ error, ...extra }, status);
export const OFF_WEB = 'Your DMs from PatchPing are off (you pressed Stop these DMs). Turn them back on above (or with /mysettings in Discord), then try again.';
export const DANGER_GAP = 10000; // leave / reset: one every 10 s per server (a double click does nothing twice)
export const PICK_GAP = 2000; // a member's picks from the website: one change every 2 s per server
export const SERVER_GAP = 5000; // GET /api/me/server: Discord is asked at most once every 5 s per person and server
const seen = new Map(); // `${uid}:${gid}` → { at, view } (this Worker instance; at most 500 kept)
const remember = (k, view) => { seen.delete(k); seen.set(k, { at: Date.now(), view }); if (seen.size > 500) seen.delete(seen.keys().next().value); };
export const forgetMemberCache = () => seen.clear(); // tests

// ---- what the bot may do in the server (the server-wide permissions of its roles), for the dashboard's "missing
// permission" notes: each control says which one it needs. Channel overrides can still take one away in a channel.
export const WATCHED = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'EMBED_LINKS', 'ADD_REACTIONS', 'READ_MESSAGE_HISTORY', 'MANAGE_MESSAGES', 'MANAGE_CHANNELS', 'MANAGE_ROLES', 'PIN_MESSAGES', 'MENTION_EVERYONE'];
const NAMES = { ...PERM_NAMES, MENTION_EVERYONE: 'Mention @everyone, @here and All Roles' };
export function botView(env, m, gid) {
  const known = m?.perms != null;
  const p = known ? BigInt(m.perms) : 0n;
  const admin = known && (p & PERMS.ADMINISTRATOR) !== 0n;
  const perms = Object.fromEntries(WATCHED.map((k) => [k, known ? admin || (p & PERMS[k]) !== 0n : null]));
  return {
    name: m?.botName || 'PatchPing', avatar: m?.botAvatar || null, admin,
    perms, names: Object.fromEntries(WATCHED.map((k) => [k, NAMES[k] || k])),
    // "Mention All Roles" is optional (roles PatchPing makes are mentionable without it)
    missing: WATCHED.filter((k) => k !== 'MENTION_EVERYONE' && perms[k] === false).map((k) => NAMES[k] || k),
    reinvite: env.APP_ID ? reinviteUrl(env.APP_ID, gid) : null,
  };
}

// ---- the numbers on the dashboard: who follows which game (counts only, never who), the last post
export async function serverStats(env, gid) {
  const [picks, tot, dm, last] = await env.DB.batch([
    env.DB.prepare('SELECT j.value AS id, COUNT(*) AS n FROM panel_picks p, json_each(p.picks) j WHERE p.guild_id = ?1 GROUP BY j.value').bind(gid),
    env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(dm), 0) AS dms, COALESCE(SUM(pings_off), 0) AS quiet FROM panel_picks WHERE guild_id = ?1').bind(gid),
    env.DB.prepare('SELECT source_id AS id, COUNT(*) AS n FROM dm_subs WHERE via_server = ?1 GROUP BY source_id').bind(gid),
    env.DB.prepare("SELECT MAX(sent_at) AS at, COUNT(*) AS n FROM deliveries WHERE guild_id = ?1 AND kind = 'channel' AND status = 'sent'").bind(gid),
  ]);
  const by = Object.fromEntries((picks.results || []).map((r) => [r.id, r.n]));
  const t = tot.results?.[0] || {};
  return {
    members: t.n || 0, dms: t.dms || 0, pingsOff: t.quiet || 0, onAll: by[ALL] || 0,
    followers: Object.fromEntries(Object.entries(by).filter(([k]) => k !== ALL)),
    dmFollowers: Object.fromEntries((dm.results || []).map((r) => [r.id, r.n])),
    lastPost: last.results?.[0]?.at || null, posts: last.results?.[0]?.n || 0,
  };
}

// does the person this link was made for still manage the server, right now? (the owner of the bot may too)
async function stillStaff(env, a) {
  const by = a.link.by;
  if (!isId(by)) return { error: bad('This link has no person attached. Run /updates web again (or open the dashboard from Your servers).', 403) };
  if (isOwner(env, by)) return { by };
  const live = await managesNow(env, a.guild.id, by);
  if (!live.ok && live.why === 'bot') return { error: bad("PatchPing isn't in this server any more.", 409, { code: 'gone' }) };
  if (!live.ok) return { error: bad("Discord says you can't manage this server any more (Manage Server or Administrator is needed).", 403) };
  return { by };
}

// ---- /api/manage/*: the new staff controls → a Response, or null (not one of these)
export async function manageExtra(env, a, p, method, body, url) {
  const gid = a.guild.id;
  if (method !== 'POST') return null;
  if (p === '/test-dm') { // { id? }: "Send me a test DM" (= /updates test where:dm used in this server)
    const uid = a.link.by;
    if (!isId(uid)) return bad('This link has no person attached, so there is nobody to DM. Use /updates test where:dm in Discord.');
    if (body.id != null && typeof body.id !== 'string') return bad('Unknown game.', 404);
    const gm = body.id ? (await serverGames(env, gid)).find((g) => g.id === body.id) : null;
    if (body.id && !gm) return bad('Unknown game.', 404);
    if (await dmsOff(env, uid)) return bad(OFF_WEB.replace('above', 'on your personal page'), 409, { off: true });
    if (await serverDmsOff(env, gid)) return bad('DMs from this server are off (the DMs section), so no test DM is sent from here. Turn them on first.', 409, { serverOff: true });
    if (!(await cooldown(env, 'dmtest:' + uid, TEST_GAP))) return bad('One test DM every 30 seconds, please.', 429);
    const r = await sendTestDm(env, makeDiscord(env), uid, gm ? await sourceFor(env, gm.id) : null, siteOf(env, url.origin), Date.now(), gid);
    if (r.off) return bad(OFF_WEB, 409, { off: true });
    if (r.serverOff) return bad(r.error, 409, { serverOff: true });
    return r.ok ? json({ ok: true }) : bad(r.error, 502, { closed: !!r.closed });
  }
  if (p === '/leave') { // { confirm: true }: PatchPing leaves this server (= /updates leave); settings kept 30 days
    if (body.preview === true) { // 08/12: what leaving would delete (the confirm shows it); nothing changes
      const plan = await madePlan(env, gid);
      return json({ plan: { channels: plan.channels.map((c) => c.name), roles: plan.roles.length, picker: !!plan.picker, unsure: plan.unsure }, text: leavePlanText(plan).replace(/\*\*/g, '').replace(/`/g, '') });
    }
    if (body.confirm !== true) return bad('Confirm first: PatchPing only leaves after you confirm.', 400, { code: 'confirm' });
    const s = await stillStaff(env, a);
    if (s.error) return s.error;
    if (!(await cooldown(env, 'danger:' + gid, DANGER_GAP))) return bad('One moment: the last change is still being made.', 429);
    const r = await leaveServer(env, makeDiscord(env), gid, { by: s.by });
    if (!r.ok) return bad(`PatchPing couldn't leave: ${r.error}. ${r.clean ? cleanText(r.clean) || 'Nothing changed.' : 'Nothing changed.'}`, r.more ? 409 : 502, { clean: r.clean || null, ...(r.more ? { code: 'more' } : {}) });
    return json({ ok: true, until: r.until, days: KEEP_DAYS, clean: r.clean || null, text: r.clean ? cleanText(r.clean) : '' });
  }
  if (p === '/reset') { // { confirm: true, scope: 'switches' | 'everything' }
    if (body.confirm !== true) return bad('Confirm first: nothing is reset until you confirm.', 400, { code: 'confirm' });
    const scope = body.scope === 'everything' ? 'everything' : body.scope === 'switches' ? 'switches' : null;
    if (!scope) return bad('scope: "switches" or "everything"');
    const s = await stillStaff(env, a);
    if (s.error) return s.error;
    if (!(await cooldown(env, 'danger:' + gid, DANGER_GAP))) return bad('One moment: the last change is still being made.', 429);
    const now = Date.now();
    const st = [
      env.DB.prepare('UPDATE guilds SET dms_off = 0, pings_off = 0, updated_at = ?2 WHERE id = ?1').bind(gid, now),
      // switches: only the switches (server DMs and pings; the picker's lock, DM me, ping All, staff role)
      env.DB.prepare('UPDATE panels SET lock = 0, button = 0, dm = 1, ping_all = 1, staff_role_id = NULL, updated_at = ?2 WHERE guild_id = ?1').bind(gid, now),
    ];
    if (scope === 'everything') { // + every game off, its own channel, ping role, picker reaction and "on the picker";
      // the update channel, the All games role and the picker's own reactions. Nothing is deleted in Discord.
      st.push(env.DB.prepare('UPDATE subs SET enabled = 0, channel_id = NULL, role_id = NULL, emoji = NULL, on_panel = 1, updated_at = ?2 WHERE guild_id = ?1').bind(gid, now));
      st.push(env.DB.prepare('UPDATE panels SET all_role_id = NULL, all_emoji = NULL, dm_emoji = NULL, updated_at = ?2 WHERE guild_id = ?1').bind(gid, now));
      st.push(env.DB.prepare('UPDATE guilds SET channel_id = NULL, updated_at = ?2 WHERE id = ?1').bind(gid, now));
    }
    await env.DB.batch(st);
    try { await refreshPanel(makeIo(env, makeDiscord(env)), gid); } catch (e) { console.error('picker refresh after reset', e?.message || e); }
    return json({ ok: true, scope });
  }
  return null;
}

// ---- /api/me/*: a member's own settings in the servers they share with PatchPing
const memberName = (m) => m?.nick || m?.user?.global_name || m?.user?.username || null;
// the servers to list: where they picked games (saved), and (signed in as the same person) every server they are in;
// only servers PatchPing is in now. → [{ id, name, icon }]
async function memberServerList(env, uid, request) {
  const rows = ((await env.DB.prepare('SELECT p.guild_id FROM panel_picks p JOIN guilds g ON g.id = p.guild_id WHERE p.user_id = ?1 AND g.removed_at IS NULL ORDER BY p.updated_at DESC LIMIT 50').bind(uid).all()).results) || [];
  const out = new Map(rows.map((r) => [r.guild_id, { id: r.guild_id, name: null, icon: null }]));
  const s = request ? await sessionOf(request, env) : null;
  if (s && s.user_id === uid && s.memberGuilds.length) {
    const ids = s.memberGuilds.map((g) => g.id).filter(isId).slice(0, 200), here = new Set();
    for (let n = 0; n < ids.length; n += 90) {
      const part = ids.slice(n, n + 90);
      const r = await env.DB.prepare(`SELECT id FROM guilds WHERE removed_at IS NULL AND id IN (${part.map((_, k) => '?' + (k + 1)).join(', ')})`).bind(...part).all();
      for (const x of r.results || []) here.add(x.id);
    }
    for (const g of s.memberGuilds) if (here.has(g.id)) out.set(g.id, { id: g.id, name: g.name, icon: g.icon ? `/api/img/guild/${g.id}/${g.icon}` : null });
  }
  return [...out.values()].slice(0, 50);
}

// one server, as the member sees it: asks Discord (the server and the member: 2 calls) → { error } | { ...view }
// "PatchPing isn't there" and "you aren't a member" get the same answer: the page can't be used to find out which
// servers PatchPing is in
const NOT_THERE = () => bad("PatchPing isn't in that server, or you aren't a member there.", 404, { code: 'gone' });
async function memberServer(env, uid, gid) {
  const g = await getGuild(env, gid);
  if (!g || g.removed_at) return { error: NOT_THERE() };
  const dc = makeDiscord(env);
  const [gs, mm] = await Promise.all([dc('GET', `/guilds/${gid}`), dc('GET', `/guilds/${gid}/members/${uid}`)]);
  if (!gs.ok || mm.status === 404 || mm.status === 403) return { error: NOT_THERE() };
  if (!mm.ok) return { error: bad(`Discord couldn't be reached (${explain(mm)}). Try again in a moment.`, 502) };
  const list = await serverGames(env, gid);
  const cfg = await panelConfig(env, gid, list);
  const row = await getPicks(env, gid, uid);
  const roles = Array.isArray(mm.data?.roles) ? mm.data.roles.map(String) : [];
  let perm = 0n;
  const byRole = new Map((gs.data?.roles || []).map((r) => { try { return [r.id, BigInt(r.permissions || '0')]; } catch { return [r.id, 0n]; } }));
  perm |= byRole.get(gid) || 0n; for (const r of roles) perm |= byRole.get(r) || 0n;
  const staff = gs.data?.owner_id === uid || (perm & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n || (!!cfg.staffRole && roles.includes(cfg.staffRole));
  const icons = new Map(list.map((x) => [x.id, x]));
  const picks = parse(row?.picks, []);
  const icon = /^(a_)?[0-9a-f]{32}$/.test(gs.data?.icon || '') ? `/api/img/guild/${gid}/${gs.data.icon}` : null;
  return {
    cfg, row, name: memberName(mm.data), roles, staff,
    view: {
      id: gid, name: String(gs.data?.name || 'Server'), icon,
      games: cfg.games.map((x) => ({ id: x.id, name: x.name, short: x.short, emoji: x.emoji, color: x.color, icon: icons.get(x.id)?.icon || null, art: icons.get(x.id)?.art || null })),
      all: cfg.allRole ? { emoji: cfg.allEmoji } : null,
      picks, dm: !!row?.dm, dmShown: cfg.dm, serverDmsOff: cfg.serverDmsOff, serverPingsOff: cfg.pingsOff,
      pingsOff: !!row?.pings_off, lock: cfg.lock, lockMinutes: LOCK_GRACE / 60000,
      locked: isLocked(cfg, row) && !staff, staff, posted: !!cfg.message,
    },
  };
}

export async function meExtra(env, a, p, method, body, url, request) {
  const uid = a.link.id;
  if (method === 'GET' && p === '/servers') return json({ servers: await memberServerList(env, uid, request) });
  if (method === 'GET' && p === '/server') {
    const gid = String(url.searchParams.get('g') || '');
    if (!isId(gid)) return bad('Pick a server.');
    // each person and server: Discord is asked at most once every SERVER_GAP; in between, the last answer (this Worker
    // instance's copy, also refreshed by their own changes below) or "one moment"
    const k = `${uid}:${gid}`, hit = seen.get(k);
    if (hit && Date.now() - hit.at < SERVER_GAP) return json({ server: hit.view });
    if (!(await cooldown(env, 'meserver:' + k, SERVER_GAP))) return bad('One moment, please: try again in a few seconds.', 429);
    const s = await memberServer(env, uid, gid);
    if (s.error) return s.error;
    remember(k, s.view);
    return json({ server: s.view });
  }
  if (method !== 'POST') return null;
  if (p === '/unmute') { // { id }: a game they muted with the button under an update DM comes back to their DMs
    if (typeof body.id !== 'string' || body.id.length > 120) return bad('Unknown game.', 404);
    if (!(await unmuteGame(env, uid, body.id))) return bad("That game isn't muted.", 404);
    return json({ ok: true, muted: await mutedList(env, uid) });
  }
  if (p !== '/picks' && p !== '/pings' && p !== '/dmme') return null;
  const gid = String(body.guild || '');
  if (!isId(gid)) return bad('Pick a server.');
  if (p === '/picks' && (!Array.isArray(body.picks) || body.picks.length > 30 || body.picks.some((x) => typeof x !== 'string'))) return bad('Pick your games.');
  if ((p === '/pings' || p === '/dmme') && typeof body.on !== 'boolean') return bad('on: true or false');
  const s = await memberServer(env, uid, gid);
  if (s.error) return s.error;
  const { cfg } = s;
  if (!cfg.games.length && !cfg.allRole) return bad("This server hasn't set up game roles yet, so there's nothing to pick here. Ask an admin (they post the game picker).", 409);
  const io = makeIo(env, makeDiscord(env));
  const again = async (extra = {}) => { const v = await memberServer(env, uid, gid); if (v.view) remember(`${uid}:${gid}`, v.view); return json({ ok: true, ...extra, server: v.view || null }); };

  if (p === '/picks') { // (= the /mysettings menu, the picker's reactions): one role change, healed if Discord says wait
    if (s.view.locked) return bad("Your picks are locked by the server's staff. Ask a moderator to change them. (Ping me here and DMs still work.)", 403, { code: 'locked' });
    if (!(await cooldown(env, `webpick:${gid}:${uid}`, PICK_GAP))) return bad('One moment: your last change is still being made.', 429);
    const r = await setPicksSomewhere(io, gid, uid, body.picks.map(String), { name: s.name });
    const swapped = (r.picks || []).includes(ALL) && !body.picks.includes(ALL);
    return again({ swapped, note: (r.failed || []).length ? "Saved, but some roles couldn't be changed: tell an admin (PatchPing needs Manage Roles, and its role above the game roles)." : r.heal ? 'Saved. Discord asked PatchPing to slow down, so your roles follow within a few minutes.' : null });
  }
  if (p === '/pings') { // "Ping me here" (= /mysettings pings:on|off): not bound by the lock
    if (!(await cooldown(env, `pingme:${gid}:${uid}`, PING_GAP))) return bad('One moment: your last Ping me here change is still being made. Try again in a few seconds.', 429);
    const r = await setPingsFor(io, cfg, uid, !body.on, { name: s.name });
    const blocked = r.failed.some((f) => f.why === 'perms' || f.why === 'gone');
    return again({ note: blocked ? `Saved, but Discord didn't let PatchPing ${body.on ? 'give your game roles back' : 'take your game roles away'}: tell an admin (PatchPing needs Manage Roles, and its role above the game roles).` : r.heal ? 'Saved. Discord asked PatchPing to slow down, so your roles follow within a few minutes.' : null });
  }
  // /dmme: "DM me my games" for this server (= the 📩 reaction, the /mysettings button): not bound by the lock
  if (!cfg.dm && body.on) return bad(cfg.serverDmsOff ? "DMs from this server are off (the staff's choice). Your own DM games below still come." : "This server's game picker doesn't offer DMs.", 409);
  const r = await setDmFor(io, cfg, uid, body.on, { name: s.name });
  if (!body.on && cfg.message && cfg.channel) { io.q.removeUser(cfg.channel, cfg.message, cfg.dmEmoji, uid); await io.q.idle(); } // their 📩 reaction follows
  if (r.off) return bad(OFF_WEB, 409, { off: true });
  if (r.serverOff) return bad("DMs from this server are off (the staff's choice), so this stays off.", 409);
  if (!r.ok) return bad(r.closed ? 'Your DMs are closed to PatchPing, so this stays off. Allow direct messages from this server (its Privacy Settings), then try again.' : `The DM couldn't be sent: ${r.why}. This stays off.`, 502, { closed: !!r.closed });
  return again({ note: body.on ? 'PatchPing just sent you a short DM: the games you pick here will come to your DMs too.' : null });
}
