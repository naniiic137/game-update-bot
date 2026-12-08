// Leaving a server cleans up after itself (08/12, the owner: "when PatchPing leaves a server, it should delete the
// channels and roles it created, and then leave, so nothing of it is left in the server").
// Only what PatchPing itself CREATED is deleted (made_items, migrations/0010_made_items.sql: recorded by
// src/panel.js makeChannel / makePickerChannel / makeRoles when Discord made it). A channel or role the staff made
// and only picked for PatchPing, or a role it reused because one of that name was already there, is never touched.
// Roles made before 08/12 were not recorded: PatchPing can't be sure it made them, so they stay and are listed.
// The game picker message is deleted too when it sits in a channel that stays.
// Discord's refusals are handled one by one: a missing permission, a role above PatchPing's, Discord asking to slow
// down for too long: that item stays, PatchPing still leaves, and the staff are told exactly what was left.
import { patient, explain, MISSING_PERMS } from './discord.js';
import { sleep } from './util.js';

// Workers allow 50 requests per invocation: the clean-up uses at most MAX_CALLS of them, the rest is kept for the
// checks before it (managesNow), the leave, the listener's forget and the answer. A delete is tried TRIES times, and
// each try can be 2 requests (makeDiscord waits out a short 429 once by itself): PER_DELETE at most.
export const MAX_CALLS = 40, TRIES = 3, PER_DELETE = 6;
const REASON = 'PatchPing is leaving this server: removing what it made';

// what leaving would delete, from the database alone (the confirm shows it before anything happens)
// → { channels: [{ id, name, kind }], roles: [{ id, name }], picker: { channel, message } | null, unsure: number }
export async function madePlan(env, gid) {
  const [made, panel, linked] = await env.DB.batch([
    env.DB.prepare('SELECT item_id, kind, name FROM made_items WHERE guild_id = ?1 ORDER BY created_at, item_id').bind(gid),
    env.DB.prepare('SELECT channel_id, message_id, all_role_id FROM panels WHERE guild_id = ?1').bind(gid),
    env.DB.prepare('SELECT DISTINCT role_id FROM subs WHERE guild_id = ?1 AND role_id IS NOT NULL').bind(gid),
  ]);
  const rows = made.results || [];
  const channels = rows.filter((r) => r.kind === 'channel' || r.kind === 'category').map((r) => ({ id: r.item_id, name: r.name || 'channel', kind: r.kind }));
  const roles = rows.filter((r) => r.kind === 'role').map((r) => ({ id: r.item_id, name: r.name || 'role' }));
  const p = panel.results?.[0] || null;
  const gone = new Set(channels.map((c) => c.id));
  const picker = p?.message_id && p?.channel_id && !gone.has(p.channel_id) ? { channel: p.channel_id, message: p.message_id } : null;
  const mine = new Set(roles.map((r) => r.id));
  const used = new Set([...(linked.results || []).map((r) => r.role_id), p?.all_role_id].filter(Boolean));
  return { channels, roles, picker, unsure: [...used].filter((id) => !mine.has(id)).length };
}

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
// "2 channels and 26 roles PatchPing made, and the game picker message" (for both confirms)
export function planText(plan) {
  const parts = [];
  if (plan.channels.length) parts.push(plural(plan.channels.length, 'channel'));
  if (plan.roles.length) parts.push(plural(plan.roles.length, 'role'));
  let t = parts.length ? `${parts.join(' and ')} PatchPing made` : '';
  if (plan.picker) t = t ? `${t}, and the game picker message` : 'the game picker message';
  return t;
}

// does the deleting, before leaving. dc = a Discord caller (makeDiscord: dc.calls counts every real request, its own
// quick 429 retries too). Workers allow 50 requests per invocation, so this stops at MAX_CALLS and keeps the rest for
// the next Leave (out.more = true: PatchPing does NOT leave yet, so pressing Leave again continues). What was really
// deleted is always forgotten by the database (finally), even when something throws half way.
// → { deleted: { channels, roles, picker }, left: [{ kind, name, why }], unsure: [names], more } (names, for the answer)
export async function cleanUp(env, dc, gid, { nap = sleep, wallMs = 20000, maxCalls = MAX_CALLS } = {}) {
  const plan = await madePlan(env, gid);
  const out = { deleted: { channels: [], roles: [], picker: false }, left: [], unsure: [], more: false };
  if (!plan.channels.length && !plan.roles.length && !plan.picker && !plan.unsure) return out;
  const budget = { left: wallMs };
  let own = 0; // a caller without a counter: count the calls made here (each one at most PER_DELETE requests)
  const startAt = typeof dc.calls === 'number' ? dc.calls : 0;
  const used = () => (typeof dc.calls === 'number' ? dc.calls - startAt : own * PER_DELETE);
  const counted = (...a) => { own++; return dc(...a); };
  const doneCh = [], doneRo = [];
  try {
    const [ch, ro] = await Promise.all([patient(counted, 'GET', `/guilds/${gid}/channels`, undefined, { nap, budget, tries: TRIES }), patient(counted, 'GET', `/guilds/${gid}/roles`, undefined, { nap, budget, tries: TRIES })]);
    const liveCh = ch.ok && Array.isArray(ch.data) ? new Map(ch.data.map((c) => [c.id, c])) : null;
    const liveRo = ro.ok && Array.isArray(ro.data) ? new Map(ro.data.map((r) => [r.id, r])) : null;
    const gone = (r) => r.status === 404; // deleted by hand already: the same as done
    const why = (r, perm) => (r.code === MISSING_PERMS || r.status === 403 ? (perm === 'roles' ? "PatchPing is missing Manage Roles, or the role is above PatchPing's own role" : 'PatchPing is missing Manage Channels') : r.status === 429 ? 'Discord asked PatchPing to slow down' : explain(r));
    const room = () => used() + PER_DELETE <= maxCalls; // one more delete fits, even if Discord makes it wait every time
    const del = (path) => patient(counted, 'DELETE', path, undefined, { reason: REASON, nap, budget, tries: TRIES });
    const later = (kind, name) => { out.more = true; out.left.push({ kind, name, why: 'left for the next try (Discord allows only so many calls at once): press Leave again' }); };

    // the picker message, when its channel stays
    if (plan.picker) {
      if (!room()) later('message', 'the game picker message');
      else {
        const r = await del(`/channels/${plan.picker.channel}/messages/${plan.picker.message}`);
        if (r.ok || gone(r)) out.deleted.picker = true; else if (r.status === 429) later('message', 'the game picker message'); else out.left.push({ kind: 'message', name: 'the game picker message', why: why(r, 'channels') });
      }
    }
    // channels (text ones before the categories they sit in), then roles. Without the list, nothing is deleted
    // blind: they stay and are named.
    const order = [...plan.channels.filter((c) => c.kind !== 'category'), ...plan.channels.filter((c) => c.kind === 'category')];
    for (const c of order) {
      const name = liveCh?.get(c.id)?.name || c.name;
      if (!liveCh) { out.left.push({ kind: c.kind, name, why: "PatchPing couldn't read the server's channels (" + explain(ch) + ')' }); continue; }
      if (!liveCh.has(c.id)) { doneCh.push(c.id); continue; } // already gone
      if (!room()) { later(c.kind, name); continue; }
      const r = await del(`/channels/${c.id}`);
      if (r.ok || gone(r)) { doneCh.push(c.id); out.deleted.channels.push(name); } else if (r.status === 429) later(c.kind, name); else out.left.push({ kind: c.kind, name, why: why(r, 'channels') });
    }
    for (const x of plan.roles) {
      const name = liveRo?.get(x.id)?.name || x.name;
      if (!liveRo) { out.left.push({ kind: 'role', name, why: "PatchPing couldn't read the server's roles (" + explain(ro) + ')' }); continue; }
      if (!liveRo.has(x.id)) { doneRo.push(x.id); continue; }
      if (!room()) { later('role', name); continue; }
      const r = await del(`/guilds/${gid}/roles/${x.id}`);
      if (r.ok || gone(r)) { doneRo.push(x.id); out.deleted.roles.push(name); } else if (r.status === 429) later('role', name); else out.left.push({ kind: 'role', name, why: why(r, 'roles') });
    }
    // roles it uses but can't be sure it made (before 08/12, or the staff's own): left, named
    if (liveRo) {
      const mine = new Set(plan.roles.map((r) => r.id));
      const linked = ((await env.DB.prepare('SELECT DISTINCT role_id FROM subs WHERE guild_id = ?1 AND role_id IS NOT NULL UNION SELECT all_role_id FROM panels WHERE guild_id = ?1 AND all_role_id IS NOT NULL').bind(gid).all()).results || []).map((r) => r.role_id);
      out.unsure = linked.filter((id) => !mine.has(id) && liveRo.has(id)).map((id) => liveRo.get(id).name);
    }
  } finally {
    // the database forgets what is really gone (re-adding PatchPing within 30 days restores the settings; setup makes
    // new ones), whatever happened above
    const st = [];
    for (const id of doneCh) {
      st.push(env.DB.prepare('DELETE FROM made_items WHERE guild_id = ?1 AND item_id = ?2').bind(gid, id));
      st.push(env.DB.prepare('UPDATE guilds SET channel_id = NULL WHERE id = ?1 AND channel_id = ?2').bind(gid, id));
      st.push(env.DB.prepare('UPDATE subs SET channel_id = NULL WHERE guild_id = ?1 AND channel_id = ?2').bind(gid, id));
      st.push(env.DB.prepare('UPDATE panels SET made_channel_id = CASE WHEN made_channel_id = ?2 THEN NULL ELSE made_channel_id END, picker_channel_id = CASE WHEN picker_channel_id = ?2 THEN NULL ELSE picker_channel_id END, message_id = CASE WHEN channel_id = ?2 THEN NULL ELSE message_id END, channel_id = CASE WHEN channel_id = ?2 THEN NULL ELSE channel_id END WHERE guild_id = ?1').bind(gid, id));
    }
    for (const id of doneRo) {
      st.push(env.DB.prepare('DELETE FROM made_items WHERE guild_id = ?1 AND item_id = ?2').bind(gid, id));
      st.push(env.DB.prepare('UPDATE subs SET role_id = NULL WHERE guild_id = ?1 AND role_id = ?2').bind(gid, id));
      st.push(env.DB.prepare('UPDATE panels SET all_role_id = NULL WHERE guild_id = ?1 AND all_role_id = ?2').bind(gid, id));
    }
    if (out.deleted.picker) st.push(env.DB.prepare('UPDATE panels SET message_id = NULL, pinned_id = NULL, pin_tried_id = NULL WHERE guild_id = ?1').bind(gid));
    for (let n = 0; n < st.length; n += 50) await env.DB.batch(st.slice(n, n + 50));
  }
  return out;
}

// what the staff are told afterwards (plain words; Discord markdown is added by the caller when needed)
export function cleanText(c) {
  const lines = [];
  const d = c.deleted;
  const parts = [d.channels.length ? plural(d.channels.length, 'channel') : '', d.roles.length ? plural(d.roles.length, 'role') : ''].filter(Boolean);
  if (parts.length || d.picker) lines.push(`Deleted ${[...parts, d.picker ? 'the game picker message' : ''].filter(Boolean).join(', ')}.`);
  const next = c.left.filter((x) => /^left for the next try/.test(x.why)), stuck = c.left.filter((x) => !next.includes(x));
  const named = (x) => `${x.kind === 'role' ? '@' : x.kind === 'message' ? '' : '#'}${x.name}`;
  if (stuck.length) lines.push(`Left behind (delete by hand): ${stuck.map((x) => `${named(x)} (${x.why})`).join('; ')}.`);
  if (next.length) lines.push(`Still to delete (press Leave again to carry on): ${plural(next.length, 'item')}.`);
  if (c.unsure.length) lines.push(`Roles PatchPing used but can't be sure it made (kept): ${c.unsure.map((n) => '@' + n).join(', ')}.`);
  return lines.join(' ');
}
