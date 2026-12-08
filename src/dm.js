// Every DM PatchPing sends goes through sendDm() below (08/12, the owner: "he keeps sending me DMs and I don't know
// how to turn it off"). It is the ONE place that:
//   1. checks the person's "Stop these DMs" switch (dm_prefs.off): off = nothing is sent, from any server, ever;
//   2. opens the DM channel (POST /users/@me/channels: no other file does that, tests/dm.test.js checks it);
//   3. puts the buttons under the message: "Stop these DMs", "Change my games" and, for a game's update, "Mute <game>".
// Callers: the cron's update DMs (src/checker.js), /updates latest in DMs (src/latest.js), test DMs
// (src/interactions.js sendTestDm, also the website's "Test my DMs"), the game picker's "DM me" hello (src/panel.js).
// The buttons work in DMs (no server): src/interactions.js dmButton() handles custom_id "dm:...".
import { BY_ID } from './catalog.js';
import { clip } from './util.js';

export const STOP_ID = 'dm:stop', ON_ID = 'dm:on', SETTINGS_ID = 'dm:settings';
export const muteId = (sid) => `dm:mute:${sid}`;
export const unmuteId = (sid) => `dm:unmute:${sid}`;
const fits = (id) => id.length <= 100; // Discord: custom_id is at most 100 characters

// ---- the switch
export async function dmsOff(env, uid) {
  const r = await env.DB.prepare('SELECT off FROM dm_prefs WHERE user_id = ?1').bind(uid).first();
  return !!r?.off;
}
// off = true: nothing is sent any more (DMs already queued for them are dropped); false: back on (their games were kept)
export async function setDmsOff(env, uid, off, now = Date.now()) {
  const st = [env.DB.prepare('INSERT INTO dm_prefs (user_id, off, off_at, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (user_id) DO UPDATE SET off = ?2, off_at = ?3, updated_at = ?4').bind(uid, off ? 1 : 0, off ? now : null, now)];
  if (off) st.push(env.DB.prepare("UPDATE deliveries SET status = 'dropped', error = 'the person turned PatchPing DMs off' WHERE status = 'queued' AND kind = 'dm' AND target = ?1").bind(uid));
  else st.push(env.DB.prepare('UPDATE dm_users SET blocked_at = NULL WHERE user_id = ?1').bind(uid)); // turning DMs on = try them again
  await env.DB.batch(st);
}

// ---- muting one game (a button on that game's update DM)
export const mutedGames = async (env, uid) => (((await env.DB.prepare('SELECT source_id FROM dm_mutes WHERE user_id = ?1').bind(uid).all()).results) || []).map((r) => r.source_id);
export async function muteGame(env, uid, sid, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO dm_mutes (user_id, source_id, created_at) VALUES (?1, ?2, ?3)').bind(uid, sid, now),
    env.DB.prepare('DELETE FROM dm_subs WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid),
    env.DB.prepare("UPDATE deliveries SET status = 'dropped', error = 'the person muted this game' WHERE status = 'queued' AND kind = 'dm' AND target = ?1 AND update_id IN (SELECT id FROM updates WHERE source_id = ?2)").bind(uid, sid),
  ]);
}
// Undo: the mute goes and the game comes back to their DMs
export async function unmuteGame(env, uid, sid, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM dm_mutes WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid),
    env.DB.prepare('INSERT OR IGNORE INTO dm_subs (user_id, source_id, created_at) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?2)').bind(uid, sid, now),
  ]);
}
// a game turned on in their DM games by hand lifts its mute (store.js setDm / setDmMany)
export const unmuteStmt = (env, uid, sid) => env.DB.prepare('DELETE FROM dm_mutes WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid);

// ---- the buttons under every DM
export const gameName = (id, name = null) => BY_ID.get(id)?.short || BY_ID.get(id)?.name || name || id;
export function dmButtons({ game = null } = {}) {
  const row = [
    { type: 2, style: 4, custom_id: STOP_ID, label: 'Stop these DMs', emoji: { name: '🔕' } },
    { type: 2, style: 2, custom_id: SETTINGS_ID, label: 'Change my games', emoji: { name: '⚙️' } },
  ];
  if (game?.id && fits(muteId(game.id)) && fits(unmuteId(game.id))) row.push({ type: 2, style: 2, custom_id: muteId(game.id), label: clip(`Mute ${gameName(game.id, game.name)}`, 80), emoji: { name: '🔇' } });
  return { type: 1, components: row };
}
export const withDmButtons = (body, opts = {}) => ({ ...body, components: [...(body.components || []).slice(0, 4), dmButtons(opts)] });

// ---- THE way to DM someone. body = the message ({ content?, embeds?, allowed_mentions? }); the buttons are added.
// opts: channel (their DM channel when known: nothing is opened), game ({ id, name }: adds "Mute <game>"),
//       off (the switch when the caller already read it with its own query, like the cron; else it is read here),
//       call ((method, path, body) → Discord's answer; default dc, /updates latest passes a patient one)
// → { ok: false, off: true } (they turned DMs off: nothing was called)
//   { ok: false, stage: 'open', res } (the DM channel couldn't be opened)
//   { ok, stage: 'send', channel, opened, res } (res = Discord's answer to the message)
export async function sendDm(env, dc, uid, body, { channel = null, game = null, off, call = dc } = {}) {
  if (off === undefined) off = await dmsOff(env, uid);
  if (off) return { ok: false, off: true };
  let ch = channel, opened = false;
  if (!ch) {
    const o = await call('POST', '/users/@me/channels', { recipient_id: uid });
    if (!o.ok || !o.data?.id) return { ok: false, stage: 'open', res: o };
    ch = o.data.id; opened = true;
  }
  const r = await call('POST', `/channels/${ch}/messages`, withDmButtons(body, { game }));
  return { ok: !!r.ok, stage: 'send', channel: ch, opened, res: r };
}

// what a person is told when they asked for a DM (a test, /updates latest) while their DMs are off
export const OFF_TEXT = "🔕 **Your DMs from PatchPing are off** (you pressed **Stop these DMs**), so nothing was sent. Turn them back on with the button below or with `/mysettings`.";
export const onButton = () => ({ type: 1, components: [{ type: 2, style: 3, custom_id: ON_ID, label: 'Turn DMs back on', emoji: { name: '🔔' } }] });
