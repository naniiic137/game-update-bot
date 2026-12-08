// Round 2 (08/12, the owner: "a way to make it stop sending DMs in a Discord server, a way to leave servers I added it
// to ... even stop pings, not just DMs"): the staff's two server switches, and leaving a server.
//   DMs from this server  off = no DM that comes from this server: the game picker's "DM me" games (their dm_subs
//                         rows carry via_server = this server), its hello DM, /updates test where:dm used here. The
//                         picker hides "DM me". Games a member turned on in their own DM games are theirs: they keep
//                         coming. On again = the picker's DM games come back (nothing was deleted).
//   Pings in this server  off = update posts still go to the channels, mentioning nobody (src/checker.js, /updates
//                         latest ping:True, the test ping).
//   Leave                 PatchPing leaves the server (DELETE /users/@me/guilds/<id>), only after a confirm button,
//                         for the server's staff (Manage Server / Administrator) or the bot's owner (env.OWNER_ID).
//                         Its settings are KEPT 30 days (guilds.removed_at, like a server that removed the bot):
//                         adding PatchPing back within that time restores them; after that the hourly tidy-up
//                         (src/checker.js purge) deletes them.
import { explain, UNKNOWN_GUILD } from './discord.js';
import { DAY } from './util.js';
import { cleanUp, planText } from './cleanup.js';

export const KEEP_DAYS = 30;
export const LEAVE_ID = 'lv:yes', LEAVE_NO = 'lv:no';

export async function serverSwitches(env, gid) {
  const g = await env.DB.prepare('SELECT dms_off, pings_off FROM guilds WHERE id = ?1').bind(gid).first();
  return { dms: !g?.dms_off, pings: !g?.pings_off };
}
// patch = { dms?: boolean (true = on), pings?: boolean } → the switches now
export async function setServerSwitches(env, gid, patch, now = Date.now()) {
  const st = [];
  if (typeof patch.dms === 'boolean') {
    st.push(env.DB.prepare('UPDATE guilds SET dms_off = ?2, updated_at = ?3 WHERE id = ?1').bind(gid, patch.dms ? 0 : 1, now));
    // DMs off: the DMs already queued from this server's picker are dropped (old news by the time it's back on)
    if (!patch.dms) st.push(dropQueuedDms(env, gid));
  }
  if (typeof patch.pings === 'boolean') st.push(env.DB.prepare('UPDATE guilds SET pings_off = ?2, updated_at = ?3 WHERE id = ?1').bind(gid, patch.pings ? 0 : 1, now));
  if (st.length) await env.DB.batch(st);
  return serverSwitches(env, gid);
}
const dropQueuedDms = (env, gid, why = 'DMs from that server are off') => env.DB.prepare(`UPDATE deliveries SET status = 'dropped', error = ?2 WHERE status = 'queued' AND kind = 'dm'
  AND EXISTS (SELECT 1 FROM dm_subs ds JOIN updates u ON u.id = deliveries.update_id WHERE ds.user_id = deliveries.target AND ds.source_id = u.source_id AND ds.via_server = ?1)`).bind(gid, why);

// what staff are told (Discord)
export const switchesText = (sw) => `**DMs from this server:** ${sw.dms ? '🔔 on' : '🔕 off'} · **Pings in this server:** ${sw.pings ? '🔔 on' : '🔕 off'}`;
export function switchesHelp(sw) {
  return [
    sw.dms ? "DMs on: members who press **DM me** on the game picker get their games in DMs." : "DMs off: PatchPing sends no DM that comes from this server and the game picker hides **DM me**. Games members turned on in their own DM games still come (those are theirs).",
    sw.pings ? 'Pings on: update posts mention each game\'s ping role (and the All games role).' : 'Pings off: update posts still go to the channels, but mention nobody.',
    'Change: `/updates server dms:on|off pings:on|off` (or the dashboard\'s **Server switches**).',
  ].join('\n');
}

// the bot's owner (optional var OWNER_ID): may make PatchPing leave any server it is in
export const isOwner = (env, uid) => !!uid && !!env.OWNER_ID && String(env.OWNER_ID) === String(uid);

// what the confirms say will be deleted (plan: src/cleanup.js madePlan), in plain words
export function leavePlanText(plan) {
  const what = planText(plan);
  const del = what ? `First it **deletes ${what}** (only what it created itself; channels and roles your staff made stay). ` : 'It made no channel or role here, so nothing is deleted. ';
  const unsure = plan.unsure ? `${plan.unsure} role${plan.unsure === 1 ? '' : 's'} it uses but can't be sure it made stay. ` : '';
  return `${del}${unsure}Then it leaves: it stops posting here, the game picker stops working, and DMs that came from this server stop. Its settings (games, ping choices, members' picks) are **kept ${KEEP_DAYS} days**: add PatchPing back within that time and they come back, but the deleted channels and roles don't: \`/updates setup\` and \`/updates panel\` make new ones.`;
}
// the confirm (Discord): nothing happens until "Leave this server" is pressed
export const leaveConfirm = (gid, plan = { channels: [], roles: [], picker: null, unsure: 0 }) => ({
  content: `**Make PatchPing leave this server?**\n${leavePlanText(plan)}`,
  components: [{ type: 1, components: [
    { type: 2, style: 4, custom_id: `${LEAVE_ID}:${gid}`, label: 'Leave this server', emoji: { name: '👋' } },
    { type: 2, style: 2, custom_id: LEAVE_NO, label: 'Cancel' },
  ] }],
});

// PatchPing deletes what it made there (src/cleanup.js; whatever it can't delete stays and is named), leaves the
// server, then its rows are marked (kept KEEP_DAYS days). dc = a Discord caller. clean: false = leave only.
// More to delete than one go allows (Discord's request limit): it stays in the server and says so, and the next Leave
// continues where this one stopped (more: true).
// → { ok: true, until, clean } | { ok: false, error, clean, more? }
export const MORE_TEXT = "there is more to delete than Discord allows in one go, so PatchPing hasn't left yet. Press Leave again: it carries on where it stopped";
export async function leaveServer(env, dc, gid, { by = null, now = Date.now(), clean = true, nap } = {}) {
  let c = null;
  if (clean) { try { c = await cleanUp(env, dc, gid, nap ? { nap } : {}); } catch (e) { console.error('clean-up before leaving', e?.message || e); } }
  if (c?.more) return { ok: false, more: true, error: MORE_TEXT, clean: c };
  const r = await dc('DELETE', `/users/@me/guilds/${gid}`);
  const gone = r.status === 404 || r.code === UNKNOWN_GUILD; // not in it any more: the same as leaving
  if (!r.ok && !gone) return { ok: false, error: explain(r), clean: c };
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO guilds (id, created_at, updated_at) VALUES (?1, ?2, ?2)').bind(gid, now),
    env.DB.prepare('UPDATE guilds SET removed_at = ?2, left_by = ?3, updated_at = ?2 WHERE id = ?1').bind(gid, now, by),
    env.DB.prepare("UPDATE deliveries SET status = 'dropped', error = 'PatchPing left this server' WHERE status = 'queued' AND guild_id = ?1").bind(gid),
    dropQueuedDms(env, gid, 'PatchPing left the server that added this game'),
    env.DB.prepare('DELETE FROM panel_heal WHERE guild_id = ?1').bind(gid), // nothing to fix in a server it left
  ]);
  if (env.GATEWAY) { try { await env.GATEWAY.get(env.GATEWAY.idFromName('gateway')).fetch(`https://gateway/forget?g=${gid}`, { method: 'POST' }); } catch { /* within a minute anyway */ } }
  return { ok: true, until: now + KEEP_DAYS * DAY, clean: c };
}
