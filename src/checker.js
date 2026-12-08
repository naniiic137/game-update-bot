// The cron (every 5 minutes): 1) read the games that are due (each source once, whatever the number of servers
// following it; a game is read every 15 minutes), 2) every new update becomes ONE row in `updates` and one queued
// delivery per server channel and per person (DMs) following it, 3) send queued deliveries, 4) once an hour, tidy up.
//
// Budgets (Cloudflare Workers free plan: 50 subrequests per run, web reads and Discord calls together):
//   at most RUN.sourceBudget web reads for the games, the rest (up to RUN.budget) for Discord; what doesn't fit
//   waits for the next run (nothing is lost: deliveries stay queued).
// Never a flood: at most RUN.perGuildRun messages per server per run and RUN.perGuildHour per hour, at most
//   RUN.perTargetRun per channel per run (Discord's per-channel limit is about 5 per 5 s); a 429 waits retry_after.
// Never twice: one update per (game, key) (UNIQUE), one delivery per (update, target) (UNIQUE), and the first read
//   of a game (or a read after more than 2 days without one) only saves what is there.
// Cleaning: a deleted channel is forgotten (the server is told in /updates list and on the website); 3 refused posts
//   in a row → the bot asks Discord whether it is still in the server; if not, the server is marked removed (nothing
//   is sent there) and its rows go after 30 days. A person whose DMs are closed is paused until they use /updates dm.
import { KINDS, makeNet } from './sources.js';
import { buildEmbed, titleOf, withPickHint } from './embeds.js';
import { makeDiscord, explain, GONE_CHANNEL, MISSING_ACCESS, MISSING_PERMS, CANNOT_DM, UNKNOWN_GUILD, UNKNOWN_USER } from './discord.js';
import { failureStmt, LIMITS } from './store.js';
import { BY_ID } from './catalog.js';
import { siteOf } from './site.js';
import { postOf, recordStmt } from './latest.js';
import { sendDm, dmGate, viaServerOff } from './dm.js';
import { parse, httpUrl, MINUTE, HOUR, DAY } from './util.js';

export const RUN = {
  budget: 45, sourceBudget: 24, sourcesMax: 30, deliveriesMax: 80,
  perGuildRun: 5, perGuildHour: 20, perTargetRun: 3,
  tries: 5, maxAge: 24 * HOUR, every: LIMITS.every, maxBackoff: 2 * HOUR, reprimeAfter: 48 * HOUR, probeAfter: 3,
  gateEvery: 5000, // 08/12: the DM switches are read again before a DM when the run is this old (src/dm.js dmGate)
};

const DUE = `SELECT s.* FROM sources s WHERE s.next_check <= ?1 AND (
  EXISTS (SELECT 1 FROM subs x JOIN guilds g ON g.id = x.guild_id WHERE x.source_id = s.id AND x.enabled = 1 AND g.removed_at IS NULL AND COALESCE(x.channel_id, g.channel_id) IS NOT NULL)
  OR EXISTS (SELECT 1 FROM dm_subs d LEFT JOIN dm_users m ON m.user_id = d.user_id LEFT JOIN dm_prefs p ON p.user_id = d.user_id WHERE d.source_id = s.id AND m.blocked_at IS NULL AND COALESCE(p.off, 0) = 0))
  ORDER BY s.next_check, s.id LIMIT ?2`;
const FAN_CHANNELS = `INSERT OR IGNORE INTO deliveries (update_id, kind, guild_id, target, role_id, status, next_at, created_at)
  SELECT u.id, 'channel', s.guild_id, COALESCE(s.channel_id, g.channel_id), s.role_id, 'queued', ?3, ?3
  FROM subs s JOIN guilds g ON g.id = s.guild_id JOIN updates u ON u.source_id = ?1 AND u.ukey = ?2 AND u.created_at = ?3
  WHERE s.source_id = ?1 AND s.enabled = 1 AND g.removed_at IS NULL AND COALESCE(s.channel_id, g.channel_id) IS NOT NULL`;
const FAN_DMS = `INSERT OR IGNORE INTO deliveries (update_id, kind, guild_id, target, role_id, status, next_at, created_at)
  SELECT u.id, 'dm', NULL, d.user_id, NULL, 'queued', ?3, ?3
  FROM dm_subs d JOIN updates u ON u.source_id = ?1 AND u.ukey = ?2 AND u.created_at = ?3 LEFT JOIN dm_users m ON m.user_id = d.user_id
  WHERE d.source_id = ?1 AND m.blocked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM dm_prefs p WHERE p.user_id = d.user_id AND p.off = 1)
    AND NOT EXISTS (SELECT 1 FROM dm_mutes x WHERE x.user_id = d.user_id AND x.source_id = d.source_id)
    AND NOT ${viaServerOff('d')}`; // 08/12: "Stop these DMs", "Mute <game>"; round 2: "DMs from this server: off"

export async function runCron(env, now = Date.now(), opts = {}) {
  const sum = { checked: [], skipped: 0, events: [], sent: 0, failed: 0, deferred: 0, dropped: 0, removedGuilds: [], reads: 0, discordCalls: 0 };
  const net = makeNet(), dc = makeDiscord(env, opts);
  await checkSources(env, now, net, sum);
  sum.reads = net.used;
  await deliver(env, now, dc, (opts.budget ?? RUN.budget) - net.used, sum);
  sum.discordCalls = dc.calls;
  if (opts.purge ?? new Date(now).getUTCMinutes() < 5) await purge(env, now);
  return sum;
}

// ---- 1 + 2: read the due games once each, queue what is new
export async function checkSources(env, now, net, sum) {
  const rows = (await env.DB.prepare(DUE).bind(now, RUN.sourcesMax).all()).results || [];
  const st = [];
  for (const row of rows) {
    const k = KINDS[row.kind];
    if (!k) continue;
    const cfg = parse(row.config, {});
    if (net.used + k.cost(cfg) + (k.enrichCost || 0) > RUN.sourceBudget) { sum.skipped++; continue; } // next run
    const before = net.errors.length;
    let snap = null;
    try { snap = await k.read(cfg, net); } catch (e) { net.errors.push(String(e?.message || e)); }
    if (!snap) { // couldn't read it: try again later, waiting longer each time (15 min, 30, 60, then every 2 h)
      const fails = (row.fails || 0) + 1, wait = Math.min(RUN.every * 2 ** (fails - 1), RUN.maxBackoff);
      st.push(env.DB.prepare('UPDATE sources SET fails = ?2, last_error = ?3, next_check = ?4 WHERE id = ?1').bind(row.id, fails, net.errors.slice(before).join('; ').slice(0, 300) || 'no answer', now + wait));
      sum.checked.push({ id: row.id, ok: false });
      continue;
    }
    const stale = row.primed && row.last_check && now - row.last_check > RUN.reprimeAfter;
    const prev = row.primed && !stale ? parse(row.state, null) : null;
    const seenList = parse(row.seen, []), seen = new Set(seenList);
    const d = k.diff(prev, snap, cfg, seen, now);
    const src = { ...(BY_ID.get(row.id) || {}), id: row.id, name: row.name, kind: row.kind, cfg };
    let last = null; // the newest update of this read (events come oldest first): kept for /updates latest
    for (const ev of d.events) {
      let info = ev.info;
      if (k.enrich) { try { info = await k.enrich(info, net); } catch { /* flavour text only */ } }
      const embed = buildEmbed(src, info, now, siteOf(env));
      st.push(env.DB.prepare('INSERT OR IGNORE INTO updates (source_id, ukey, title, url, embed, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(row.id, ev.key, titleOf(src, info), httpUrl(info.url) || null, JSON.stringify(embed), now));
      st.push(env.DB.prepare(FAN_CHANNELS).bind(row.id, ev.key, now));
      st.push(env.DB.prepare(FAN_DMS).bind(row.id, ev.key, now));
      sum.events.push({ id: row.id, key: ev.key });
      last = postOf(src, ev.key, info, embed, now);
    }
    if (last) st.push(recordStmt(env, row.id, last));
    const nextSeen = [...seenList, ...d.seenAdd.filter((x, i, a) => !seen.has(x) && a.indexOf(x) === i)].slice(-LIMITS.seenKept);
    st.push(env.DB.prepare('UPDATE sources SET state = ?2, seen = ?3, primed = 1, next_check = ?4, last_check = ?5, last_change = CASE WHEN ?6 THEN ?5 ELSE last_change END, fails = 0, last_error = NULL WHERE id = ?1')
      .bind(row.id, d.state ? JSON.stringify(d.state) : row.state, JSON.stringify(nextSeen), now + RUN.every, now, d.events.length ? 1 : 0));
    sum.checked.push({ id: row.id, ok: true, primed: !prev, events: d.events.length });
  }
  if (st.length) await env.DB.batch(st);
}

// ---- 3: send what is queued, within the budget and the per-server limits
export async function deliver(env, now, dc, budget, sum) {
  if (budget <= 0) return;
  const due = (await env.DB.prepare(`SELECT d.*, u.embed, u.source_id, o.name AS game_name, m.dm_channel_id, pr.off AS dm_off, CASE WHEN mu.user_id IS NULL THEN 0 ELSE 1 END AS dm_muted, CASE WHEN ds.via_server IS NOT NULL AND ${viaServerOff('ds')} THEN 1 ELSE 0 END AS srv_off, g.fail_streak, g.removed_at, g.pings_off, CASE WHEN p.ping_all = 1 THEN p.all_role_id END AS all_role, p.message_id AS picker FROM deliveries d JOIN updates u ON u.id = d.update_id
    LEFT JOIN sources o ON o.id = u.source_id LEFT JOIN dm_users m ON d.kind = 'dm' AND m.user_id = d.target
    LEFT JOIN dm_prefs pr ON d.kind = 'dm' AND pr.user_id = d.target LEFT JOIN dm_mutes mu ON d.kind = 'dm' AND mu.user_id = d.target AND mu.source_id = u.source_id
    LEFT JOIN dm_subs ds ON d.kind = 'dm' AND ds.user_id = d.target AND ds.source_id = u.source_id
    LEFT JOIN guilds g ON g.id = d.guild_id LEFT JOIN panels p ON d.kind = 'channel' AND p.guild_id = d.guild_id
    WHERE d.status = 'queued' AND d.next_at <= ?1 ORDER BY d.id LIMIT ?2`).bind(now, RUN.deliveriesMax).all()).results || [];
  if (!due.length) return;
  const hour = new Map(((await env.DB.prepare("SELECT COALESCE(guild_id, 'u:' || target) AS k, COUNT(*) AS n FROM deliveries WHERE status = 'sent' AND sent_at > ?1 GROUP BY k").bind(now - HOUR).all()).results || []).map((r) => [r.k, r.n]));
  const st = [], perGuild = new Map(), perTarget = new Map(), dead = new Map(), gone = new Set(), streak = new Map(), dmChannel = new Map();
  let stop = false;
  const gate = dmGate(env, due, { every: RUN.gateEvery });
  const done = (d, status, error = null) => st.push(env.DB.prepare('UPDATE deliveries SET status = ?2, error = ?3, tries = tries + ?4, sent_at = CASE WHEN ?2 = \'sent\' THEN ?5 ELSE sent_at END WHERE id = ?1').bind(d.id, status, error, status === 'sent' || status === 'failed' ? 1 : 0, now));
  const later = (d, ms, error = null, tried = 1) => st.push(env.DB.prepare('UPDATE deliveries SET next_at = ?2, error = ?3, tries = tries + ?4 WHERE id = ?1').bind(d.id, now + ms, error, tried));
  const log = (d, error) => st.push(failureStmt(env, { guild: d.guild_id, user: d.kind === 'dm' ? d.target : null, source: d.source_id || null, target: d.kind === 'dm' ? null : d.target, error }, now));
  for (const d of due) {
    const gk = d.guild_id || 'u:' + d.target, tk = d.kind + ':' + d.target;
    if (d.removed_at || gone.has(d.guild_id)) { done(d, 'dropped', 'the bot is no longer in this server'); sum.dropped++; continue; }
    if (dead.has(tk)) { done(d, 'failed', dead.get(tk)); sum.failed++; continue; }
    if (now - d.created_at > RUN.maxAge) { done(d, 'dropped', 'not sent within 24 hours'); log(d, 'An update was skipped: it could not be sent within 24 hours.'); sum.dropped++; continue; }
    if (stop || dc.calls >= budget) break;
    const pg = perGuild.get(gk) || 0;
    if (pg >= RUN.perGuildRun || (hour.get(gk) || 0) + pg >= RUN.perGuildHour || (perTarget.get(tk) || 0) >= RUN.perTargetRun) { sum.deferred++; continue; } // stays queued: next run
    // 06/12: a server with a game picker: the footer also says "Pick your games: /games" (newcomers learn it)
    const embed = d.kind === 'channel' && d.picker ? withPickHint(parse(d.embed, {})) : parse(d.embed, {});
    let r;
    if (d.kind === 'dm') {
      // 08/12: through src/dm.js (the person's "Stop these DMs" / "Mute <game>", and the buttons under the DM)
      const off = await gate(d.target, d.source_id); // read again if the run is a few seconds old (a Stop pressed meanwhile)
      if (off) { done(d, 'dropped', d.srv_off ? 'DMs from the server that added this game are off' : 'the person turned these DMs off'); sum.dropped++; continue; }
      const known = dmChannel.get(d.target) || d.dm_channel_id;
      if (!known && dc.calls + 2 > budget) break;
      const s = await sendDm(env, dc, d.target, { embeds: [embed], allowed_mentions: { parse: [] } }, { channel: known, game: { id: d.source_id, name: d.game_name }, off });
      if (s.off) { done(d, 'dropped', 'the person turned these DMs off'); sum.dropped++; continue; }
      if (s.stage === 'open') {
        const o = s.res;
        if (o.status === 429) { later(d, o.retryAfter || 5000, 'rate limited', 0); if (o.global) stop = true; sum.deferred++; continue; }
        if (o.status >= 500 || o.network) { retry(d, o); continue; }
        blockDm(d, explain(o)); continue;
      }
      if (s.opened) {
        dmChannel.set(d.target, s.channel);
        st.push(env.DB.prepare('INSERT INTO dm_users (user_id, dm_channel_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (user_id) DO UPDATE SET dm_channel_id = ?2').bind(d.target, s.channel, now));
      }
      r = s.res;
    } else {
      // the game's role, and the game picker's All role (05/12: when 'ping All' is on for the server); round 2: the
      // server's "Pings in this server: off" = the post mentions nobody
      const roles = d.pings_off ? [] : [...new Set([d.role_id, d.all_role].filter(Boolean))];
      const body = roles.length ? { content: roles.map((x) => `<@&${x}>`).join(' '), embeds: [embed], allowed_mentions: { roles } } : { embeds: [embed], allowed_mentions: { parse: [] } };
      r = await dc('POST', `/channels/${d.target}/messages`, body);
    }
    perGuild.set(gk, pg + 1); perTarget.set(tk, (perTarget.get(tk) || 0) + 1);
    if (r.ok) {
      done(d, 'sent'); sum.sent++;
      if (d.kind === 'channel' && (d.fail_streak || streak.get(d.guild_id))) { st.push(env.DB.prepare('UPDATE guilds SET fail_streak = 0 WHERE id = ?1').bind(d.guild_id)); streak.set(d.guild_id, 0); d.fail_streak = 0; }
      if (r.remaining === 0) perTarget.set(tk, Infinity); // that channel's bucket is spent: the rest waits for the next run
      continue;
    }
    if (r.status === 429) { later(d, r.retryAfter || 5000, 'rate limited', 0); sum.deferred++; if (r.global) stop = true; else perTarget.set(tk, Infinity); continue; }
    if (r.status === 401) { stop = true; console.error('Discord refused the bot token (401): check DISCORD_TOKEN'); continue; }
    if (r.network || r.status >= 500) { retry(d, r); continue; }
    if (d.kind === 'dm') { if ([CANNOT_DM, UNKNOWN_USER, GONE_CHANNEL, MISSING_ACCESS].includes(r.code) || r.status === 403) blockDm(d, explain(r)); else { done(d, 'failed', explain(r)); log(d, `DM not sent: ${explain(r)}`); sum.failed++; } continue; }
    // a server channel refused the post
    const why = explain(r);
    done(d, 'failed', why); sum.failed++;
    if (r.code === GONE_CHANNEL || r.status === 404) {
      dead.set(tk, why);
      st.push(env.DB.prepare('UPDATE guilds SET channel_id = NULL WHERE id = ?1 AND channel_id = ?2').bind(d.guild_id, d.target));
      st.push(env.DB.prepare('UPDATE subs SET channel_id = NULL WHERE guild_id = ?1 AND channel_id = ?2').bind(d.guild_id, d.target));
      st.push(env.DB.prepare("UPDATE deliveries SET status = 'failed', error = ?3 WHERE status = 'queued' AND guild_id = ?1 AND target = ?2").bind(d.guild_id, d.target, why));
      log(d, `The update channel <#${d.target}> was deleted. Pick a new one with /updates setup (or on the website).`);
      continue;
    }
    if (r.code === MISSING_ACCESS || r.code === MISSING_PERMS || r.status === 403) {
      dead.set(tk, why);
      log(d, `Couldn't post in <#${d.target}>: ${why}.`);
      const s = (streak.get(d.guild_id) ?? d.fail_streak ?? 0) + 1;
      streak.set(d.guild_id, s);
      st.push(env.DB.prepare('UPDATE guilds SET fail_streak = ?2 WHERE id = ?1').bind(d.guild_id, s));
      if (s >= RUN.probeAfter && dc.calls < budget) { // is the bot still in that server?
        const p = await dc('GET', `/guilds/${d.guild_id}`);
        if (p.status === 404 || p.code === UNKNOWN_GUILD || p.code === MISSING_ACCESS || p.status === 403) {
          gone.add(d.guild_id); sum.removedGuilds.push(d.guild_id);
          st.push(env.DB.prepare('UPDATE guilds SET removed_at = ?2 WHERE id = ?1').bind(d.guild_id, now));
          st.push(env.DB.prepare("UPDATE deliveries SET status = 'dropped', error = 'the bot is no longer in this server' WHERE status = 'queued' AND guild_id = ?1").bind(d.guild_id));
        }
      }
      continue;
    }
    log(d, `Couldn't post in <#${d.target}>: ${why}.`);
  }
  if (st.length) await env.DB.batch(st);

  function retry(d, r) {
    if ((d.tries || 0) + 1 >= RUN.tries) { done(d, 'failed', explain(r)); log(d, `Gave up after ${RUN.tries} tries: ${explain(r)}.`); sum.failed++; }
    else { later(d, 2 ** (d.tries || 0) * 2 * MINUTE, explain(r)); sum.deferred++; }
  }
  function blockDm(d, why) {
    dead.set('dm:' + d.target, why);
    done(d, 'failed', why); sum.failed++;
    st.push(env.DB.prepare('INSERT INTO dm_users (user_id, blocked_at, created_at) VALUES (?1, ?2, ?2) ON CONFLICT (user_id) DO UPDATE SET blocked_at = ?2, dm_channel_id = NULL').bind(d.target, now));
    st.push(env.DB.prepare("UPDATE deliveries SET status = 'failed', error = ?2 WHERE status = 'queued' AND kind = 'dm' AND target = ?1").bind(d.target, why));
    log(d, `DMs paused: ${why}. Use /updates dm again to turn them back on.`);
  }
}

// ---- 4: tidy up (once an hour)
export async function purge(env, now) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM deliveries WHERE status != 'queued' AND created_at < ?1").bind(now - 14 * DAY),
    env.DB.prepare('DELETE FROM updates WHERE created_at < ?1 AND id NOT IN (SELECT update_id FROM deliveries)').bind(now - 90 * DAY),
    env.DB.prepare('DELETE FROM failures WHERE at < ?1').bind(now - 30 * DAY),
    env.DB.prepare('DELETE FROM subs WHERE guild_id IN (SELECT id FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?1)').bind(now - 30 * DAY),
    env.DB.prepare('DELETE FROM panel_picks WHERE guild_id IN (SELECT id FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?1)').bind(now - 30 * DAY),
    env.DB.prepare('DELETE FROM panels WHERE guild_id IN (SELECT id FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?1)').bind(now - 30 * DAY),
    env.DB.prepare('DELETE FROM panel_heal WHERE guild_id IN (SELECT id FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?1)').bind(now - 30 * DAY),
    env.DB.prepare('DELETE FROM dm_subs WHERE via_server IN (SELECT id FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?1)').bind(now - 30 * DAY), // round 2: a left server's picker DM games
    env.DB.prepare('DELETE FROM guilds WHERE removed_at IS NOT NULL AND removed_at < ?1').bind(now - 30 * DAY),
    env.DB.prepare('DELETE FROM cooldowns WHERE until < ?1').bind(now),
    env.DB.prepare('DELETE FROM web_sessions WHERE expires_at < ?1').bind(now),
  ]);
}
