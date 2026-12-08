// The game picker (05/12, the owner): a message in a channel where members can't type, listing the games the server
// follows, each with its emoji. Reacting gives that game's role (the role its updates mention); removing the
// reaction takes it back. "All games" gives the All role (update posts mention it too). "DM me" also sends the
// games they pick to their DMs (only if their DMs are open: if not, the reaction is simply removed).
//   Picking EVERY game on the picker = "All games": their game reactions and game roles go, the All role comes.
//   (Discord never lets a bot react for someone, so their own reaction can't be moved onto All.)
//   Lock (off by default): a member's picks are final LOCK_GRACE after their first reaction. After that, a reaction
//   they add is removed again and one they remove changes nothing (they keep the role); only staff (Manage Server,
//   or the staff role) change their picks, from the dashboard or /updates picks. "DM me" stays theirs to change.
//   06/12: a member's roles and reactions FOLLOW their saved picks (one role call per change, 429s waited out), and a
//   change Discord didn't take is tried again until it matches ("to fix", the heal pass): see follow() below.
// Reactions come from the gateway listener (src/gateway.js). Everything here takes `io` = { env, dc, q, now, sleep,
// cap?, touch? }: the database, a Discord caller, a reaction line (src/rq.js), the clock and a sleep (the tests pass
// pretend ones), how long one change may wait for Discord in all, and a note "this member's roles were just written",
// so the listener, the commands and the website share it (and the tests drive it directly).
import { serverGames, getGuild, ensureGuild, setSub, setGuildChannel, failureStmt, cooldown, ensureCatalogSource } from './store.js';
import { BY_ID } from './catalog.js';
import { DEFAULT_EMOJI, POOL, ALL_EMOJI, DM_EMOJI, emojiKey, keyOf, emojiShow, emojiText, emojiPath, parseEmoji } from './emoji.js';
import { PERMS, PERM_NAMES, reinviteUrl } from './site.js';
import { explain, patient, PATIENCE, CANNOT_DM, MISSING_PERMS, UNKNOWN_MEMBER, UNKNOWN_ROLE } from './discord.js';
import { ReactionQueue } from './rq.js';
import { sendDm, dmsOff, mutedGames } from './dm.js';
import { parse, clip, safe, sleep, MINUTE, HOUR } from './util.js';

export const ALL = '*all';
export const LOCK_GRACE = 10 * MINUTE;
export const MAX_REACTIONS = 20; // Discord: at most 20 different reactions on one message
export const DM_GAP = 30000; // one "DM me" hello per member and server every 30 s
const COLOR = 0x5865f2;

// the Worker's io (a command, the website): a change waits at most 20 s for Discord in all (a deferred answer has
// 30 s); what is left is healed by the listener
export const makeIo = (env, dc, q = new ReactionQueue(dc)) => ({ env, dc, q, now: () => Date.now(), sleep, cap: 20000 });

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
const COLS = ['channel_id', 'message_id', 'lock', 'dm', 'ping_all', 'all_role_id', 'all_emoji', 'dm_emoji', 'staff_role_id', 'button', 'made_channel_id', 'picker_channel_id', 'pinned_id', 'pin_tried_id', 'pin_note'];
export async function savePanel(env, gid, patch, now = Date.now()) {
  const keys = Object.keys(patch).filter((k) => COLS.includes(k));
  const val = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v ?? null);
  await env.DB.batch([ // a new picker starts "repaired" (the one-time repair is for pickers posted before 06/12)
    env.DB.prepare('INSERT OR IGNORE INTO panels (guild_id, created_at, updated_at, repaired_at) VALUES (?1, ?2, ?2, ?2)').bind(gid, now),
    ...(keys.length ? [env.DB.prepare(`UPDATE panels SET ${keys.map((k, n) => `${k} = ?${n + 2}`).join(', ')}, updated_at = ?${keys.length + 2} WHERE guild_id = ?1`).bind(gid, ...keys.map((k) => val(patch[k])), now)] : []),
  ]);
  return getPanel(env, gid);
}

// Everything the picker needs, worked out from the database:
//   games    the games shown (on, shown on the picker, with a role and an emoji), at most MAX_REACTIONS - 1 - (dm ? 1 : 0)
//   noRole   games that would be shown but have no role yet (posting the picker makes them)
//   left     games that don't fit (Discord's 20 reactions)
//   all      every game that could be on it, with the emoji it gets (the dashboard's list)
//   shared   06/12: the posted picker is in a channel update posts also go to (each new post pushes it up)
export async function panelConfig(env, gid, list = null) {
  const [row, g] = await Promise.all([getPanel(env, gid), getGuild(env, gid)]);
  const p = row || {};
  // round 2: "DMs from this server: off" (the staff's server switch) hides "DM me" everywhere
  const dm = (row ? !!row.dm : true) && !g?.dms_off;
  const allEmoji = p.all_emoji || ALL_EMOJI, dmEmoji = p.dm_emoji || DM_EMOJI;
  const every = list || (await serverGames(env, gid));
  const posts = new Set([g?.channel_id, ...every.filter((x) => x.enabled).map((x) => x.channel || g?.channel_id)].filter(Boolean));
  const games = every.filter((x) => x.enabled && x.onPanel);
  // a game's own emoji, else its default, else the next free one from the pool: never twice on one picker
  const used = new Set([keyOf(allEmoji), ...(dm ? [keyOf(dmEmoji)] : [])]);
  const all = games.map((x) => { const k = x.emoji && keyOf(x.emoji); if (k && !used.has(k)) { used.add(k); return { ...x, pick: x.emoji, own: true }; } return { ...x, pick: null, own: false }; });
  for (const x of all) if (!x.pick) { const d = DEFAULT_EMOJI[x.id]; x.pick = d && !used.has(keyOf(d)) ? d : POOL.find((c) => !used.has(keyOf(c))) || null; if (x.pick) used.add(keyOf(x.pick)); }
  const cap = MAX_REACTIONS - 1 - (dm ? 1 : 0);
  const fits = all.filter((x) => x.pick).slice(0, cap);
  const view = (x) => ({ id: x.id, name: x.name, short: x.short || null, role: x.role || null, emoji: x.pick, color: x.color ?? null });
  return {
    gid, exists: !!row, channel: p.channel_id || null, message: p.message_id || null, updateChannel: g?.channel_id || null,
    lock: !!p.lock, button: !!p.button, dm, dmSetting: row ? !!row.dm : true, serverDmsOff: !!g?.dms_off, pingsOff: !!g?.pings_off, pingAll: row ? !!row.ping_all : true, allRole: p.all_role_id || null, staffRole: p.staff_role_id || null,
    allEmoji, dmEmoji, madeChannel: p.made_channel_id || null, cap,
    pickerChannel: p.picker_channel_id || null, pinned: !!p.message_id && p.pinned_id === p.message_id, pinNote: p.pin_note || null,
    shared: !!(p.message_id && p.channel_id && posts.has(p.channel_id)),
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
  if (cfg.dm) extra.push(`${emojiShow(cfg.dmEmoji)}  **DM me too**: also get the games you pick in your DMs (every DM has a **Stop these DMs** button). Reaction removed? Your DMs are off or closed: \`/mysettings\` turns them back on`);
  const how = cfg.lock ? `🔒 **You pick once.** Your picks are final ${LOCK_GRACE / MINUTE} minutes after your first reaction; to change them later, ask the staff.` : 'Remove a reaction to stop that game.';
  // 08/12: where a member changes their own things (games, DMs on or off)
  const mine = `⚙️ **Your settings** (your games, DMs on or off): type \`/mysettings\` anywhere${cfg.button ? ', or press **Pick my games**' : ''}.${cfg.lock ? ' Turning DMs on or off always works, even when picks are locked.' : ''}`;
  return {
    title: '🎮 Pick your games',
    description: clip([cfg.button ? 'React to get pinged when a game you play gets an update, or press **Pick my games** below.' : 'React to get pinged when a game you play gets an update.', '', ...lines, ...(extra.length ? ['', ...extra] : []), '', how, mine].join('\n'), 4000),
    color: COLOR,
    footer: { text: cfg.allRole && cfg.games.length >= 2 ? 'PatchPing · picking every game puts you on All games' : 'PatchPing' },
  };
}

// 06/12: the picker message itself: the embed, and a "Pick my games" button that opens the same private menu as /games
// (src/interactions.js, custom_id m:open), for anyone, so a new member needs neither reactions nor the command
export const OPEN_ID = 'm:open';
export const panelBody = (cfg) => ({
  embeds: [panelEmbed(cfg)],
  // 08/12: the button is a setting, hidden by default (an empty list also removes it from a picker already posted)
  components: cfg.button ? [{ type: 1, components: [{ type: 2, style: 1, custom_id: OPEN_ID, label: 'Pick my games', emoji: { name: '🎮' } }] }] : [],
  allowed_mentions: { parse: [] },
});

// ---- a member's picks
export const getPicks = (env, gid, uid) => env.DB.prepare('SELECT * FROM panel_picks WHERE guild_id = ?1 AND user_id = ?2').bind(gid, uid).first();
const readPicks = (row) => new Set(parse(row?.picks, []));
const picksStmt = (env, gid, uid, row, { picks, dm, dmGames, firstAt, name, by = null }, now) =>
  env.DB.prepare(`INSERT INTO panel_picks (guild_id, user_id, name, picks, dm, dm_games, first_at, by_staff, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET name = COALESCE(?3, name), picks = ?4, dm = ?5, dm_games = ?6, first_at = ?7, by_staff = ?8, updated_at = ?9`)
    .bind(gid, uid, name ? clip(name, 80) : null, JSON.stringify([...picks]), dm ? 1 : 0, JSON.stringify(dmGames ?? parse(row?.dm_games, [])), firstAt ?? null, by, now);
const savePicks = (...a) => picksStmt(...a).run();
const rolesOf = (cfg, set) => (set.has(ALL) ? (cfg.allRole ? [cfg.allRole] : []) : cfg.games.filter((x) => set.has(x.id)).map((x) => x.role));
const everyGame = (cfg, set) => !!cfg.allRole && cfg.games.length >= 2 && cfg.games.every((x) => set.has(x.id));
// the picker's roles: every game role on the picker + the All role (only these are ever given or taken by it)
export const pickerRoles = (cfg) => new Set([...cfg.games.map((x) => x.role), cfg.allRole].filter(Boolean));
const sameSet = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const textOf = (e) => (typeof e === 'string' ? e : emojiText({ name: e?.name || '', id: e?.id || null, animated: !!e?.animated }));
const uniqueEmoji = (list) => { const seen = new Set(); return list.filter((e) => { const k = keyOf(e); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
// a reaction of theirs that matches their picks (or "DM me", which is theirs to keep): never removed
function keeps(cfg, picks, e) {
  const t = targetOf(cfg, parseEmoji(e));
  if (!t) return false;
  if (t.type === 'dm') return true;
  return t.type === 'all' ? picks.has(ALL) : picks.has(t.game.id);
}

// ---- 06/12: a member's roles and reactions FOLLOW their saved picks, and heal themselves.
// The owner's report: a swap to All took up to ~17 role calls one by one, Discord answered 429, the rest was just
// marked failed, and the saved picks (written first) and Discord drifted apart for good (each change only looked at
// before → after). Now:
//   roles      reconcileRoles(): the roles they really hold (the reaction event's, else asked) are compared with the
//              roles their picks want, and the difference goes in ONE call (PATCH the member's roles: every role that
//              isn't a picker role is kept exactly). A 429 is waited out as long as Discord says (patient()).
//   reactions  their reactions on the picker stay a subset of their picks (a bot can't add one for them).
//   to fix     the member is marked "to fix" (panel_heal) in the same batch as their new picks, BEFORE Discord is
//              called, and the mark goes once Discord matches. A change that still fails stays marked: the gateway
//              listener tries again (its alarm, the 5-minute cron poke), waiting longer each time, for 24 hours.
export const HEAL_GUARD = 2 * MINUTE; // a change in progress: the heal pass looks at it after this (in case it crashed)
export const HEAL_GIVE_UP = 24 * HOUR;
export const HEAL_BATCH = 10; // members per heal pass
export const healWait = (tries) => Math.min(HOUR, MINUTE * 2 ** Math.max(0, tries - 1));
const REASON = 'PatchPing game picker: the member\'s picks';
export const getHeal = (env, gid, uid) => env.DB.prepare('SELECT * FROM panel_heal WHERE guild_id = ?1 AND user_id = ?2').bind(gid, uid).first();
const healStmt = (env, gid, uid, { mode = 'fix', reactions = [], tries = 0, next, first, error = null }) =>
  env.DB.prepare(`INSERT INTO panel_heal (guild_id, user_id, mode, reactions, tries, next_at, first_at, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET mode = ?3, reactions = ?4, tries = ?5, next_at = ?6, first_at = ?7, error = ?8`)
    .bind(gid, uid, mode, JSON.stringify(reactions), tries, next, first, error ? clip(error, 300) : null);
const unhealStmt = (env, gid, uid) => env.DB.prepare('DELETE FROM panel_heal WHERE guild_id = ?1 AND user_id = ?2').bind(gid, uid);
const whyRole = (r) => (r.code === MISSING_PERMS || r.status === 403 ? 'perms' : r.status === 404 || r.code === UNKNOWN_ROLE || r.status === 400 ? 'gone' : explain(r));
const whyText = (why, role = null) => (why === 'perms' ? `PatchPing needs **Manage Roles**, and its own role must be above ${role ? `<@&${role}>` : 'the game roles'} (Server Settings → Roles: drag PatchPing above the game roles)`
  : why === 'gone' ? `the role ${role ? `<@&${role}> ` : ''}no longer exists (pick or make another one on the dashboard)` : why);
const ioBudget = (io) => ({ left: io.cap ?? PATIENCE });

// a member's picker roles made to match their picks: ONE call. roles = the roles they hold when known (a reaction
// event carries them), else Discord is asked. → { ok, given, taken, failed: [{ role, why }], gone? }
export async function reconcileRoles(io, cfg, uid, picks, { roles = null, budget = ioBudget(io) } = {}) {
  const out = { ok: true, given: [], taken: [], failed: [] };
  const own = pickerRoles(cfg), want = rolesOf(cfg, picks);
  const opt = { nap: io.sleep, budget, reason: REASON };
  let have = Array.isArray(roles) ? roles.map(String) : null;
  if (!have) {
    const m = await patient(io.dc, 'GET', `/guilds/${cfg.gid}/members/${uid}`, undefined, { nap: io.sleep, budget });
    if (m.status === 404 && m.code === UNKNOWN_MEMBER) return { ...out, gone: true };
    if (!m.ok || !Array.isArray(m.data?.roles)) return { ...out, ok: false, failed: [{ role: null, why: explain(m) }] };
    have = m.data.roles.map(String);
  }
  const add = want.filter((r) => !have.includes(r));
  const remove = have.filter((r) => own.has(r) && !want.includes(r));
  if (!add.length && !remove.length) return out;
  const r = await patient(io.dc, 'PATCH', `/guilds/${cfg.gid}/members/${uid}`, { roles: [...have.filter((x) => !remove.includes(x)), ...add] }, opt);
  io.touch?.(cfg.gid, uid);
  if (r.ok) return { ...out, given: add, taken: remove };
  if (r.status === 404 && r.code === UNKNOWN_MEMBER) return { ...out, gone: true };
  if (r.status === 403 || r.status === 400) { // a role Discord won't let PatchPing give or take (above its own role, deleted): one by one, to know which
    for (const [method, list, done] of [['PUT', add, out.given], ['DELETE', remove, out.taken]]) {
      for (const role of list) {
        const x = await patient(io.dc, method, `/guilds/${cfg.gid}/members/${uid}/roles/${role}`, undefined, opt);
        if (x.ok) done.push(role);
        else if (x.status === 404 && x.code === UNKNOWN_MEMBER) return { ...out, gone: true };
        else out.failed.push({ role, why: whyRole(x) });
      }
    }
    io.touch?.(cfg.gid, uid);
  } else out.failed = [...add, ...remove].map((role) => ({ role, why: whyRole(r) }));
  out.ok = !out.failed.length;
  return out;
}

// a role PatchPing isn't allowed to give, or one that was deleted: the admins are told at once (the server's
// problems, at most every 10 minutes). Other failures (Discord asked to slow down) are tried again quietly.
async function roleProblem(io, cfg, uid, failed) {
  const f = failed.find((x) => x.why === 'perms' || x.why === 'gone');
  if (!f || !(await cooldown(io.env, 'rolefail:' + cfg.gid, 10 * MINUTE, io.now()))) return;
  await failureStmt(io.env, { guild: cfg.gid, user: uid, error: `The game picker couldn't change a member's roles: ${whyText(f.why, f.role)}.` }, io.now()).run();
}

// their reactions removed (each in the channel's line) → the ones Discord still refused (tried again later)
async function removeReactions(io, cfg, uid, list) {
  if (!list.length || !cfg.channel || !cfg.message) return [];
  const res = await Promise.all(list.map((e) => io.q.removeUser(cfg.channel, cfg.message, e, uid).then((r) => [e, r])));
  const left = [];
  let perms = false;
  for (const [e, r] of res) {
    if (r.ok || r.status === 404) continue; // removed, or the picker / that reaction is gone
    if (r.status === 403) { perms = true; continue; } // no Manage Messages: trying again wouldn't help
    left.push(e);
  }
  if (perms && (await cooldown(io.env, 'reactfail:' + cfg.gid, 10 * MINUTE, io.now()))) {
    await failureStmt(io.env, { guild: cfg.gid, user: uid, error: "The game picker couldn't remove a member's reaction: PatchPing needs **Manage Messages** in the picker's channel." }, io.now()).run();
  }
  return left;
}

// still not matching: tried again later (1, 2, 4 ... minutes, at most an hour apart) for 24 hours, then PatchPing
// gives up and says so in the server's problems → when the next try is due (null = gave up)
async function later(io, cfg, uid, { tries, first, reactions, why, role = null, mode = 'fix' }) {
  const now = io.now(), text = whyText(why, role);
  if (now - first >= HEAL_GIVE_UP) {
    await io.env.DB.batch([unhealStmt(io.env, cfg.gid, uid), failureStmt(io.env, { guild: cfg.gid, user: uid, error: `The game picker gave up making <@${uid}>'s roles and reactions match their picks after 24 hours: ${text}. Their picks are saved; "Repair picker roles" on the dashboard (or /updates panel repair:True) tries again.` }, now)]);
    return null;
  }
  const next = now + healWait(tries);
  await healStmt(io.env, cfg.gid, uid, { mode, reactions, tries, next, first, error: text }).run();
  return next;
}

// after a member's new picks are decided: saved together with a "to fix" mark (one batch, before Discord is called),
// then their roles and reactions follow; the mark goes once Discord matches. save = the picks statement (null: the
// picks didn't change); tidy = their reactions that may no longer match (each checked against the picks first).
// → { given, taken, failed, left, heal (when the next try is due, null = nothing left to do), gone? }
// quiet (round 2): the member turned "Pings here" off: their picks are kept (reactions follow them as usual) but
// they hold none of the picker's roles, so role pings don't reach them
async function follow(io, cfg, uid, picks, { save = null, roles = null, tidy = [], withRoles = true, old, log = true, budget = ioBudget(io), quiet = false } = {}) {
  const { env } = io, now = io.now();
  if (old === undefined) old = await getHeal(env, cfg.gid, uid);
  const pending = uniqueEmoji([...parse(old?.reactions, []), ...tidy.map(textOf)]).filter((e) => !keeps(cfg, picks, e));
  const first = old?.first_at ?? now;
  await env.DB.batch([...(save ? [save] : []), healStmt(env, cfg.gid, uid, { reactions: pending, tries: old?.tries || 0, next: old ? Math.min(old.next_at, now + HEAL_GUARD) : now + HEAL_GUARD, first, error: old?.error || null })]);
  const rr = withRoles ? await reconcileRoles(io, cfg, uid, quiet ? new Set() : picks, { roles, budget }) : { ok: true, given: [], taken: [], failed: [] };
  if (log && rr.failed.length) await roleProblem(io, cfg, uid, rr.failed);
  const left = rr.gone ? [] : await removeReactions(io, cfg, uid, pending);
  if (rr.gone || (!rr.failed.length && !left.length)) { await unhealStmt(env, cfg.gid, uid).run(); return { ...rr, left: [], heal: null }; }
  const f = rr.failed[0];
  const heal = await later(io, cfg, uid, { tries: (old?.tries || 0) + 1, first, reactions: left, why: f ? f.why : 'Discord asked to slow down (a reaction)', role: f?.role || null });
  return { ...rr, left, heal, gaveUp: heal === null };
}

// only reactions to remove (one that isn't on the picker, a locked member's new one): removed now, else marked
async function tidyOnly(io, cfg, uid, list) {
  const left = await removeReactions(io, cfg, uid, list.map(textOf));
  if (!left.length) return null;
  const old = await getHeal(io.env, cfg.gid, uid), now = io.now();
  return later(io, cfg, uid, { tries: (old?.tries || 0) + 1, first: old?.first_at ?? now, reactions: uniqueEmoji([...parse(old?.reactions, []), ...left]), why: 'Discord asked to slow down (a reaction)', mode: old?.mode || 'fix' });
}

// the picker's DM subscriptions for a member: the games they pick (every picker game for All), or none.
// Only the ones the picker added are ever removed (a game they follow with /updates dm stays). → the new dm_games
async function syncDm(io, cfg, uid, picks, row, on) {
  const ids = new Set(cfg.games.map((x) => x.id));
  const want = !on ? [] : picks.has(ALL) ? [...ids] : [...picks].filter((x) => ids.has(x));
  const mine = new Set(parse(row?.dm_games, []));
  const keep = [...mine].filter((x) => want.includes(x));
  const st = [];
  for (const id of mine) if (!want.includes(id)) st.push(io.env.DB.prepare('DELETE FROM dm_subs WHERE user_id = ?1 AND source_id = ?2 AND via_server = ?3').bind(uid, id, cfg.gid)); // only this server's picker game: one the member took over by hand (via_server NULL) stays
  const add = want.filter((x) => !mine.has(x));
  if (add.length) {
    const already = new Set(((await io.env.DB.prepare('SELECT source_id FROM dm_subs WHERE user_id = ?1').bind(uid).all()).results || []).map((r) => r.source_id));
    const muted = new Set(await mutedGames(io.env, uid)); // 08/12: "Mute <game>" on a DM: the picker doesn't bring it back
    for (const id of add) {
      if (already.has(id) || muted.has(id)) continue; // they follow it themselves: not the picker's
      if (BY_ID.has(id)) await ensureCatalogSource(io.env, id, io.now());
      st.push(io.env.DB.prepare('INSERT OR IGNORE INTO dm_subs (user_id, source_id, created_at, via_server) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?2)').bind(uid, id, io.now(), cfg.gid)); // round 2: from this server
      keep.push(id);
    }
  }
  if (on) st.push(io.env.DB.prepare('INSERT INTO dm_users (user_id, created_at) VALUES (?1, ?2) ON CONFLICT (user_id) DO NOTHING').bind(uid, io.now()));
  if (st.length) await io.env.DB.batch(st);
  return keep;
}

// "DM me": a short DM says it works (and checks the DMs are open). Through src/dm.js like every DM: it carries the
// "Stop these DMs" / "Change my games" buttons, and nothing is sent to someone who turned PatchPing's DMs off.
export const helloText = (cfg, names) => `📩 **PatchPing will DM you** the updates of the games you pick on the game picker (now: ${safe(names)}).\nDon't want DMs? Press **Stop these DMs** below (it works for every server), or remove the ${emojiShow(cfg.dmEmoji)} reaction. Change your games any time with \`/mysettings\`.`;
async function dmHello(io, cfg, uid, picks) {
  const names = picks.has(ALL) ? 'every game on the picker' : cfg.games.filter((x) => picks.has(x.id)).map((x) => x.short || x.name).join(', ') || 'the games you pick next';
  const s = await sendDm(io.env, io.dc, uid, { content: helloText(cfg, names), allowed_mentions: { parse: [] } }, { server: cfg.gid });
  if (s.off) return { ok: false, off: true, why: 'they turned PatchPing DMs off' };
  if (s.serverOff) return { ok: false, serverOff: true, why: "the server's DMs are off" };
  const r = s.res;
  if (!s.ok) return { ok: false, closed: r.code === CANNOT_DM || r.status === 403, why: explain(r) };
  await io.env.DB.prepare('INSERT INTO dm_users (user_id, dm_channel_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (user_id) DO UPDATE SET dm_channel_id = ?2, blocked_at = NULL').bind(uid, s.channel, io.now()).run();
  return { ok: true };
}

// ---- a reaction on the picker. ev = { add, channel, message, user, emoji: { id, name }, name?, bot?, staff?,
// roles? (the roles they hold, from the reaction event; null = ask Discord) } → what happened (for the tests and the
// listener's counts; heal = when PatchPing tries again, if Discord didn't follow yet)
export async function onReaction(io, cfg, ev) {
  const { env } = io, now = io.now();
  if (!cfg?.message || ev.message !== cfg.message) return { skip: 'not the picker' };
  if (ev.user === env.APP_ID || ev.bot) return { skip: 'a bot' }; // its own reactions (and other bots'): never acted on
  const t = targetOf(cfg, ev.emoji);
  if (!t) { if (!ev.add) return { skip: 'not a picker reaction' }; return { skip: 'not a picker reaction', removed: true, heal: await tidyOnly(io, cfg, ev.user, [ev.emoji]) }; }
  const row = await getPicks(env, cfg.gid, ev.user);
  const picks = readPicks(row);
  if (t.type === 'dm') return dmReaction(io, cfg, ev, row);

  const locked = cfg.lock && !ev.staff && row?.first_at != null && now - row.first_at >= LOCK_GRACE;
  if (locked) {
    const matches = t.type === 'all' ? picks.has(ALL) : picks.has(t.game.id);
    const heal = ev.add && !matches ? await tidyOnly(io, cfg, ev.user, [ev.emoji]) : null;
    return { locked: true, undone: !!ev.add && !matches, picks: [...picks], heal };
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

  // saved first (with the "to fix" mark), then Discord follows: their roles in one call (reacting again also makes
  // sure they hold it), the reactions that no longer match removed
  const dmGames = row?.dm ? await syncDm(io, cfg, ev.user, next, row, true) : undefined;
  const save = picksStmt(env, cfg.gid, ev.user, row, { picks: next, dm: !!row?.dm, dmGames, firstAt: row?.first_at ?? now, name: ev.name }, now);
  const r = await follow(io, cfg, ev.user, next, { save, roles: ev.add ? ev.roles ?? null : null, tidy, quiet: !!row?.pings_off });
  return { picks: [...next], add: r.given, remove: r.taken, silly, tidied: tidy.length, failed: r.failed, heal: r.heal };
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
    if (await dmsOff(env, uid)) return { ok: false, off: true, why: 'they turned PatchPing DMs off' }; // "Stop these DMs" wins
    if (cfg.serverDmsOff) return { ok: false, serverOff: true, why: "the server's staff turned DMs from this server off" }; // round 2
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

// ---- round 2: a member's own "Pings here" switch (/mysettings in a server, or /mysettings pings:on|off).
// off = the picker's roles are taken from them in ONE call (role pings don't reach them), their picks are kept;
// on = the roles of their picks come back in ONE call. Not bound by the lock: picks don't change, and it's their own
// notifications. A member who holds picker roles but has no saved picks (an admin gave them by hand) gets picks from
// those roles first (derivePicks), so "on" gives the same roles back. A change Discord didn't take (429 for too long)
// stays marked "to fix" and the heal pass finishes it (it reads pings_off too).
// roles = the roles they hold now (an interaction carries them; null = Discord is asked)
// → { ok, off, picks, given, taken, failed, heal }
export async function setPingsFor(io, cfg, uid, off, { roles = null, name = null } = {}) {
  const { env } = io, now = io.now();
  const row = await getPicks(env, cfg.gid, uid);
  let picks = readPicks(row);
  // the roles they hold NOW, from Discord (an interaction's copy can be stale after a quick second press); when it
  // can't be read, reconcileRoles reads again (or the member stays "to fix" and the heal pass finishes it)
  const m = await patient(io.dc, 'GET', `/guilds/${cfg.gid}/members/${uid}`, undefined, { nap: io.sleep, budget: { left: io.cap ?? 20000 } });
  if (m.ok && Array.isArray(m.data?.roles)) roles = m.data.roles.map(String);
  else roles = null;
  if (off && Array.isArray(roles)) picks = derivePicks(cfg, picks, roles);
  const save = env.DB.prepare(`INSERT INTO panel_picks (guild_id, user_id, name, picks, pings_off, first_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT (guild_id, user_id) DO UPDATE SET name = COALESCE(?3, name), picks = ?4, pings_off = ?5, updated_at = ?7`)
    .bind(cfg.gid, uid, name ? clip(name, 80) : null, JSON.stringify([...picks]), off ? 1 : 0, row?.first_at ?? null, now);
  const r = await follow(io, cfg, uid, picks, { save, roles, quiet: off });
  return { ok: !r.failed.length, off, picks: [...picks], given: r.given, taken: r.taken, failed: r.failed, heal: r.heal };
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
  const dmGames = row?.dm ? await syncDm(io, cfg, uid, next, row, true) : undefined;
  const save = picksStmt(io.env, cfg.gid, uid, row, { picks: next, dm: !!row?.dm, dmGames, firstAt: row?.first_at ?? now, name, by }, now);
  const tidy = [...cfg.games.filter((x) => picks.has(x.id) && !next.has(x.id)).map((x) => x.emoji), ...(picks.has(ALL) && !next.has(ALL) ? [cfg.allEmoji] : [])];
  const r = await follow(io, cfg, uid, next, { save, tidy, quiet: !!row?.pings_off });
  return { ok: true, picks: [...next], add: r.given, remove: r.taken, failed: r.failed, heal: r.heal };
}

// ---- the heal pass: members marked "to fix" whose turn it is (the listener runs it on its alarm and on the cron's
// poke; one member at a time through `line`, so it never crosses their own clicks)
// → { tried, healed, failed, left (still marked), next (the earliest next try) }
export async function healPass(io, { gid = null, limit = HEAL_BATCH, config = (g) => panelConfig(io.env, g), line = (k, fn) => fn() } = {}) {
  const now = io.now();
  const due = ((await (gid ? io.env.DB.prepare('SELECT guild_id, user_id FROM panel_heal WHERE guild_id = ?1 AND next_at <= ?2 ORDER BY next_at LIMIT ?3').bind(gid, now, limit)
    : io.env.DB.prepare('SELECT guild_id, user_id FROM panel_heal WHERE next_at <= ?1 ORDER BY next_at LIMIT ?2').bind(now, limit)).all()).results) || [];
  const out = { tried: due.length, healed: 0, failed: 0 };
  for (const d of due) {
    try {
      const r = await line(`${d.guild_id}:${d.user_id}`, async () => healMember(io, await config(d.guild_id), d.user_id));
      if (r.heal || r.failed?.length || r.left?.length) out.failed++; else if (!r.skip) out.healed++;
    } catch (e) { out.failed++; console.error('picker heal', e?.stack || e?.message || e); }
  }
  const s = await (gid ? io.env.DB.prepare('SELECT MIN(next_at) AS t, COUNT(*) AS n FROM panel_heal WHERE guild_id = ?1').bind(gid) : io.env.DB.prepare('SELECT MIN(next_at) AS t, COUNT(*) AS n FROM panel_heal')).first();
  out.left = s?.n || 0; out.next = s?.t ?? null;
  return out;
}

// the one-time repair's picks (06/12, the owner's drifted picks): saved picks win, except saved picks that are
// empty while they hold picker roles (Discord's roles are trusted then): the All role = All games (game roles drop),
// else the game roles they hold (every game = All games)
export function derivePicks(cfg, picks, roles) {
  if ([...picks].some((x) => x === ALL || cfg.games.some((g) => g.id === x))) return picks;
  const held = new Set(roles.map(String));
  if (cfg.allRole && held.has(cfg.allRole)) return new Set([ALL]);
  const next = new Set(cfg.games.filter((x) => held.has(x.role)).map((x) => x.id));
  if (!next.size) return picks;
  return everyGame(cfg, next) ? new Set([ALL]) : next;
}

// one marked member: (the repair: their picks decided from their roles first) roles and reactions made to match
// their saved picks → like follow(), or { skip } / { gone }
export async function healMember(io, cfg, uid) {
  const { env } = io, now = io.now();
  const h = await getHeal(env, cfg.gid, uid);
  if (!h) return { skip: 'nothing to fix' };
  if (h.next_at > now) return { skip: 'not due' }; // handled meanwhile (their own click came first)
  if (!cfg.exists || (!cfg.games.length && !cfg.allRole)) { await unhealStmt(env, cfg.gid, uid).run(); return { skip: 'no picker' }; }
  const budget = ioBudget(io);
  const row = await getPicks(env, cfg.gid, uid);
  let picks = readPicks(row), roles = null, save = null, changed = false;
  if (h.mode === 'repair' && row) {
    const m = await patient(io.dc, 'GET', `/guilds/${cfg.gid}/members/${uid}`, undefined, { nap: io.sleep, budget });
    if (m.status === 404 && m.code === UNKNOWN_MEMBER) { await unhealStmt(env, cfg.gid, uid).run(); return { gone: true }; }
    if (!m.ok || !Array.isArray(m.data?.roles)) return { failed: [{ why: explain(m) }], heal: await later(io, cfg, uid, { tries: h.tries + 1, first: h.first_at, reactions: parse(h.reactions, []), why: explain(m), mode: 'repair' }) };
    roles = m.data.roles.map(String);
    const d = derivePicks(cfg, picks, roles);
    if (!sameSet(d, picks)) {
      const dmGames = row.dm ? await syncDm(io, cfg, uid, d, row, true) : undefined;
      save = picksStmt(env, cfg.gid, uid, row, { picks: d, dm: !!row.dm, dmGames, firstAt: row.first_at ?? now, name: null, by: row.by_staff || null }, now);
      picks = d; changed = true;
    }
  }
  const r = await follow(io, cfg, uid, picks, { save, roles, withRoles: !!row, old: h, log: false, budget, quiet: !!row?.pings_off });
  return { ...r, picks: [...picks], changed };
}

// ---- "Repair picker roles" (the dashboard, /updates panel repair:True) and the one-time repair after 06/12: every
// member with saved picks is marked "to fix", with the picker reactions they have now (Discord's reaction lists);
// the heal pass then makes their roles and reactions match. derive: their picks are decided from their roles first
// (derivePicks: the one-time repair only). Discord doesn't let PatchPing list a server's members (that needs the
// privileged Server Members intent), so someone holding a picker role who never used the picker or /games can't be
// found; people who reacted but have no saved picks (they reacted while the listener was away) are left as they are.
// → { ok, queued, unsaved } | { ok: false, error, status }
export async function repairPicker(io, cfg, { derive = false } = {}) {
  const { env } = io, now = io.now();
  if (!cfg.message || !cfg.channel) return { ok: false, error: 'the game picker is not posted', status: 404 };
  const reacted = await reactionsByMember(io, cfg);
  if (reacted.error) return { ok: false, error: reacted.error, status: reacted.status };
  const saved = ((await env.DB.prepare('SELECT user_id FROM panel_picks WHERE guild_id = ?1').bind(cfg.gid).all()).results || []).map((r) => r.user_id);
  const old = new Map(((await env.DB.prepare('SELECT * FROM panel_heal WHERE guild_id = ?1').bind(cfg.gid).all()).results || []).map((r) => [r.user_id, r]));
  const st = saved.map((u) => { const o = old.get(u); return healStmt(env, cfg.gid, u, { mode: derive ? 'repair' : 'fix', reactions: uniqueEmoji([...parse(o?.reactions, []), ...(reacted.map.get(u) || [])]), tries: 0, next: now, first: o?.first_at ?? now }); });
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
  const known = new Set(saved);
  return { ok: true, queued: saved.length, unsaved: [...reacted.map.keys()].filter((u) => !known.has(u)).length };
}
// who reacted with what on the picker (every reaction but "DM me"): Map(member → [emoji])
async function reactionsByMember(io, cfg) {
  const opt = { nap: io.sleep, budget: { left: PATIENCE } };
  const m = await patient(io.dc, 'GET', `/channels/${cfg.channel}/messages/${cfg.message}`, undefined, opt);
  if (!m.ok) return { error: explain(m), status: m.status };
  const map = new Map();
  for (const x of Array.isArray(m.data?.reactions) ? m.data.reactions : []) {
    if (!x?.emoji || targetOf(cfg, x.emoji)?.type === 'dm' || (x.count || 0) <= (x.me ? 1 : 0)) continue;
    const text = textOf(x.emoji);
    let after = null;
    for (let page = 0; page < 50; page++) { // 5,000 people per reaction at most
      const r = await patient(io.dc, 'GET', `/channels/${cfg.channel}/messages/${cfg.message}/reactions/${emojiPath(x.emoji)}?limit=100${after ? `&after=${after}` : ''}`, undefined, opt);
      if (!r.ok || !Array.isArray(r.data)) return { error: explain(r), status: r.status };
      for (const u of r.data) if (u?.id && !u.bot && u.id !== io.env.APP_ID) { if (!map.has(u.id)) map.set(u.id, []); map.get(u.id).push(text); }
      if (r.data.length < 100) break;
      after = r.data[r.data.length - 1].id;
    }
  }
  return { map };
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
// "Repair picker roles": in the listener (it works through the members in the background, one at a time), else here
// → { ok, queued, unsaved, healed?, left? } | { ok: false, error }
export async function repairSomewhere(io, gid) {
  if (io.env.GATEWAY) {
    try {
      const r = await io.env.GATEWAY.get(io.env.GATEWAY.idFromName('gateway')).fetch(`https://gateway/repair?g=${gid}`, { method: 'POST' });
      if (r.ok || r.status === 404) return await r.json();
    } catch (e) { console.error('picker repair via the listener', e?.message || e); }
  }
  const cfg = await panelConfig(io.env, gid);
  const r = await repairPicker(io, cfg);
  if (!r.ok) return r;
  const p = await healPass(io, { gid, config: async () => cfg });
  await io.q.idle();
  return { ...r, healed: p.healed, left: p.left };
}
// what an admin is told about a repair (/updates panel repair:True, the dashboard)
export function repairText(r) {
  if (!r?.ok) return `The repair couldn't start: ${r?.error || 'the listener could not be reached'}.`;
  const s = (n, one, many) => `${n} ${n === 1 ? one : many}`, one = r.queued === 1;
  const done = r.background ? `${one ? 'is' : 'are'} being checked now, a few at a time` : `${one ? 'was' : 'were'} checked (${r.healed} fixed${r.left ? `, ${r.left} still waiting for Discord` : ''})`;
  return `${s(r.queued, 'member with saved picks', 'members with saved picks')} ${done}: their roles and reactions are made to match their picks (PatchPing keeps trying if Discord asks it to slow down).`
    + (r.unsaved ? ` ${s(r.unsaved, 'member reacted', 'members reacted')} without saved picks (while PatchPing wasn't listening): left as they are; they can react again or use /games.` : '')
    + " Members who hold a game role but never used the picker or /games can't be checked (Discord doesn't let PatchPing list a server's members).";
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
// 08/12: what PatchPing made itself, so leaving deletes exactly that (migrations/0010_made_items.sql, src/cleanup.js)
// (never fails the making itself: without the table, e.g. code deployed before migration 0010, it is logged and skipped)
export async function recordMade(env, gid, kind, id, name, now = Date.now()) {
  try { await env.DB.prepare('INSERT OR IGNORE INTO made_items (guild_id, item_id, kind, name, created_at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(gid, String(id), kind, name ? clip(String(name), 100) : null, now).run(); }
  catch (e) { console.error('made_items: not recorded (apply migration 0010)', kind, id, e?.message || e); }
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
    await recordMade(env, gid, 'category', parent, 'Game updates');
  }
  perms = (await botPerms(dc, env, gid)) ?? perms; // the server-wide ones (the overwrites can't go past them)
  const clean = String(name || 'game-updates').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || 'game-updates';
  const r = await dc('POST', `/guilds/${gid}/channels`, { name: clean, type: 0, topic: CHANNEL_TOPIC, ...(parent ? { parent_id: parent } : {}), permission_overwrites: channelOverwrites(gid, env.APP_ID, perms) });
  if (!r.ok) return refused(r, 'MANAGE_CHANNELS');
  await ensureGuild(env, gid, r.data.id);
  await setGuildChannel(env, gid, r.data.id);
  await savePanel(env, gid, { made_channel_id: r.data.id });
  await recordMade(env, gid, 'channel', r.data.id, clean);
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
    await recordMade(env, gid, 'role', r.data.id, name); // only roles it made (not one of that name it reused)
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

// ---- 06/12: the picker's own channel ("🎮・pick-your-games"): read-only like the update channel (members read,
// react and press the button; never type or make threads), at the TOP of the update channel's category (or of the
// server's channel list when it has none), so a new member sees it first and update posts never push it up.
export const PICKER_CHANNEL = '🎮・pick-your-games';
export const PICKER_TOPIC = 'Pick the games you want updates for: react below, or type /mysettings anywhere (your games, DMs on or off).';
const TEXTISH = new Set([0, 5, 15, 16]); // Discord lists text, announcement, forum and media channels above voice ones
const byPosition = (a, b) => ((a.position ?? 0) - (b.position ?? 0)) || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
// → { ok, channel, existed?, category, top, topError? } | { ok: false, missing?, error }
export async function makePickerChannel(io, gid, { perms = null } = {}) {
  const { env, dc } = io;
  if (missingOf(perms, ['MANAGE_CHANNELS']).length) return { ok: false, missing: ['MANAGE_CHANNELS'] };
  const row = await getPanel(env, gid);
  if (row?.picker_channel_id) { // made before and still there: that one (running it twice keeps one channel)
    const c = await dc('GET', `/channels/${row.picker_channel_id}`);
    if (c.ok) return { ok: true, channel: c.data.id, existed: true, category: c.data.parent_id || null, top: true };
  }
  const list = await dc('GET', `/guilds/${gid}/channels`);
  if (!list.ok) return { ok: false, error: explain(list) };
  const chans = Array.isArray(list.data) ? list.data : [];
  const g = await getGuild(env, gid);
  const parent = chans.find((c) => c.id === g?.channel_id)?.parent_id || null;
  perms = (await botPerms(dc, env, gid)) ?? perms; // the server-wide ones (the overwrites can't go past them)
  const r = await dc('POST', `/guilds/${gid}/channels`, { name: PICKER_CHANNEL, type: 0, topic: PICKER_TOPIC, position: 0, ...(parent ? { parent_id: parent } : {}), permission_overwrites: channelOverwrites(gid, env.APP_ID, perms) });
  if (!r.ok) return refused(r, 'MANAGE_CHANNELS');
  await savePanel(env, gid, { picker_channel_id: r.data.id });
  await recordMade(env, gid, 'channel', r.data.id, PICKER_CHANNEL);
  // the top: the new channel first, then the other text channels next to it in the order they had
  const after = chans.filter((c) => c.id !== r.data.id && TEXTISH.has(c.type) && (c.parent_id || null) === parent).sort(byPosition);
  const pos = await dc('PATCH', `/guilds/${gid}/channels`, [{ id: r.data.id, position: 0 }, ...after.map((c, n) => ({ id: c.id, position: n + 1 }))]);
  return { ok: true, channel: r.data.id, category: parent, top: pos.ok, ...(pos.ok ? {} : { topError: explain(pos) }) };
}

// ---- 06/12: the picker is pinned wherever it is posted (one click away under Pins). Needs Pin Messages (Discord
// split it from Manage Messages in 2025); without it the pin is skipped and the reason kept (pin_note).
// force: an admin posted or moved it (/updates panel, the dashboard): tried again even if it failed before; else
// (an automatic update) once per picker message, and an unpin by hand is left alone.
const PIN_MAX = 30003; // Discord: the channel already has the most pins it allows
const pinNoteOf = (r, ch) => (r.code === MISSING_PERMS || r.status === 403 ? `PatchPing needs **Pin Messages** (or **Manage Messages**) in <#${ch}> to pin it`
  : r.code === PIN_MAX ? `<#${ch}> already has the most pins Discord allows (unpin an old one, then update the picker)` : explain(r));
async function pinPanel(io, gid, channel, message, { perms = null, force = false, live = undefined } = {}) {
  const row = await getPanel(io.env, gid);
  if (live === true || (row?.pinned_id === message && live !== false)) { // pinned already
    if (row?.pinned_id !== message || row?.pin_note) await savePanel(io.env, gid, { pinned_id: message, pin_tried_id: message, pin_note: null });
    return { ok: true, already: true };
  }
  if (!force && row?.pin_tried_id === message) { // tried for this message before (or unpinned by hand since): left alone
    if (row?.pinned_id === message) await savePanel(io.env, gid, { pinned_id: null });
    return { ok: false, note: row?.pin_note || null, skipped: true };
  }
  let r;
  if (perms != null && !has(perms, 'PIN_MESSAGES') && !has(perms, 'MANAGE_MESSAGES')) r = { ok: false, note: `PatchPing needs **Pin Messages** (or **Manage Messages**) in <#${channel}> to pin it`, skipped: true };
  else {
    const x = await io.dc('PUT', `/channels/${channel}/messages/pins/${message}`, undefined, { reason: 'PatchPing game picker: pinned so members find it' });
    r = x.ok ? { ok: true } : { ok: false, note: pinNoteOf(x, channel) };
  }
  await savePanel(io.env, gid, { pinned_id: r.ok ? message : null, pin_tried_id: message, pin_note: r.ok ? null : r.note });
  return r;
}

// ---- post the picker, or update it where it is. Idempotent: a second run edits the same message.
// opts: { channel (default: where it is, else the update channel; none at all = one is made), perms (the bot's, for
// plain "missing X" answers), roles (true: make the missing game roles and the All role first), pin (true: an admin
// asked, so a pin that failed before is tried again) }
export async function postPanel(io, gid, { channel = null, perms = null, roles = true, pin = false } = {}) {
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
  const body = panelBody(cfg);
  let message = null, live;
  if (cfg.message && cfg.channel === target) {
    const r = await dc('PATCH', `/channels/${target}/messages/${cfg.message}`, body);
    if (r.ok) { message = cfg.message; live = typeof r.data?.pinned === 'boolean' ? r.data.pinned : undefined; }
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
  out.pin = await pinPanel(io, gid, target, message, { perms, force: pin || !!out.created, live });
  out.sync = await syncSomewhere(io, gid);
  out.cfg = await panelConfig(env, gid);
  return out;
}
// "Move the picker to its own channel at the top" (/updates panel create:True, the dashboard): the channel is made
// (or the one made before is kept), then the picker moves there (or is posted there) and is pinned
// → postPanel's answer + picker: makePickerChannel's | { ok: false, ... }
export async function pickerChannelFlow(io, gid, { perms = null } = {}) {
  const mc = await makePickerChannel(io, gid, { perms });
  if (!mc.ok) return mc;
  const r = await postPanel(io, gid, { channel: mc.channel, perms, pin: true });
  return { ...r, picker: mc };
}
// after a change (settings, a game's role, games switched on or off): a posted picker is updated in place.
// roles: true also makes the roles of games newly on it (only when a picker is already posted).
export async function refreshPanel(io, gid, { roles = false, perms = null } = {}) {
  await forgetSomewhere(io.env, gid);
  const cfg = await panelConfig(io.env, gid);
  if (!cfg.message) return { ok: true, posted: false };
  return postPanel(io, gid, { roles: roles && (cfg.noRole.length > 0 || !cfg.allRole), perms });
}
