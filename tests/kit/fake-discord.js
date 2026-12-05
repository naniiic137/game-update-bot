// A pretend Discord REST API (nothing ever reaches the real one). It keeps the messages it was sent and can be told
// to refuse: a deleted channel (404, 10003), missing permissions (403, 50013), a server the bot left (403 50001 on
// its channels, 404 10004 on the server), closed DMs (403, 50007), a rate limit (429 with retry_after).
export const APP = '300000000000000003';
export const G = '100000000000000001', G2 = '100000000000000002';
export const OWNER = '200000000000000002', MEMBER = '200000000000000004', FRIEND = '200000000000000005';
export const CH1 = '700000000000000002', CH2 = '700000000000000003', CH3 = '700000000000000004', VOICE = '700000000000000009';
export const CH_G2 = '710000000000000001';
export const ROLE = '600000000000000001', ROLE_QUIET = '600000000000000002', ROLE_MODS = '600000000000000005';
export const G_NOBOT = '100000000000000009'; // a server the person manages, without PatchPing

export function fakeDiscord() {
  const s = {
    guilds: {
      [G]: { id: G, name: 'Friends & Co', channels: [{ id: CH1, name: 'game-updates', type: 0, position: 1 }, { id: CH2, name: 'general', type: 0, position: 0 }, { id: CH3, name: 'announcements', type: 5, position: 2 }, { id: VOICE, name: 'Voice', type: 2, position: 3 }],
        roles: [{ id: G, name: '@everyone', position: 0, mentionable: false, permissions: '1024' }, { id: ROLE, name: 'Fortnite fans', position: 2, color: 0x00bfff, mentionable: true, permissions: '0' }, { id: ROLE_QUIET, name: 'Quiet', position: 1, mentionable: false, permissions: '0' }, { id: ROLE_MODS, name: 'Mods', position: 4, mentionable: false, permissions: '32' }, { id: '600000000000000009', name: 'PatchPing', position: 3, managed: true }] },
      [G2]: { id: G2, name: 'Second server', channels: [{ id: CH_G2, name: 'news', type: 0, position: 0 }], roles: [{ id: G2, name: '@everyone', position: 0 }] },
    },
    users: { [OWNER]: { id: OWNER, username: 'owner', global_name: 'Owner', avatar: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' }, [MEMBER]: { id: MEMBER, username: 'member' }, [FRIEND]: { id: FRIEND, username: 'friend' } },
    // who is in which server (GET /guilds/:id/members/:user), the servers' owners
    owners: { [G]: OWNER, [G2]: FRIEND },
    members: { [G]: { [OWNER]: [], [MEMBER]: [], [FRIEND]: [ROLE_MODS] }, [G2]: { [FRIEND]: [], [OWNER]: [] } },
    // "Sign in with Discord": a code Discord would give → the person; the servers each person sees (GET /users/@me/guilds)
    oauthCodes: {}, oauth: { tokens: 0, lastBody: null },
    userGuilds: {
      [OWNER]: [{ id: G, name: 'Friends & Co', icon: 'aa11bb22cc33dd44ee55ff6677889900', owner: true, permissions: '2147483647' },
        { id: G2, name: 'Second server', icon: null, owner: false, permissions: '0' },
        { id: G_NOBOT, name: 'Quiet corner', icon: null, owner: false, permissions: '32' }],
      [FRIEND]: [{ id: G, name: 'Friends & Co', icon: null, owner: false, permissions: '32' }, { id: G2, name: 'Second server', icon: null, owner: true, permissions: '2147483647' }],
      [MEMBER]: [{ id: G, name: 'Friends & Co', icon: null, owner: false, permissions: '1024' }],
    },
    messages: [], edits: [], calls: [],
    gone: new Set(), refuse: new Map(), kicked: new Set(), closedDms: new Set(), limits: [], down: false,
  };
  const channelGuild = (id) => Object.values(s.guilds).find((g) => g.channels.some((c) => c.id === id))?.id || null;
  let n = 900000000000000000n;
  const res = (status, j, headers = {}) => new Response(j === null ? null : JSON.stringify(j), { status, headers: { 'content-type': 'application/json', ...headers } });
  s.handle = async (method, path, body, headers = new Headers()) => {
    s.calls.push({ method, path, body });
    if (s.down) return res(503, { message: 'Service unavailable' });
    let m;
    // ---- OAuth2 (the website's "Sign in with Discord"): only with the pretend client secret and a known code
    if (path === '/oauth2/token' && method === 'POST') {
      const f = new URLSearchParams(typeof body === 'string' ? body : '');
      s.oauth.lastBody = Object.fromEntries(f);
      const uid = s.oauthCodes[f.get('code')];
      if (f.get('client_secret') !== 'pretend-client-secret' || !uid || f.get('grant_type') !== 'authorization_code') return res(400, { error: 'invalid_grant' });
      delete s.oauthCodes[f.get('code')];
      s.oauth.tokens++;
      return res(200, { access_token: 'at-' + uid, token_type: 'Bearer', expires_in: 604800, scope: 'identify guilds' });
    }
    const bearer = /^Bearer at-(\d+)$/.exec(headers.get('authorization') || '');
    if (path === '/users/@me' && method === 'GET') return bearer && s.users[bearer[1]] ? res(200, s.users[bearer[1]]) : res(401, { message: '401: Unauthorized', code: 0 });
    if (path === '/users/@me/guilds' && method === 'GET') return bearer ? res(200, s.userGuilds[bearer[1]] || []) : res(401, { message: '401: Unauthorized', code: 0 });
    if ((m = path.match(/^\/guilds\/(\d+)\/members\/(\d+)$/)) && method === 'GET') {
      if (s.kicked.has(m[1]) || !s.guilds[m[1]]) return res(403, { message: 'Missing Access', code: 50001 });
      const roles = s.members[m[1]]?.[m[2]];
      return roles ? res(200, { user: { id: m[2] }, roles }) : res(404, { message: 'Unknown Member', code: 10007 });
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages$/)) && method === 'POST') {
      const ch = m[1];
      const lim = s.limits.findIndex((x) => !x.channel || x.channel === ch);
      if (lim >= 0) { const l = s.limits.splice(lim, 1)[0]; return res(429, { message: 'You are being rate limited.', retry_after: l.retry_after, global: !!l.global }); }
      if (s.gone.has(ch)) return res(404, { message: 'Unknown Channel', code: 10003 });
      if (ch.startsWith('8') && s.closedDms.has(s.dmUser[ch])) return res(403, { message: 'Cannot send messages to this user', code: 50007 });
      const g = channelGuild(ch);
      if (g && s.kicked.has(g)) return res(403, { message: 'Missing Access', code: 50001 });
      if (s.refuse.has(ch)) return res(403, { message: 'Missing Permissions', code: s.refuse.get(ch) });
      const id = String(++n);
      s.messages.push({ id, channel: ch, guild: g, dmUser: s.dmUser[ch] || null, ...body });
      return res(200, { id, channel_id: ch, ...body }, { 'x-ratelimit-remaining': '4' });
    }
    if (path === '/users/@me/channels' && method === 'POST') {
      const id = '8' + String(body.recipient_id).slice(1);
      s.dmUser[id] = body.recipient_id;
      return res(200, { id, type: 1, recipients: [{ id: body.recipient_id }] });
    }
    if ((m = path.match(/^\/guilds\/(\d+)$/)) && method === 'GET') {
      if (s.kicked.has(m[1]) || !s.guilds[m[1]]) return res(404, { message: 'Unknown Guild', code: 10004 });
      return res(200, { id: m[1], name: s.guilds[m[1]].name, icon: m[1] === G ? 'aa11bb22cc33dd44ee55ff6677889900' : null, owner_id: s.owners[m[1]] || null, roles: s.guilds[m[1]].roles });
    }
    if ((m = path.match(/^\/guilds\/(\d+)\/(channels|roles)$/)) && method === 'GET') {
      if (s.kicked.has(m[1]) || !s.guilds[m[1]]) return res(403, { message: 'Missing Access', code: 50001 });
      return res(200, s.guilds[m[1]][m[2]].filter((c) => !s.gone.has(c.id)));
    }
    if ((m = path.match(/^\/webhooks\/(\d+)\/([^/]+)\/messages\/@original$/)) && method === 'PATCH') {
      s.edits.push({ token: m[2], ...body });
      return res(200, { id: String(++n), ...body });
    }
    if ((m = path.match(/^\/users\/(\d+)$/)) && method === 'GET') return s.users[m[1]] ? res(200, s.users[m[1]]) : res(404, { message: 'Unknown User', code: 10013 });
    return res(404, { message: 'Not found (pretend Discord)', code: 0 });
  };
  s.dmUser = {};
  return s;
}
