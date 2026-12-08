// Every DM PatchPing sends goes through sendDm() below (08/12, the owner: "he keeps sending me DMs and I don't know
// how to turn it off"). It is the ONE place that:
//   1. checks the person's "Stop these DMs" switch (dm_prefs.off): off = nothing is sent, from any server, ever;
//   2. opens the DM channel (POST /users/@me/channels: no other file does that, tests/dm.test.js checks it);
//   3. puts the buttons under the message: "Stop these DMs", "Change my games" and, for a game's update, "Mute <game>".
//   4. (round 2) checks the server's "DMs from this server" switch (guilds.dms_off) when the DM comes from a server
//      (opts.server): a DM from a server whose staff turned its DMs off is not sent.
// Callers: the cron's update DMs (src/checker.js), /updates latest in DMs (src/latest.js), test DMs
// (src/interactions.js sendTestDm, also the website's "Test my DMs"), the game picker's "DM me" hello (src/panel.js).
// The buttons work in DMs (no server): src/interactions.js dmButton() handles custom_id "dm:...".
import { BY_ID } from './catalog.js';
import { clip } from './util.js';

export const STOP_ID = 'dm:stop', ON_ID = 'dm:on', SETTINGS_ID = 'dm:settings', UNMUTES_ID = 'dm:unmutes';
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

// ---- the server's switch (round 2): "DMs from this server: off" (or PatchPing left / was removed from it)
export async function serverDmsOff(env, gid) {
  if (!gid) return false;
  const g = await env.DB.prepare('SELECT dms_off, removed_at FROM guilds WHERE id = ?1').bind(gid).first();
  return !!(g?.dms_off || g?.removed_at);
}
// SQL: a DM game (dm_subs row `alias`) that came from a server whose DMs are off → true. Used by the cron's queueing
// (src/checker.js), its outbox read and the gate below, so they all mean the same thing.
export const viaServerOff = (alias = 'd') => `EXISTS (SELECT 1 FROM guilds vg WHERE vg.id = ${alias}.via_server AND (vg.dms_off = 1 OR vg.removed_at IS NOT NULL))`;

// ---- muting one game (a button on that game's update DM)
export const mutedGames = async (env, uid) => (await mutedList(env, uid)).map((r) => r.id);
// their muted games with a name to show: the catalogue's short name, else the source's own name → [{ id, name }]
export async function mutedList(env, uid) {
  const rows = ((await env.DB.prepare('SELECT m.source_id, o.name FROM dm_mutes m LEFT JOIN sources o ON o.id = m.source_id WHERE m.user_id = ?1 ORDER BY m.created_at, m.source_id').bind(uid).all()).results) || [];
  return rows.map((r) => ({ id: r.source_id, name: gameName(r.source_id, r.name) }));
}
export async function muteGame(env, uid, sid, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO dm_mutes (user_id, source_id, created_at) VALUES (?1, ?2, ?3)').bind(uid, sid, now),
    env.DB.prepare('DELETE FROM dm_subs WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid),
    env.DB.prepare("UPDATE deliveries SET status = 'dropped', error = 'the person muted this game' WHERE status = 'queued' AND kind = 'dm' AND target = ?1 AND update_id IN (SELECT id FROM updates WHERE source_id = ?2)").bind(uid, sid),
  ]);
}
// Undo: the mute goes and the game comes back to their DMs. Only a game they really muted (a dm_mutes row): an old or
// made-up "Unmute" button changes nothing. → true when it was muted
export async function unmuteGame(env, uid, sid, now = Date.now()) {
  const [, del] = await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO dm_subs (user_id, source_id, created_at) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM sources WHERE id = ?2) AND EXISTS (SELECT 1 FROM dm_mutes WHERE user_id = ?1 AND source_id = ?2)').bind(uid, sid, now),
    env.DB.prepare('DELETE FROM dm_mutes WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid),
  ]);
  return (del?.meta?.changes || 0) > 0;
}
// a game turned on in their DM games by hand lifts its mute (store.js setDm / setDmMany)
export const unmuteStmt = (env, uid, sid) => env.DB.prepare('DELETE FROM dm_mutes WHERE user_id = ?1 AND source_id = ?2').bind(uid, sid);

// ---- the cron's view of the switches for one run (src/checker.js deliver): read with the outbox (no query per DM),
// then read again right before a DM whenever the last read is older than `every` ms, so a Stop pressed while a run
// is sending counts within seconds (at most a couple of small queries per run: the free plan counts them).
// due = the outbox rows (kind, target, source_id, dm_off, dm_muted, srv_off) → async (uid, sid) → true = don't send
// srv_off (round 2): that DM game came from a server whose staff turned "DMs from this server" off
export function dmGate(env, due, { every = 5000, clock = Date.now } = {}) {
  const dms = due.filter((d) => d.kind === 'dm');
  const users = [...new Set(dms.map((d) => d.target))].slice(0, 90);
  let off = new Set(dms.filter((d) => d.dm_off).map((d) => d.target));
  let muted = new Set(dms.filter((d) => d.dm_muted || d.srv_off).map((d) => `${d.target}|${d.source_id}`));
  let at = clock();
  return async (uid, sid) => {
    if (users.length && clock() - at >= every) {
      const ph = users.map((_, n) => '?' + (n + 1)).join(', ');
      const [a, b, c] = await env.DB.batch([
        env.DB.prepare(`SELECT user_id FROM dm_prefs WHERE off = 1 AND user_id IN (${ph})`).bind(...users),
        env.DB.prepare(`SELECT user_id, source_id FROM dm_mutes WHERE user_id IN (${ph})`).bind(...users),
        env.DB.prepare(`SELECT ds.user_id, ds.source_id FROM dm_subs ds WHERE ds.user_id IN (${ph}) AND ds.via_server IS NOT NULL AND ${viaServerOff('ds')}`).bind(...users),
      ]);
      off = new Set((a.results || []).map((r) => r.user_id));
      muted = new Set([...(b.results || []), ...(c.results || [])].map((r) => `${r.user_id}|${r.source_id}`));
      at = clock();
    }
    return off.has(uid) || muted.has(`${uid}|${sid}`);
  };
}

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
//       call ((method, path, body) → Discord's answer; default dc, /updates latest passes a patient one),
//       server (the server this DM comes from: its "DMs from this server" switch is checked)
// → { ok: false, off: true } (they turned DMs off: nothing was called)
//   { ok: false, serverOff: true } (the server's staff turned DMs from that server off: nothing was called)
//   { ok: false, stage: 'open', res } (the DM channel couldn't be opened)
//   { ok, stage: 'send', channel, opened, res } (res = Discord's answer to the message)
export async function sendDm(env, dc, uid, body, { channel = null, game = null, off, call = dc, server = null } = {}) {
  if (off === undefined) off = await dmsOff(env, uid);
  if (off) return { ok: false, off: true };
  if (server && (await serverDmsOff(env, server))) return { ok: false, serverOff: true };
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
// what a person is told when a DM from this server was asked for while the server's staff turned its DMs off
export const SERVER_OFF_TEXT = "🔕 **DMs from this server are off** (the server's staff switched them off with `/updates server`), so nothing was sent. Games you turned on yourself in `/mysettings` → **My DM games** still come.";
