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

export const MAX_DELETES = 40; // the free plan allows 50 calls per request: the reads, the deletes and the leave fit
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

// does the deleting, before leaving. dc = a Discord caller. → { deleted: { channels, roles, picker }, left: [{ kind,
// name, why }], unsure: [names] } (names, for the answer). The database forgets the ids of what was deleted.
export async function cleanUp(env, dc, gid, { nap = sleep, wallMs = 20000 } = {}) {
  const plan = await madePlan(env, gid);
  const out = { deleted: { channels: [], roles: [], picker: false }, left: [], unsure: [] };
  if (!plan.channels.length && !plan.roles.length && !plan.picker && !plan.unsure) return out;
  const budget = { left: wallMs };
  const [ch, ro] = await Promise.all([patient(dc, 'GET', `/guilds/${gid}/channels`, undefined, { nap, budget }), patient(dc, 'GET', `/guilds/${gid}/roles`, undefined, { nap, budget })]);
  const liveCh = ch.ok && Array.isArray(ch.data) ? new Map(ch.data.map((c) => [c.id, c])) : null;
  const liveRo = ro.ok && Array.isArray(ro.data) ? new Map(ro.data.map((r) => [r.id, r])) : null;
  let calls = 0;
  const gone = (r) => r.status === 404; // deleted by hand already: the same as done
  const why = (r, perm) => (r.code === MISSING_PERMS || r.status === 403 ? (perm === 'roles' ? "PatchPing is missing Manage Roles, or the role is above PatchPing's own role" : 'PatchPing is missing Manage Channels') : r.status === 429 ? 'Discord asked PatchPing to slow down' : explain(r));
  const del = async (path) => { calls++; return patient(dc, 'DELETE', path, undefined, { reason: REASON, nap, budget, tries: 4 }); };

  // the picker message, when its channel stays
  if (plan.picker) {
    const r = await del(`/channels/${plan.picker.channel}/messages/${plan.picker.message}`);
    if (r.ok || gone(r)) out.deleted.picker = true; else out.left.push({ kind: 'message', name: 'the game picker message', why: why(r, 'channels') });
  }
  // channels (text ones before the categories they sit in), then roles
  const order = [...plan.channels.filter((c) => c.kind !== 'category'), ...plan.channels.filter((c) => c.kind === 'category')];
  const doneCh = [], doneRo = [];
  for (const c of order) {
    const name = liveCh?.get(c.id)?.name || c.name;
    if (liveCh && !liveCh.has(c.id)) { doneCh.push(c.id); continue; } // already gone
    if (calls >= MAX_DELETES) { out.left.push({ kind: 'channel', name, why: 'too many things to delete in one go' }); continue; }
    const r = await del(`/channels/${c.id}`);
    if (r.ok || gone(r)) { doneCh.push(c.id); out.deleted.channels.push(name); } else out.left.push({ kind: c.kind, name, why: why(r, 'channels') });
  }
  for (const x of plan.roles) {
    const name = liveRo?.get(x.id)?.name || x.name;
    if (liveRo && !liveRo.has(x.id)) { doneRo.push(x.id); continue; }
    if (calls >= MAX_DELETES) { out.left.push({ kind: 'role', name, why: 'too many things to delete in one go' }); continue; }
    const r = await del(`/guilds/${gid}/roles/${x.id}`);
    if (r.ok || gone(r)) { doneRo.push(x.id); out.deleted.roles.push(name); } else out.left.push({ kind: 'role', name, why: why(r, 'roles') });
  }
  // roles it uses but can't be sure it made (before 08/12, or the staff's own): left, named
  if (liveRo) {
    const mine = new Set(plan.roles.map((r) => r.id));
    const linked = ((await env.DB.prepare('SELECT DISTINCT role_id FROM subs WHERE guild_id = ?1 AND role_id IS NOT NULL UNION SELECT all_role_id FROM panels WHERE guild_id = ?1 AND all_role_id IS NOT NULL').bind(gid).all()).results || []).map((r) => r.role_id);
    out.unsure = linked.filter((id) => !mine.has(id) && liveRo.has(id)).map((id) => liveRo.get(id).name);
  }

  // the database forgets what is gone (re-adding PatchPing within 30 days restores the settings; setup makes new ones)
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
  return out;
}

// what the staff are told afterwards (plain words; Discord markdown is added by the caller when needed)
export function cleanText(c) {
  const lines = [];
  const d = c.deleted;
  const parts = [d.channels.length ? plural(d.channels.length, 'channel') : '', d.roles.length ? plural(d.roles.length, 'role') : ''].filter(Boolean);
  if (parts.length || d.picker) lines.push(`Deleted ${[...parts, d.picker ? 'the game picker message' : ''].filter(Boolean).join(', ')}.`);
  if (c.left.length) lines.push(`Left behind (delete by hand): ${c.left.map((x) => `${x.kind === 'role' ? '@' : x.kind === 'message' ? '' : '#'}${x.name} (${x.why})`).join('; ')}.`);
  if (c.unsure.length) lines.push(`Roles PatchPing used but can't be sure it made (kept): ${c.unsure.map((n) => '@' + n).join(', ')}.`);
  return lines.join(' ');
}
