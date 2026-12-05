// "Sign in with Discord" (src/auth.js): off without DISCORD_CLIENT_SECRET; state + PKCE; a signed HttpOnly cookie;
// "Your servers" only lists servers the person manages; opening one checks again with Discord. All with a pretend Discord.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { world, ownerServer, G, G2, G_NOBOT, OWNER, MEMBER, FRIEND } from './kit/world.js';

const cookieOf = (r, name) => (r.headers.getSetCookie?.() || [r.headers.get('set-cookie')]).map(String).find((c) => c.startsWith(name + '='));
const value = (c) => c.split(';')[0];

// the whole round trip: /auth/login → (Discord) → /auth/callback → session cookie
async function signIn(w, uid, { next = '' } = {}) {
  const login = await w.api('/auth/login' + (next ? '?next=' + next : ''));
  assert.equal(login.status, 302);
  const to = new URL(login.headers.get('location'));
  const state = to.searchParams.get('state');
  const stateCookie = value(cookieOf(login, 'pp_oauth'));
  const code = 'code-' + Math.random().toString(36).slice(2);
  w.discord.oauthCodes[code] = uid;
  const back = await w.api(`/auth/callback?code=${code}&state=${state}`, { headers: { cookie: stateCookie } });
  return { login, to, back, session: cookieOf(back, 'pp_session') ? value(cookieOf(back, 'pp_session')) : null };
}

describe('sign-in is off until the client secret is set', () => {
  test('no secret: /auth/* is 404, /api/session says disabled, /api/public says no sign-in', async () => {
    const w = await world();
    assert.equal((await w.api('/auth/login')).status, 404);
    assert.equal((await w.api('/auth/callback?code=x&state=y')).status, 404);
    assert.deepEqual((await w.api('/api/session')).json, { enabled: false, user: null, servers: [] });
    assert.equal((await w.api('/api/public')).json.signIn, false);
    assert.equal((await w.api('/api/session/open', { method: 'POST', body: { guild: G } })).status, 404);
  });
});

describe('sign in with Discord', () => {
  test('login: Discord with identify + guilds, a state and a PKCE challenge, the redirect to /auth/callback', async () => {
    const w = await world({ signIn: true });
    assert.equal((await w.api('/api/public')).json.signIn, true);
    const { to, login } = await signIn(w, OWNER);
    assert.equal(to.origin + to.pathname, 'https://discord.com/oauth2/authorize');
    assert.equal(to.searchParams.get('scope'), 'identify guilds');
    assert.equal(to.searchParams.get('redirect_uri'), 'https://gub.example/auth/callback');
    assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
    assert.match(to.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
    assert.match(to.searchParams.get('state'), /^[A-Za-z0-9_-]{20,}$/);
    const c = cookieOf(login, 'pp_oauth');
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/); assert.match(c, /Path=\/auth/); assert.match(c, /Secure/);
  });
  test('callback: the code is exchanged with the PKCE verifier; a signed HttpOnly session cookie; no token kept', async () => {
    const w = await world({ signIn: true });
    const { back, session, to } = await signIn(w, OWNER);
    assert.equal(back.status, 302);
    assert.equal(back.headers.get('location'), '/servers');
    const c = cookieOf(back, 'pp_session');
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/); assert.match(c, /Secure/); assert.match(c, /Max-Age=604800/);
    // the verifier sent to Discord matches the challenge of the login
    const verifier = w.discord.oauth.lastBody.code_verifier;
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
    assert.equal(digest, to.searchParams.get('code_challenge'));
    assert.equal(w.discord.oauth.lastBody.redirect_uri, 'https://gub.example/auth/callback');
    const row = w.rows('SELECT * FROM web_sessions')[0];
    assert.equal(row.user_id, OWNER);
    assert.ok(!JSON.stringify(row).includes('at-' + OWNER), 'the access token is not stored');
    assert.ok(!JSON.stringify(row).includes(session.split('=')[1].split('.')[0]), 'only a hash of the cookie is stored');
  });
  test('a wrong or missing state, a cancelled sign-in, a bad code: no session', async () => {
    const w = await world({ signIn: true });
    const login = await w.api('/auth/login');
    const stateCookie = value(cookieOf(login, 'pp_oauth'));
    w.discord.oauthCodes.c1 = OWNER;
    let r = await w.api('/auth/callback?code=c1&state=someone-elses', { headers: { cookie: stateCookie } });
    assert.match(r.headers.get('location'), /signin=expired/);
    r = await w.api('/auth/callback?code=c1&state=' + new URL(login.headers.get('location')).searchParams.get('state'));
    assert.match(r.headers.get('location'), /signin=expired/, 'no state cookie');
    r = await w.api('/auth/callback?error=access_denied', { headers: { cookie: stateCookie } });
    assert.match(r.headers.get('location'), /signin=cancelled/);
    r = await w.api('/auth/callback?code=unknown&state=' + new URL(login.headers.get('location')).searchParams.get('state'), { headers: { cookie: stateCookie } });
    assert.match(r.headers.get('location'), /signin=failed/);
    const forged = stateCookie.replace(/\.[^.]+$/, '.AAAA');
    r = await w.api('/auth/callback?code=c1&state=x', { headers: { cookie: forged } });
    assert.match(r.headers.get('location'), /signin=expired/);
    assert.equal(w.rows('SELECT * FROM web_sessions').length, 0);
  });
  test('"Your servers": only servers the person manages, PatchPing ones first; open → the dashboard link', async () => {
    const w = await world({ signIn: true });
    await ownerServer(w);
    const { session } = await signIn(w, OWNER);
    const s = await w.api('/api/session', { headers: { cookie: session } });
    assert.equal(s.json.user.id, OWNER);
    assert.match(s.json.user.avatar, /^\/api\/img\/user\//);
    assert.deepEqual(s.json.servers.map((x) => [x.id, x.bot]), [[G, true], [G_NOBOT, false]], 'G2 (no Manage Server there) is not listed');
    const o = await w.api('/api/session/open', { method: 'POST', body: { guild: G }, headers: { cookie: session } });
    assert.equal(o.status, 200);
    const token = o.json.url.split('#t=')[1];
    assert.equal((await w.api('/api/manage', { token })).json.guild.id, G);
    const me = await w.api('/api/session/me', { method: 'POST', body: {}, headers: { cookie: session } });
    assert.equal((await w.api('/api/me', { token: me.json.url.split('#t=')[1] })).json.user.id, OWNER);
  });
  test('open: refused for a server not in the list, one without PatchPing, or when Discord says the rights are gone', async () => {
    const w = await world({ signIn: true });
    await ownerServer(w);
    const { session } = await signIn(w, OWNER);
    const open = (guild) => w.api('/api/session/open', { method: 'POST', body: { guild }, headers: { cookie: session } });
    assert.equal((await open(G2)).status, 403);
    assert.equal((await open(G_NOBOT)).status, 409);
    // FRIEND manages G through the Mods role; it is taken away after signing in → refused
    const f = await signIn(w, FRIEND);
    const fo = (guild) => w.api('/api/session/open', { method: 'POST', body: { guild }, headers: { cookie: f.session } });
    assert.equal((await fo(G)).status, 200);
    w.discord.members[G][FRIEND] = [];
    assert.equal((await fo(G)).status, 403);
  });
  test('a member who manages nothing sees no server; no cookie = sign in first; a forged cookie is ignored', async () => {
    const w = await world({ signIn: true });
    await ownerServer(w);
    const { session } = await signIn(w, MEMBER);
    assert.deepEqual((await w.api('/api/session', { headers: { cookie: session } })).json.servers, []);
    assert.equal((await w.api('/api/session/open', { method: 'POST', body: { guild: G }, headers: { cookie: session } })).status, 403);
    assert.equal((await w.api('/api/session/open', { method: 'POST', body: { guild: G } })).status, 401);
    const forged = session.replace(/\.[^.]+$/, '.' + 'A'.repeat(43));
    assert.equal((await w.api('/api/session', { headers: { cookie: forged } })).json.user, null);
  });
  test('CSRF: JSON only, and a request from another site is refused', async () => {
    const w = await world({ signIn: true });
    await ownerServer(w);
    const { session } = await signIn(w, OWNER);
    assert.equal((await w.api('/api/session/open', { method: 'POST', body: 'guild=' + G, headers: { cookie: session, 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    assert.equal((await w.api('/api/session/open', { method: 'POST', body: { guild: G }, headers: { cookie: session, origin: 'https://evil.example' } })).status, 403);
    assert.equal((await w.api('/api/session/open', { method: 'POST', body: { guild: G }, headers: { cookie: session, origin: 'https://gub.example' } })).status, 200);
  });
  test('sign out: the session is gone and the cookie cleared; an expired session does nothing', async () => {
    const w = await world({ signIn: true });
    const { session } = await signIn(w, OWNER);
    const r = await w.api('/api/session/logout', { method: 'POST', body: {}, headers: { cookie: session } });
    assert.match(cookieOf(r, 'pp_session'), /Max-Age=0/);
    assert.equal(w.rows('SELECT * FROM web_sessions').length, 0);
    assert.equal((await w.api('/api/session', { headers: { cookie: session } })).json.user, null);
    const again = await signIn(w, OWNER);
    w.db.db.prepare('UPDATE web_sessions SET expires_at = 1').run();
    assert.equal((await w.api('/api/session', { headers: { cookie: again.session } })).json.user, null);
  });
  test('next=me: after signing in, straight to the personal page', async () => {
    const w = await world({ signIn: true });
    const { back } = await signIn(w, MEMBER, { next: 'me' });
    assert.equal(back.headers.get('location'), '/me?from=signin');
  });
});
