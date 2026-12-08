// "Sign in with Discord" for the website (optional: OFF until the DISCORD_CLIENT_SECRET secret is set).
// OAuth2 code flow with a state value and PKCE, scopes identify + guilds. Discord's access token is used once, during
// the callback, to read who the person is and which servers they can manage; it is never kept.
// The session: a random value in an HttpOnly, SameSite=Lax cookie (Secure on https), signed with LINK_SECRET; the
// database keeps only its SHA-256 (migrations/0002_web_sessions.sql). Opening a server's dashboard checks the person's
// permissions again with Discord (the bot asks for the member and the server's roles), then hands out the same
// 30-minute server link as /updates web.
//   GET  /auth/login[?next=me]   → Discord's sign-in page
//   GET  /auth/callback          → back from Discord: session cookie, then /servers (or /me)
//   GET  /api/session            → { enabled, user, servers }
//   POST /api/session/open       { guild } → { url } (the dashboard of that server)
//   POST /api/session/me         → { url } (the personal DM page)
//   POST /api/session/leave      { guild, confirm: true } → PatchPing leaves that server (round 2)
//   POST /api/session/logout
import { json, sha256hex } from './util.js';
import { siteOf, PERMS } from './site.js';
import { makeLink } from './links.js';
import { makeDiscord, API, UA } from './discord.js';
import { getGuild, ensureGuild } from './store.js';
import { leaveServer, leavePlanText, KEEP_DAYS } from './server.js';
import { madePlan, cleanText } from './cleanup.js';

export const SESSION_DAYS = 7;
const COOKIE = 'pp_session', STATE = 'pp_oauth', STATE_MINUTES = 10, SCOPES = 'identify guilds';
export const authOn = (env) => !!(env.DISCORD_CLIENT_SECRET && /^\d{15,25}$/.test(String(env.APP_ID || '')) && String(env.LINK_SECRET || '').length >= 32);

const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
async function hmac(secret, text) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(text)));
}
function same(a, b) { // constant-time string compare
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let d = 0; for (let n = 0; n < a.length; n++) d |= a.charCodeAt(n) ^ b.charCodeAt(n);
  return d === 0;
}
const sign = async (env, v) => `${v}.${await hmac(env.LINK_SECRET, 'pp:' + v)}`;
async function unsign(env, s) {
  const i = String(s || '').lastIndexOf('.');
  if (i < 1) return null;
  const v = s.slice(0, i);
  return same(s.slice(i + 1), await hmac(env.LINK_SECRET, 'pp:' + v)) ? v : null;
}
export function cookies(request) {
  const out = {};
  for (const part of String(request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
const cookie = (url, name, value, maxAge, path = '/') => `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;
const redirect = (to, setCookies = []) => {
  const h = new Headers({ location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  for (const c of setCookies) h.append('set-cookie', c);
  return new Response(null, { status: 302, headers: h });
};
const redirectUri = (env, url) => `${siteOf(env, url.origin)}/auth/callback`;

// ---- /auth/*
export async function handleAuth(request, env, url) {
  if (!authOn(env)) return new Response('Sign-in with Discord is not turned on for this bot. Use /updates web in your server instead.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });
  if (url.pathname === '/auth/login') {
    const state = random(18), verifier = random(48), next = url.searchParams.get('next') === 'me' ? 'me' : 'servers';
    const challenge = b64u(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
    const q = new URLSearchParams({ response_type: 'code', client_id: env.APP_ID, scope: SCOPES, redirect_uri: redirectUri(env, url), state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'none' });
    return redirect(`https://discord.com/oauth2/authorize?${q}`, [cookie(url, STATE, await sign(env, `${state}~${verifier}~${next}`), STATE_MINUTES * 60, '/auth')]);
  }
  if (url.pathname === '/auth/callback') {
    const clear = cookie(url, STATE, '', 0, '/auth');
    if (url.searchParams.get('error')) return redirect('/servers?signin=cancelled', [clear]);
    const saved = await unsign(env, cookies(request)[STATE]);
    const [state, verifier, next] = (saved || '').split('~');
    if (!saved || !state || !same(state, url.searchParams.get('state') || '')) return redirect('/servers?signin=expired', [clear]);
    const code = url.searchParams.get('code');
    if (!code || code.length > 200) return redirect('/servers?signin=failed', [clear]);
    const who = await signInWith(env, code, verifier, redirectUri(env, url));
    if (!who) return redirect('/servers?signin=failed', [clear]);
    const raw = random(32), now = Date.now();
    await env.DB.prepare('INSERT INTO web_sessions (id, user_id, name, avatar, guilds, member_guilds, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
      .bind(await sha256hex(raw), who.id, who.name, who.avatar, JSON.stringify(who.guilds), JSON.stringify(who.all), now, now + SESSION_DAYS * 86400000).run();
    return redirect(next === 'me' ? '/me?from=signin' : '/servers', [clear, cookie(url, COOKIE, await sign(env, raw), SESSION_DAYS * 86400)]);
  }
  return new Response('Not found', { status: 404 });
}

// the code → who the person is and the servers they can manage (the access token is dropped right after)
async function signInWith(env, code, verifier, redirect_uri) {
  const call = async (path, init) => {
    try { const r = await globalThis.fetch(API + path, { ...init, headers: { 'user-agent': UA, ...init.headers } }); return r.ok ? await r.json() : null; } catch { return null; }
  };
  const tok = await call('/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.APP_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri, code_verifier: verifier || '' }).toString() });
  if (!tok?.access_token) return null;
  const auth = { authorization: `Bearer ${tok.access_token}` };
  const [me, guilds] = await Promise.all([call('/users/@me', { headers: auth }), call('/users/@me/guilds', { headers: auth })]);
  if (!me?.id || !/^\d{15,25}$/.test(me.id)) return null;
  const valid = (Array.isArray(guilds) ? guilds : []).filter((g) => /^\d{15,25}$/.test(String(g?.id)));
  const brief = (g) => ({ id: g.id, name: String(g.name || 'Server').slice(0, 100), icon: /^(a_)?[0-9a-f]{32}$/.test(g.icon || '') ? g.icon : null });
  const mine = valid.filter((g) => {
    if (g.owner) return true;
    try { return (BigInt(g.permissions || '0') & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n; } catch { return false; }
  }).slice(0, 200).map(brief);
  // web round 3: every server they are in (their personal page lists the ones PatchPing is in, to pick their games)
  const all = valid.slice(0, 200).map(brief);
  return { id: me.id, name: String(me.global_name || me.username || 'you').slice(0, 64), avatar: /^(a_)?[0-9a-f]{32}$/.test(me.avatar || '') ? me.avatar : null, guilds: mine, all };
}

export async function sessionOf(request, env, now = Date.now()) {
  if (!authOn(env)) return null;
  const raw = await unsign(env, cookies(request)[COOKIE]);
  if (!raw) return null;
  const row = await env.DB.prepare('SELECT * FROM web_sessions WHERE id = ?1').bind(await sha256hex(raw)).first();
  if (!row || row.expires_at <= now) return null;
  let guilds = [], memberGuilds = [];
  try { guilds = JSON.parse(row.guilds) || []; } catch { guilds = []; }
  try { memberGuilds = JSON.parse(row.member_guilds || '[]') || []; } catch { memberGuilds = []; }
  return { ...row, guilds, memberGuilds, raw };
}

// does this person manage this server right now? (the bot asks Discord: the server's owner and roles, the member's roles)
export async function managesNow(env, gid, uid) {
  const dc = makeDiscord(env);
  const [g, m] = await Promise.all([dc('GET', `/guilds/${gid}`), dc('GET', `/guilds/${gid}/members/${uid}`)]);
  if (!g.ok) return { ok: false, why: 'bot' };
  if (!m.ok) return { ok: false, why: 'member' };
  if (g.data?.owner_id === uid) return { ok: true };
  const perms = new Map((g.data?.roles || []).map((r) => { try { return [r.id, BigInt(r.permissions || '0')]; } catch { return [r.id, 0n]; } }));
  let p = perms.get(gid) || 0n;
  for (const r of m.data?.roles || []) p |= perms.get(r) || 0n;
  return (p & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n ? { ok: true } : { ok: false, why: 'perms' };
}

// ---- /api/session*
export async function handleSession(request, env, url, p, method, body) {
  if (!authOn(env)) return json({ enabled: false, user: null, servers: [] }, p === '/api/session' && method === 'GET' ? 200 : 404);
  // CSRF: the cookie is SameSite=Lax and these take JSON only; a browser's Origin, when sent, must be this site
  const origin = request.headers.get('origin');
  if (method === 'POST' && origin && origin !== url.origin && origin !== siteOf(env, url.origin)) return json({ error: 'Wrong origin.' }, 403);
  const s = await sessionOf(request, env);
  if (p === '/api/session' && method === 'GET') {
    if (!s) return json({ enabled: true, user: null, servers: [] });
    const ids = s.guilds.map((g) => g.id);
    const here = new Set();
    for (let n = 0; n < ids.length; n += 90) {
      const part = ids.slice(n, n + 90);
      const r = await env.DB.prepare(`SELECT id FROM guilds WHERE removed_at IS NULL AND id IN (${part.map((_, k) => '?' + (k + 1)).join(', ')})`).bind(...part).all();
      for (const x of r.results || []) here.add(x.id);
    }
    const servers = s.guilds.map((g) => ({ id: g.id, name: g.name, icon: g.icon ? `/api/img/guild/${g.id}/${g.icon}` : null, bot: here.has(g.id) }))
      .sort((a, b) => (b.bot - a.bot) || a.name.localeCompare(b.name));
    return json({ enabled: true, user: { id: s.user_id, name: s.name, avatar: s.avatar ? `/api/img/user/${s.user_id}/${s.avatar}` : null }, servers });
  }
  if (method !== 'POST') return json({ error: 'Not found.' }, 404);
  if (p === '/api/session/logout') {
    if (s) await env.DB.prepare('DELETE FROM web_sessions WHERE id = ?1').bind(s.id).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie(url, COOKIE, '', 0) });
  }
  if (!s) return json({ error: 'Sign in with Discord first.', code: 'signin' }, 401);
  if (p === '/api/session/me') {
    const u = await env.DB.prepare('SELECT link_gen FROM dm_users WHERE user_id = ?1').bind(s.user_id).first();
    return json({ url: `/me#t=${await makeLink(env.LINK_SECRET, { kind: 'u', id: s.user_id, by: s.user_id, gen: u?.link_gen || 0 })}` });
  }
  // round 2: "Leave server" on Your servers: { guild, confirm: true } (the page asks first; without confirm nothing
  // happens). Only a server the person manages right now (Discord is asked again), where PatchPing is.
  if (p === '/api/session/leave') {
    const gid = String(body.guild || '');
    // 08/12: { guild, preview: true } = what leaving would delete (the confirm shows it), nothing changes
    if (body.preview === true) {
      if (!s.guilds.some((g) => g.id === gid)) return json({ error: "You don't manage that server (sign out and in again if that changed)." }, 403);
      const plan = await madePlan(env, gid);
      return json({ plan: { channels: plan.channels.map((c) => c.name), roles: plan.roles.length, picker: !!plan.picker, unsure: plan.unsure }, text: leavePlanText(plan).replace(/\*\*/g, '').replace(/`/g, '') });
    }
    if (body.confirm !== true) return json({ error: 'Confirm first: PatchPing only leaves after you confirm.', code: 'confirm' }, 400);
    if (!s.guilds.some((g) => g.id === gid)) return json({ error: "You don't manage that server (sign out and in again if that changed)." }, 403);
    const live = await managesNow(env, gid, s.user_id);
    if (!live.ok && live.why === 'bot') return json({ error: "PatchPing isn't in that server.", code: 'gone' }, 409);
    if (!live.ok) return json({ error: "Discord says you can't manage that server (Manage Server or Administrator is needed)." }, 403);
    const r = await leaveServer(env, makeDiscord(env), gid, { by: s.user_id });
    if (!r.ok) return json({ error: `PatchPing couldn't leave: ${r.error}. ${r.clean ? cleanText(r.clean) || 'Nothing changed.' : 'Nothing changed.'}`, clean: r.clean || null, ...(r.more ? { code: 'more' } : {}) }, r.more ? 409 : 502);
    return json({ ok: true, until: r.until, days: KEEP_DAYS, clean: r.clean || null, text: r.clean ? cleanText(r.clean) : '' });
  }
  if (p === '/api/session/open') {
    const gid = String(body.guild || '');
    if (!s.guilds.some((g) => g.id === gid)) return json({ error: "You don't manage that server (sign out and in again if that changed)." }, 403);
    const live = await managesNow(env, gid, s.user_id);
    if (!live.ok && live.why === 'bot') return json({ error: "PatchPing isn't in that server yet. Add it first.", code: 'add' }, 409);
    if (!live.ok) return json({ error: "Discord says you can't manage that server (Manage Server or Administrator is needed)." }, 403);
    let g = await getGuild(env, gid);
    if (!g || g.removed_at) g = await ensureGuild(env, gid);
    return json({ url: `/manage#t=${await makeLink(env.LINK_SECRET, { kind: 'g', id: gid, by: s.user_id, gen: g.link_gen || 0 })}` });
  }
  return json({ error: 'Not found.' }, 404);
}
