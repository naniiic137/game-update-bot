// The website's API. Public: /api/public (invite links + catalogue). Everything else needs a magic link
// (src/links.js), sent as "Authorization: Bearer <token>": a server link (/updates web) for /api/manage/*,
// a personal link (/updates dm) for /api/me/*. A link only ever opens its own server or person.
import { readLink } from './links.js';
import { makeDiscord, explain } from './discord.js';
import { makeNet, steamSearch } from './sources.js';
import { testEmbed, GENERIC_TEST } from './embeds.js';
import { BY_ID, BY_APPID } from './catalog.js';
import { inviteUrl, userInstallUrl } from './site.js';
import {
  getGuild, setGuildChannel, serverGames, setSub, customCount, addGame, removeSub, getSource, getDmUser, ensureDmUser,
  userGames, setDm, failuresOf, recentUpdates, cooldown, catalogView, LIMITS,
} from './store.js';
import { json, ID } from './util.js';
import { TEST_GAP } from './interactions.js';

const META_TTL = 60000, meta = new Map(); // a server's channels and roles, kept a minute per Worker instance

export async function handleApi(request, env, ctx, url) {
  const p = url.pathname, method = request.method;
  if (p === '/api/public' && method === 'GET') {
    return json({ appId: env.APP_ID || null, invite: env.APP_ID ? inviteUrl(env.APP_ID) : null, invitePings: env.APP_ID ? inviteUrl(env.APP_ID, true) : null, userInstall: env.APP_ID ? userInstallUrl(env.APP_ID) : null, catalog: catalogView() }, 200, { 'cache-control': 'public, max-age=300' });
  }
  let body = {};
  if (method === 'POST') {
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return json({ error: 'Send JSON.' }, 415);
    const t = await request.text();
    if (t.length > 4000) return json({ error: 'Too big.' }, 413);
    try { body = JSON.parse(t || '{}') || {}; } catch { return json({ error: 'Bad JSON.' }, 400); }
    if (typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Bad JSON.' }, 400);
  } else if (method !== 'GET') return json({ error: 'Method not allowed.' }, 405);

  if (p.startsWith('/api/manage')) {
    const a = await auth(request, env, 'g');
    if (a.error) return a.error;
    return manage(env, a, p.slice('/api/manage'.length) || '/', method, body, url);
  }
  if (p.startsWith('/api/me')) {
    const a = await auth(request, env, 'u');
    if (a.error) return a.error;
    return me(env, a, p.slice('/api/me'.length) || '/', method, body);
  }
  return json({ error: 'Not found.' }, 404);
}

async function auth(request, env, kind) {
  if (!env.LINK_SECRET) return { error: json({ error: 'The website links are not set up (LINK_SECRET is missing).' }, 503) };
  const h = request.headers.get('authorization') || '';
  const r = await readLink(env.LINK_SECRET, h.startsWith('Bearer ') ? h.slice(7).trim() : '');
  const again = kind === 'g' ? 'Run /updates web in your server for a new link.' : 'Run /updates dm for a new link.';
  if (!r.ok) return { error: json({ error: r.why === 'expired' ? `This link has expired. ${again}` : `This link isn't valid. ${again}`, code: r.why }, 401) };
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
  const [g, ch, ro] = await Promise.all([dc('GET', `/guilds/${gid}`), dc('GET', `/guilds/${gid}/channels`), dc('GET', `/guilds/${gid}/roles`)]);
  if (!g.ok) return { error: g.status === 404 || g.status === 403 ? 'gone' : explain(g) };
  const channels = (Array.isArray(ch.data) ? ch.data : []).filter((c) => c.type === 0 || c.type === 5)
    .sort((a, b) => (a.position - b.position) || (a.id < b.id ? -1 : 1)).map((c) => ({ id: c.id, name: String(c.name || ''), type: c.type }));
  const roles = (Array.isArray(ro.data) ? ro.data : []).filter((r) => r.id !== gid && !r.managed)
    .sort((a, b) => b.position - a.position).map((r) => ({ id: r.id, name: String(r.name || ''), color: r.color || 0, mentionable: !!r.mentionable }));
  const out = { at: Date.now(), name: String(g.data?.name || 'Server'), channels, roles };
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
    return json({
      guild: { id: gid, name: m.name }, channel: a.guild.channel_id || null, channels: m.channels, roles: m.roles,
      games: await serverGames(env, gid), updates: await recentUpdates(env, { guild: gid }, 12), failures: await failuresOf(env, { guild: gid }),
      expires: a.link.exp, limits: { custom: LIMITS.customPerServer },
    });
  }
  if (method === 'GET' && p === '/search') {
    const q = String(url.searchParams.get('q') || '').slice(0, 60);
    const games = await serverGames(env, gid), have = new Set(games.filter((g) => g.enabled).map((g) => g.id));
    const hits = await steamSearch(q, makeNet({ timeout: 4000 }));
    return json({ results: hits.map((h) => { const cat = BY_APPID.get(h.appid); return { ...h, catalog: cat ? cat.id : null, on: cat ? have.has(cat.id) : have.has(`steam:${h.appid}`) || have.has(`steam:${h.appid}:all`) }; }) });
  }
  if (method !== 'POST') return json({ error: 'Not found.' }, 404);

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
  if (p === '/test') {
    let src = null, target = a.guild.channel_id;
    if (body.id) {
      const gm = (await serverGames(env, gid)).find((g) => g.id === body.id);
      if (!gm) return json({ error: 'Unknown game.' }, 404);
      src = (await getSource(env, gm.id)) || (BY_ID.has(gm.id) ? { ...BY_ID.get(gm.id), config: JSON.stringify(BY_ID.get(gm.id).cfg) } : null);
      target = gm.channel || target;
    }
    if (!target) return json({ error: 'Pick an update channel first.' }, 400);
    if (!(await cooldown(env, 'test:' + gid, TEST_GAP))) return json({ error: 'One test every 30 seconds, please.' }, 429);
    const r = await makeDiscord(env)('POST', `/channels/${target}/messages`, { embeds: [src ? testEmbed(src) : GENERIC_TEST()], allowed_mentions: { parse: [] } });
    return r.ok ? json({ ok: true, channel: target }) : json({ error: `The test couldn't be posted: ${explain(r)}.` }, 502);
  }
  return json({ error: 'Not found.' }, 404);
}

async function me(env, a, p, method, body) {
  const uid = a.link.id;
  if (p === '/' && method === 'GET') {
    let name = null;
    const r = await makeDiscord(env)('GET', `/users/${uid}`);
    if (r.ok) name = r.data?.global_name || r.data?.username || null;
    return json({ user: { id: uid, name }, blocked: !!a.user?.blocked_at, games: await userGames(env, uid), updates: await recentUpdates(env, { user: uid }, 12), failures: await failuresOf(env, { user: uid }, 5), expires: a.link.exp });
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
  return json({ error: 'Not found.' }, 404);
}

export const isId = (s) => ID.test(String(s || ''));
