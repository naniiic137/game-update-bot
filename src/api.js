// The website's API. Public: /api/public (invite links + catalogue) and /api/img/* (pictures the page may not load
// from elsewhere). The rest needs a link (src/links.js), sent as "Authorization: Bearer <token>": a server link
// (/updates web, or "Your servers" after signing in) for /api/manage/*, a personal link (/updates dm, or "My DM
// updates" after signing in) for /api/me/*. A link only ever opens its own server or person. /api/session* is the
// optional "Sign in with Discord" (src/auth.js).
import { readLink } from './links.js';
import { makeDiscord, explain } from './discord.js';
import { makeNet, steamSearch } from './sources.js';
import { BY_ID, BY_APPID, steamArtUrl } from './catalog.js';
import { inviteUrl, userInstallUrl, siteOf } from './site.js';
import {
  getGuild, setGuildChannel, serverGames, setSub, customCount, addGame, removeSub, getDmUser, ensureDmUser,
  userGames, setDm, failuresOf, recentUpdates, cooldown, catalogView, lastByGame, LIMITS,
} from './store.js';
import { json, ID } from './util.js';
import { TEST_GAP, postTest, sendTestDm, sourceFor } from './interactions.js';
import { authOn, handleSession } from './auth.js';
import { picker } from './api-picker.js';
import { LATEST, planServer, resend } from './latest.js';
import { dmsOff, setDmsOff, mutedList } from './dm.js';
import { serverSwitches, setServerSwitches } from './server.js';
import { helpData } from './help.js';
import { makeIo, refreshPanel } from './panel.js';
import { botView, serverStats, manageExtra, meExtra } from './api-web.js';

const OFF_WEB = 'Your DMs from PatchPing are off (you pressed Stop these DMs). Turn them back on above (or with /mysettings in Discord), then try again.';

const META_TTL = 60000, meta = new Map(); // a server's channels and roles, kept a minute per Worker instance

export async function handleApi(request, env, ctx, url) {
  const p = url.pathname, method = request.method;
  if (p === '/api/public' && method === 'GET') {
    return json({ appId: env.APP_ID || null, invite: env.APP_ID ? inviteUrl(env.APP_ID) : null, invitePings: env.APP_ID ? inviteUrl(env.APP_ID, true) : null, userInstall: env.APP_ID ? userInstallUrl(env.APP_ID) : null, signIn: authOn(env), catalog: catalogView(), help: helpData() }, 200, { 'cache-control': 'public, max-age=300' });
  }
  if (p.startsWith('/api/img/') && method === 'GET') return image(p);
  let body = {};
  if (method === 'POST') {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return json({ error: 'Send JSON.' }, 415);
    const t = await request.text();
    if (t.length > 4000) return json({ error: 'Too big.' }, 413);
    try { body = JSON.parse(t || '{}') || {}; } catch { return json({ error: 'Bad JSON.' }, 400); }
    if (typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Bad JSON.' }, 400);
  } else if (method !== 'GET') return json({ error: 'Method not allowed.' }, 405);

  if (p === '/api/session' || p.startsWith('/api/session/')) return handleSession(request, env, url, p, method, body);
  // web round 3: like /api/session, a browser's Origin, when sent, must be this site (the links are Bearer tokens, so
  // another site can't use them anyway; this is a second lock)
  const origin = request.headers.get('origin');
  if (method === 'POST' && origin && origin !== url.origin && origin !== siteOf(env, url.origin)) return json({ error: 'Wrong origin.' }, 403);
  if (p.startsWith('/api/manage')) {
    const a = await auth(request, env, 'g');
    if (a.error) return a.error;
    return manage(env, a, p.slice('/api/manage'.length) || '/', method, body, url);
  }
  if (p.startsWith('/api/me')) {
    const a = await auth(request, env, 'u');
    if (a.error) return a.error;
    return me(env, a, p.slice('/api/me'.length) || '/', method, body, url, request);
  }
  return json({ error: 'Not found.' }, 404);
}

// ---- pictures from Steam's and Discord's image servers, served from this site (its pages only load their own files)
const IMG_TYPES = /^image\/(png|jpeg|webp|gif)$/;
export function imageSource(p) {
  let m;
  if ((m = /^\/api\/img\/steam\/(\d{1,10})$/.exec(p))) return steamArtUrl(m[1]);
  if ((m = /^\/api\/img\/guild\/(\d{15,25})\/((?:a_)?[0-9a-f]{32})$/.exec(p))) return `https://cdn.discordapp.com/icons/${m[1]}/${m[2]}.png?size=128`;
  if ((m = /^\/api\/img\/user\/(\d{15,25})\/((?:a_)?[0-9a-f]{32})$/.exec(p))) return `https://cdn.discordapp.com/avatars/${m[1]}/${m[2]}.png?size=128`;
  return null;
}
async function image(p) {
  const src = imageSource(p);
  if (!src) return json({ error: 'Not found.' }, 404);
  let r;
  try { r = await globalThis.fetch(src, { cf: { cacheTtl: 86400, cacheEverything: true }, signal: AbortSignal.timeout(6000) }); } catch { return json({ error: 'Not available.' }, 404); }
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!r.ok || !IMG_TYPES.test(type)) return json({ error: 'Not available.' }, 404);
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 2_000_000) return json({ error: 'Too big.' }, 404);
  return new Response(buf, { status: 200, headers: { 'content-type': type, 'cache-control': 'public, max-age=604800', 'x-content-type-options': 'nosniff' } });
}

async function auth(request, env, kind) {
  if (!env.LINK_SECRET) return { error: json({ error: 'The website links are not set up (LINK_SECRET is missing).' }, 503) };
  const h = request.headers.get('authorization') || '';
  const r = await readLink(env.LINK_SECRET, h.startsWith('Bearer ') ? h.slice(7).trim() : '');
  const again = kind === 'g' ? 'Open it again from "Your servers", or run /updates web in your server.' : 'Open it again from the home page, or run /updates dm.';
  if (!r.ok) return { error: json({ error: r.why === 'expired' ? `This page's link has expired. ${again}` : `This link isn't valid. ${again}`, code: r.why }, 401) };
  if (r.kind !== kind) return { error: json({ error: `This link is for another page. ${again}`, code: 'kind' }, 403) };
  if (kind === 'g') {
    const g = await getGuild(env, r.id);
    if (!g || g.removed_at) return { error: json({ error: 'The bot is no longer in this server. Add it again to manage it.', code: 'gone' }, 410) };
    if ((g.link_gen || 0) !== r.gen) return { error: json({ error: `This link was cancelled. ${again}`, code: 'revoked' }, 401) };
    return { link: r, guild: g };
  }
  const u = await getDmUser(env, r.id);
  if ((u?.link_gen || 0) !== r.gen) return { error: json({ error: `This link was cancelled. ${again}`, code: 'revoked' }, 401) };
  return { link: r, user: u };
}

async function guildMeta(env, gid, fresh = false) {
  const hit = meta.get(gid);
  if (!fresh && hit && hit.at > Date.now() - META_TTL) return hit;
  const dc = makeDiscord(env);
  const [g, ch, ro, me] = await Promise.all([dc('GET', `/guilds/${gid}`), dc('GET', `/guilds/${gid}/channels`), dc('GET', `/guilds/${gid}/roles`), dc('GET', `/guilds/${gid}/members/${env.APP_ID}`)]);
  if (!g.ok) return { error: g.status === 404 || g.status === 403 ? 'gone' : explain(g) };
  const channels = (Array.isArray(ch.data) ? ch.data : []).filter((c) => c.type === 0 || c.type === 5)
    .sort((a, b) => (a.position - b.position) || (a.id < b.id ? -1 : 1)).map((c) => ({ id: c.id, name: String(c.name || ''), type: c.type }));
  const roles = (Array.isArray(ro.data) ? ro.data : []).filter((r) => r.id !== gid && !r.managed)
    .sort((a, b) => b.position - a.position).map((r) => ({ id: r.id, name: String(r.name || ''), color: r.color || 0, mentionable: !!r.mentionable }));
  const icon = /^(a_)?[0-9a-f]{32}$/.test(g.data?.icon || '') ? `/api/img/guild/${gid}/${g.data.icon}` : null;
  // what the bot may do in the server (@everyone + its roles), for the game picker's 'missing permission' notes
  let perms = null;
  if (me.ok && Array.isArray(ro.data)) { const by = new Map(ro.data.map((r) => [r.id, BigInt(r.permissions || '0')])); perms = by.get(gid) || 0n; for (const r of me.data?.roles || []) perms |= by.get(r) || 0n; }
  // web round 3: the bot's own name and picture in this server (its member: nickname, else its user)
  const bu = me.ok ? me.data?.user || {} : {};
  const botName = String(me.data?.nick || bu.global_name || bu.username || 'PatchPing').slice(0, 64);
  const botAvatar = /^(a_)?[0-9a-f]{32}$/.test(bu.avatar || '') && ID.test(String(bu.id || '')) ? `/api/img/user/${bu.id}/${bu.avatar}` : null;
  const out = { at: Date.now(), name: String(g.data?.name || 'Server'), icon, channels, roles, perms, botName, botAvatar };
  meta.set(gid, out);
  return out;
}
export const forgetMeta = () => meta.clear(); // tests

async function manage(env, a, p, method, body, url) {
  const gid = a.guild.id;
  if (p === '/' && method === 'GET') {
    const m = await guildMeta(env, gid, true);
    if (m.error === 'gone') {
      await env.DB.prepare('UPDATE guilds SET removed_at = ?2 WHERE id = ?1').bind(gid, Date.now()).run();
      return json({ error: 'The bot is no longer in this server. Add it again to manage it.', code: 'gone' }, 410);
    }
    if (m.error) return json({ error: `Discord couldn't be reached (${m.error}). Try again in a moment.` }, 502);
    const games = await serverGames(env, gid);
    const last = await lastByGame(env, games.filter((g) => g.enabled || g.lastChange).map((g) => g.id));
    return json({
      guild: { id: gid, name: m.name, icon: m.icon }, channel: a.guild.channel_id || null, channels: m.channels, roles: m.roles,
      games: games.map((g) => ({ ...g, last: last[g.id] || null })), updates: await recentUpdates(env, { guild: gid }, 12), failures: await failuresOf(env, { guild: gid }),
      expires: a.link.exp, limits: { custom: LIMITS.customPerServer }, picker: await picker.view(env, gid, m, games), server: await serverSwitches(env, gid),
      bot: botView(env, m, gid), stats: await serverStats(env, gid), me: a.link.by || null, // web round 3
    });
  }
  if (p.startsWith('/panel') || p.startsWith('/picks') || p === '/role/make') return picker.route(env, a, p, method, body, url, (fresh) => guildMeta(env, gid, fresh));
  if (method === 'GET' && p === '/search') {
    const q = String(url.searchParams.get('q') || '').slice(0, 60);
    const games = await serverGames(env, gid), have = new Set(games.filter((g) => g.enabled).map((g) => g.id));
    const hits = await steamSearch(q, makeNet({ timeout: 4000 }));
    return json({ results: hits.map((h) => { const cat = BY_APPID.get(h.appid); return { ...h, art: cat ? `/art/${cat.id}.webp` : `/api/img/steam/${h.appid}`, catalog: cat ? cat.id : null, on: cat ? have.has(cat.id) : have.has(`steam:${h.appid}`) || have.has(`steam:${h.appid}:all`) }; }) });
  }
  if (method !== 'POST') return json({ error: 'Not found.' }, 404);
  const more = await manageExtra(env, a, p, method, body, url); // web round 3: test DM, leave, reset
  if (more) return more;

  if (p === '/server') { // round 2: { dms?: boolean, pings?: boolean } = the server switches (/updates server)
    const patch = {};
    for (const k of ['dms', 'pings']) if (k in body) { if (typeof body[k] !== 'boolean') return json({ error: `${k}: true or false` }, 400); patch[k] = body[k]; }
    if (!Object.keys(patch).length) return json({ error: 'Nothing to change.' }, 400);
    const before = await serverSwitches(env, gid);
    const sw = await setServerSwitches(env, gid, patch);
    if (sw.dms !== before.dms) { // the game picker shows or hides "DM me"
      try { await refreshPanel(makeIo(env, makeDiscord(env)), gid); } catch (e) { console.error('picker refresh', e?.message || e); }
    }
    return json({ ok: true, server: sw });
  }
  if (p === '/settings') {
    const m = await guildMeta(env, gid);
    if (m.error) return json({ error: "Discord couldn't be reached. Try again." }, 502);
    if (!m.channels.some((c) => c.id === body.channel)) return json({ error: 'Pick a text channel of this server.' }, 400);
    await setGuildChannel(env, gid, body.channel);
    return json({ ok: true, channel: body.channel });
  }
  if (p === '/game') {
    const games = await serverGames(env, gid), gm = games.find((g) => g.id === body.id);
    if (!gm) return json({ error: 'Unknown game.' }, 404);
    const patch = {};
    if ('enabled' in body) patch.enabled = !!body.enabled;
    if ('channel' in body || 'role' in body) {
      const m = await guildMeta(env, gid);
      if (m.error) return json({ error: "Discord couldn't be reached. Try again." }, 502);
      if ('channel' in body) { if (body.channel !== null && !m.channels.some((c) => c.id === body.channel)) return json({ error: 'Pick a text channel of this server.' }, 400); patch.channel = body.channel; }
      if ('role' in body) { if (body.role !== null && !m.roles.some((r) => r.id === body.role)) return json({ error: 'Pick a role of this server.' }, 400); patch.role = body.role; }
    }
    if (!Object.keys(patch).length) return json({ error: 'Nothing to change.' }, 400);
    return json({ ok: true, game: { id: gm.id, ...(await setSub(env, gid, gm.id, patch)) } });
  }
  if (p === '/add') {
    const steam = typeof body.steam === 'string' || typeof body.steam === 'number' ? String(body.steam).trim() : null;
    const feed = typeof body.feed === 'string' ? body.feed.trim() : null;
    const known = steam && /^\d+$/.test(steam) ? BY_APPID.get(Number(steam)) : null;
    if (!known && (await customCount(env, gid)) >= LIMITS.customPerServer) return json({ error: `This server already has ${LIMITS.customPerServer} added games. Remove one first.` }, 400);
    const r = await addGame(env, makeNet(), { steam: steam || null, feed: feed || null, only: body.only === 'all' ? 'all' : 'patch', name: typeof body.name === 'string' ? body.name : null, match: typeof body.filter === 'string' && body.filter.trim() ? body.filter : null, by: gid });
    if (!r.ok) return json({ error: r.error }, 400);
    await setSub(env, gid, r.source.id, { enabled: true });
    return json({ ok: true, source: r.source, catalog: !!r.catalog });
  }
  if (p === '/remove') {
    if (typeof body.id !== 'string' || BY_ID.has(body.id)) return json({ error: 'Only games added by this server can be removed (turn catalogue games off instead).' }, 400);
    await removeSub(env, gid, body.id);
    return json({ ok: true });
  }
  if (p === '/test') { // { id?, ping? }: ping = really mention that game's role
    let src = null, gm = null, target = a.guild.channel_id;
    if (body.id) {
      gm = (await serverGames(env, gid)).find((g) => g.id === body.id);
      if (!gm) return json({ error: 'Unknown game.' }, 404);
      src = await sourceFor(env, gm.id);
      target = gm.channel || target;
    }
    if (body.ping && !gm) return json({ error: 'Pick a game to test its ping.' }, 400);
    if (!target) return json({ error: 'Pick an update channel first.' }, 400);
    if (!(await cooldown(env, 'test:' + gid, TEST_GAP))) return json({ error: 'One test every 30 seconds, please.' }, 429);
    const r = await postTest(env, makeDiscord(env), { gid, target, src, role: body.ping ? gm.role : null, testPing: !!body.ping, site: siteOf(env, url.origin) });
    if (!r.ok) return json({ error: `The test couldn't be posted: ${r.error}.` }, 502);
    return json({ ok: true, channel: target, pinged: r.pinged || null, note: body.ping ? r.pingNote(gm.name).replace(/<@&\d+>/g, 'the role').replace(/\*\*/g, '').replace(/`/g, '') : null });
  }
  if (p === '/latest') { // { id?, ping?, channel? }: "Re-send latest" (one game) / "Re-send all latest", like /updates latest
    if (body.id != null && typeof body.id !== 'string') return json({ error: 'Unknown game.' }, 404);
    let here = null; // web round 3: channel = all of them in that one channel (= /updates latest where:here)
    if (body.channel != null) {
      const m = await guildMeta(env, gid);
      if (m.error) return json({ error: "Discord couldn't be reached. Try again." }, 502);
      if (!m.channels.some((c) => c.id === body.channel)) return json({ error: 'Pick a text channel of this server.' }, 400);
      here = body.channel;
    }
    const plan = await planServer(env, gid, { game: body.id || null, ping: body.ping === true, ...(here ? { where: 'here', here } : {}) });
    if (plan.error) return json({ error: plan.error.replace(/\*\*/g, '').replace(/`/g, '') }, body.id && /Pick a game/.test(plan.error) ? 404 : 400);
    if (!(await cooldown(env, 'latest:' + gid, LATEST.gap))) return json({ error: 'One re-send a minute per server, please. Try again in a minute.' }, 429);
    const r = await resend(env, makeDiscord(env), plan.items, { site: siteOf(env, url.origin) });
    return json({ ok: true, ping: body.ping === true, sent: r.sent.map(({ id, name, channel, at, how, pinged }) => ({ id, name, channel, at, how, pinged: pinged.length > 0 })),
      none: r.none, unread: r.unread, noChannel: r.noChannel, failed: r.failed, later: r.later });
  }
  return json({ error: 'Not found.' }, 404);
}

async function me(env, a, p, method, body, url, request) {
  const uid = a.link.id;
  const more = await meExtra(env, a, p, method, body, url, request); // web round 3: servers, picks, Ping me here, unmute
  if (more) return more;
  if (p === '/' && method === 'GET') {
    let name = null, avatar = null;
    const r = await makeDiscord(env)('GET', `/users/${uid}`);
    if (r.ok) { name = r.data?.global_name || r.data?.username || null; if (/^(a_)?[0-9a-f]{32}$/.test(r.data?.avatar || '')) avatar = `/api/img/user/${uid}/${r.data.avatar}`; }
    const games = await userGames(env, uid);
    const last = await lastByGame(env, games.filter((g) => g.enabled).map((g) => g.id));
    return json({ user: { id: uid, name, avatar }, blocked: !!a.user?.blocked_at, dmsOff: await dmsOff(env, uid), games: games.map((g) => ({ ...g, last: last[g.id] || null })), updates: await recentUpdates(env, { user: uid }, 12), failures: await failuresOf(env, { user: uid }, 5), expires: a.link.exp, muted: await mutedList(env, uid) });
  }
  if (method !== 'POST') return json({ error: 'Not found.' }, 404);
  if (p === '/game') {
    const gm = (await userGames(env, uid)).find((g) => g.id === body.id);
    if (!gm) return json({ error: 'Unknown game.' }, 404);
    await ensureDmUser(env, uid); // also lifts a DM pause: the person is here, asking again
    await setDm(env, uid, gm.id, !!body.enabled);
    return json({ ok: true, game: { id: gm.id, enabled: !!body.enabled } });
  }
  if (p === '/unblock') { await ensureDmUser(env, uid); return json({ ok: true }); }
  if (p === '/dms') { if (typeof body.on !== 'boolean') return json({ error: 'on: true or false' }, 400); await setDmsOff(env, uid, !body.on); return json({ ok: true, dmsOff: !body.on }); } // 08/12: Stop these DMs / Turn DMs back on
  if (p === '/test') { // "Test my DMs": a test DM to this person, now
    if (await dmsOff(env, uid)) return json({ error: OFF_WEB, off: true }, 409); // before the cooldown: nothing is used up
    if (!(await cooldown(env, 'dmtest:' + uid, TEST_GAP))) return json({ error: 'One test DM every 30 seconds, please.' }, 429);
    const gm = body.id ? (await userGames(env, uid)).find((g) => g.id === body.id) : null;
    const r = await sendTestDm(env, makeDiscord(env), uid, gm ? await sourceFor(env, gm.id) : null, siteOf(env, url.origin));
    if (r.off) return json({ error: OFF_WEB, off: true }, 409);
    return r.ok ? json({ ok: true }) : json({ error: r.error, closed: !!r.closed }, 502);
  }
  return json({ error: 'Not found.' }, 404);
}

export const isId = (s) => ID.test(String(s || ''));
