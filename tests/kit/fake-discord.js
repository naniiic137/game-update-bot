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
export const BOT_ROLE = '600000000000000009'; // PatchPing's own role (its invite permissions)
// @everyone as Discord makes it: view, send, embed, react, history, threads
export const EVERYONE_PERMS = String(1024n | 2048n | 16384n | 64n | 65536n | (1n << 35n) | (1n << 36n) | (1n << 38n));

export function fakeDiscord() {
  const s = {
    guilds: {
      [G]: { id: G, name: 'Friends & Co', channels: [{ id: CH1, name: 'game-updates', type: 0, position: 1 }, { id: CH2, name: 'general', type: 0, position: 0 }, { id: CH3, name: 'announcements', type: 5, position: 2 }, { id: VOICE, name: 'Voice', type: 2, position: 3 }],
        roles: [{ id: G, name: '@everyone', position: 0, mentionable: false, permissions: EVERYONE_PERMS }, { id: ROLE, name: 'Fortnite fans', position: 2, color: 0x00bfff, mentionable: true, permissions: '0' }, { id: ROLE_QUIET, name: 'Quiet', position: 1, mentionable: false, permissions: '0' }, { id: ROLE_MODS, name: 'Mods', position: 4, mentionable: false, permissions: '32' }, { id: BOT_ROLE, name: 'PatchPing', position: 3, managed: true, permissions: '268528720' }] },
      [G2]: { id: G2, name: 'Second server', channels: [{ id: CH_G2, name: 'news', type: 0, position: 0 }], roles: [{ id: G2, name: '@everyone', position: 0, permissions: EVERYONE_PERMS }] },
    },
    users: { [OWNER]: { id: OWNER, username: 'owner', global_name: 'Owner', avatar: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' }, [MEMBER]: { id: MEMBER, username: 'member' }, [FRIEND]: { id: FRIEND, username: 'friend' } },
    // who is in which server (GET /guilds/:id/members/:user), the servers' owners
    owners: { [G]: OWNER, [G2]: FRIEND },
    members: { [G]: { [OWNER]: [], [MEMBER]: [], [FRIEND]: [ROLE_MODS], [APP]: [BOT_ROLE] }, [G2]: { [FRIEND]: [], [OWNER]: [], [APP]: [] } },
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
    reactions: new Map(), // message → [{ key, emoji, users: Set }] in the order they were first added
    reactionLog: [], // every reaction call: { method, channel, message, key, user, at }
    emojis: {}, // server → its own emojis
    noPerms: new Set(), // 'roles' | 'channels' | 'reactions' | 'giveRoles' | 'pins' | 'positions': refused with 50013
    above: new Set(), // roles above PatchPing's own: giving or taking one is refused (50013), keeping it is fine
    roleWrites: [], // every call that changes a member's roles: { method, guild, user, role?, roles?, reason, ok }
    positionCalls: [], pinCalls: [], // 06/12: the channels' order, pins
    clock: () => Date.now(),
    gone: new Set(), refuse: new Map(), kicked: new Set(), closedDms: new Set(), limits: [], down: false,
    left: [], refuseLeave: false, deleted: [], failList: new Set(), // deleted: every DELETE of a channel or role (08/12); failList: GET channels/roles answers 500
    // round 2: the servers PatchPing was asked to leave; true = Discord fails the leave
  };
  const channelGuild = (id) => Object.values(s.guilds).find((g) => g.channels.some((c) => c.id === id))?.id || null;
  let n = 900000000000000000n;
  const res = (status, j, headers = {}) => new Response(j === null ? null : JSON.stringify(j), { status, headers: { 'content-type': 'application/json', ...headers } });
  // ---- the game picker's routes (05/12): roles, channels, reactions, editing and reading messages, the gateway
  const refused = () => res(403, { message: 'Missing Permissions', code: 50013 });
  const keyOf = (e) => (e.id ? e.id : e.name.replace(/\uFE0F/g, ''));
  const emojiFrom = (seg) => { const t = decodeURIComponent(seg); const x = /^(?:a:)?([\w]+):(\d+)$/.exec(t); return x ? { id: x[2], name: x[1] } : { id: null, name: t }; };
  const msgOf = (ch, id) => s.messages.find((x) => x.id === id && x.channel === ch && !x.deleted);
  s.reactionsOf = (msg) => (s.reactions.get(msg) || []).filter((r) => r.users.size).map((r) => ({ emoji: r.emoji, users: [...r.users] }));
  s.react = (msg, emoji, user) => { // a member reacting (the tests' side of a gateway event)
    const list = s.reactions.get(msg) || []; s.reactions.set(msg, list);
    let r = list.find((x) => x.key === keyOf(emoji)); if (!r) { r = { key: keyOf(emoji), emoji: { id: emoji.id || null, name: emoji.name }, users: new Set() }; list.push(r); }
    r.users.add(user);
  };
  // a 429 the test asked for (s.limits: { kind, retry_after (s), reset? (s: x-ratelimit-reset-after, remaining 0) })
  const limited = (kind) => {
    // s.flip429 = kind: every other call of that kind answers 429 (a short retry_after)
    if (s.flip429 === kind && (s.flipN = (s.flipN || 0) + 1) % 2 === 1) return res(429, { message: 'You are being rate limited.', retry_after: 0.005, global: false });
    const i = s.limits.findIndex((x) => x.kind === kind);
    if (i < 0) return null;
    const l = s.limits.splice(i, 1)[0];
    return res(429, { message: 'You are being rate limited.', retry_after: l.retry_after, global: false }, l.reset != null ? { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': String(l.reset) } : {});
  };
  const mayChange = (g, role) => !s.above.has(role) && !s.guilds[g]?.roles.find((x) => x.id === role)?.managed;
  async function extra(method, path, body, headers) {
    let m;
    const reason = headers.get('x-audit-log-reason');
    if (path === '/gateway/bot' && method === 'GET') return res(200, { url: 'wss://gateway.discord.gg', shards: 1, session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 } });
    if ((m = path.match(/^\/guilds\/(\d+)\/members\/(\d+)\/roles\/(\d+)$/)) && (method === 'PUT' || method === 'DELETE')) {
      const [, g, u, r] = m;
      const w = { method, guild: g, user: u, role: r, reason, ok: false };
      s.roleWrites.push(w);
      const lim = limited('roles'); if (lim) return lim;
      if (s.noPerms.has('giveRoles') || s.noPerms.has('roles') || !mayChange(g, r)) return refused();
      if (!s.guilds[g]?.roles.some((x) => x.id === r)) return res(404, { message: 'Unknown Role', code: 10011 });
      const mine = s.members[g]?.[u];
      if (!mine) return res(404, { message: 'Unknown Member', code: 10007 });
      if (method === 'PUT' && !mine.includes(r)) mine.push(r);
      if (method === 'DELETE' && mine.includes(r)) mine.splice(mine.indexOf(r), 1);
      w.ok = true;
      return new Response(null, { status: 204 });
    }
    // a member's roles all at once (only the roles that change are checked, like Discord: keeping a managed role or
    // one above the bot is fine)
    if ((m = path.match(/^\/guilds\/(\d+)\/members\/(\d+)$/)) && method === 'PATCH') {
      const [, g, u] = m;
      const w = { method, guild: g, user: u, roles: body?.roles ? [...body.roles] : null, reason, ok: false };
      s.roleWrites.push(w);
      const lim = limited('member'); if (lim) return lim;
      const mine = s.members[g]?.[u];
      if (!mine) return res(404, { message: 'Unknown Member', code: 10007 });
      if (Array.isArray(body?.roles)) {
        const next = [...new Set(body.roles.map(String))];
        if (next.some((r) => !s.guilds[g].roles.some((x) => x.id === r))) return res(400, { message: 'Invalid Form Body', code: 50035 });
        const changed = [...next.filter((r) => !mine.includes(r)), ...mine.filter((r) => !next.includes(r))];
        if (changed.length && (s.noPerms.has('giveRoles') || s.noPerms.has('roles') || changed.some((r) => !mayChange(g, r)))) return refused();
        mine.splice(0, mine.length, ...next);
      }
      w.ok = true;
      return res(200, { user: { id: u }, roles: [...mine] });
    }
    // who reacted with one emoji (sorted by id, ?limit=&after=)
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/?]+)\?(.*)$/)) && method === 'GET') {
      const [, ch, id, seg, qs] = m;
      const lim = limited('reactionList'); if (lim) return lim;
      if (!msgOf(ch, id)) return res(404, { message: 'Unknown Message', code: 10008 });
      const p = new URLSearchParams(qs), after = p.get('after');
      const r = (s.reactions.get(id) || []).find((x) => x.key === keyOf(emojiFrom(seg)));
      const users = [...(r?.users || [])].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).filter((x) => !after || BigInt(x) > BigInt(after)).slice(0, Number(p.get('limit') || 25));
      return res(200, users.map((x) => ({ id: x, username: 'u' + x.slice(-2), ...(x === APP ? { bot: true } : {}) })));
    }
    if ((m = path.match(/^\/guilds\/(\d+)\/roles$/)) && method === 'POST') {
      if (s.noPerms.has('roles')) return refused();
      const role = { id: String(++n), name: body.name, color: body.color || 0, mentionable: !!body.mentionable, hoist: !!body.hoist, permissions: body.permissions || '0', position: 1, managed: false };
      s.guilds[m[1]].roles.push(role);
      return res(200, role);
    }
    // 08/12: deleting what PatchPing made (leaving a server): s.noPerms 'deleteChannels' / 'deleteRoles' refuse,
    // s.above roles are refused (above PatchPing's own), s.limits { kind: 'delete' } answers 429 once
    if ((m = path.match(/^\/guilds\/(\d+)\/roles\/(\d+)$/)) && method === 'DELETE') {
      const lim = limited('delete'); if (lim) return lim;
      s.deleted.push({ kind: 'role', id: m[2], reason });
      const list = s.guilds[m[1]]?.roles || [], i = list.findIndex((r) => r.id === m[2]);
      if (i < 0) return res(404, { message: 'Unknown Role', code: 10011 });
      if (s.noPerms.has('deleteRoles') || s.above.has(m[2]) || list[i].managed) return refused();
      list.splice(i, 1);
      for (const mem of Object.values(s.members[m[1]] || {})) { const k = mem.indexOf(m[2]); if (k >= 0) mem.splice(k, 1); }
      return new Response(null, { status: 204 });
    }
    if ((m = path.match(/^\/channels\/(\d+)$/)) && method === 'DELETE') {
      const lim = limited('delete'); if (lim) return lim;
      s.deleted.push({ kind: 'channel', id: m[1], reason });
      const g = channelGuild(m[1]);
      if (!g || s.gone.has(m[1])) return res(404, { message: 'Unknown Channel', code: 10003 });
      if (s.noPerms.has('deleteChannels')) return refused();
      s.guilds[g].channels = s.guilds[g].channels.filter((c) => c.id !== m[1]);
      return res(200, { id: m[1] });
    }
    if ((m = path.match(/^\/guilds\/(\d+)\/channels$/)) && method === 'POST') {
      if (s.noPerms.has('channels')) return refused();
      const c = { id: String(++n), name: body.name, type: body.type, topic: body.topic || null, parent_id: body.parent_id || null, permission_overwrites: body.permission_overwrites || [], position: body.position ?? 9 };
      s.guilds[m[1]].channels.push(c);
      return res(200, c);
    }
    // the channels' order (06/12: the picker's own channel at the top): [{ id, position, parent_id? }]
    if ((m = path.match(/^\/guilds\/(\d+)\/channels$/)) && method === 'PATCH') {
      s.positionCalls.push(body);
      if (s.noPerms.has('channels') || s.noPerms.has('positions')) return refused();
      for (const x of Array.isArray(body) ? body : []) {
        const c = s.guilds[m[1]].channels.find((y) => y.id === x.id);
        if (!c) return res(400, { message: 'Invalid Form Body', code: 50035 });
        if (x.position != null) c.position = x.position;
        if ('parent_id' in x) c.parent_id = x.parent_id;
      }
      return new Response(null, { status: 204 });
    }
    // pinning a message (the new pins route, 2025)
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/pins\/(\d+)$/)) && (method === 'PUT' || method === 'DELETE')) {
      s.pinCalls.push({ method, channel: m[1], message: m[2] });
      if (s.noPerms.has('pins')) return refused();
      const msg = msgOf(m[1], m[2]);
      if (!msg) return res(404, { message: 'Unknown Message', code: 10008 });
      msg.pinned = method === 'PUT';
      return new Response(null, { status: 204 });
    }
    if ((m = path.match(/^\/guilds\/(\d+)\/emojis$/)) && method === 'GET') return res(200, s.emojis[m[1]] || []);
    if ((m = path.match(/^\/channels\/(\d+)$/)) && method === 'GET') {
      const g = channelGuild(m[1]);
      const c = g && !s.gone.has(m[1]) ? s.guilds[g].channels.find((x) => x.id === m[1]) : null;
      return c ? res(200, { ...c, guild_id: g }) : res(404, { message: 'Unknown Channel', code: 10003 });
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)$/))) {
      const msg = msgOf(m[1], m[2]);
      if (!msg) return res(404, { message: 'Unknown Message', code: 10008 });
      if (method === 'GET') return res(200, { ...msg, reactions: s.reactionsOf(m[2]).map((r) => ({ emoji: r.emoji, count: r.users.length, me: r.users.includes(APP) })) });
      if (method === 'PATCH') { Object.assign(msg, body, { edited: (msg.edited || 0) + 1 }); return res(200, msg); }
      if (method === 'DELETE') { msg.deleted = true; return new Response(null, { status: 204 }); }
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages\/(\d+)\/reactions\/([^/]+)(?:\/(@me|\d+))?$/))) {
      const [, ch, id, seg, who] = m;
      const lim = s.limits.findIndex((x) => x.kind === 'reaction' && (!x.channel || x.channel === ch));
      s.reactionLog.push({ method, channel: ch, message: id, key: keyOf(emojiFrom(seg)), user: who === '@me' ? APP : who || '*', at: s.clock(), limited: lim >= 0 });
      if (lim >= 0) { const l = s.limits.splice(lim, 1)[0]; return res(429, { message: 'You are being rate limited.', retry_after: l.retry_after, global: false }); }
      if (!msgOf(ch, id)) return res(404, { message: 'Unknown Message', code: 10008 });
      const e = emojiFrom(seg), list = s.reactions.get(id) || [];
      const r = list.find((x) => x.key === keyOf(e));
      if (method === 'PUT' && who === '@me') { s.react(id, e, APP); return new Response(null, { status: 204 }); }
      if (method === 'DELETE') {
        if (who !== '@me' && s.noPerms.has('reactions')) return refused();
        if (!who) { if (r) r.users.clear(); return new Response(null, { status: 204 }); }
        r?.users.delete(who === '@me' ? APP : who);
        return new Response(null, { status: 204 });
      }
    }
    return null;
  }
  s.handle = async (method, path, body, headers = new Headers()) => {
    s.calls.push({ method, path, body, reason: headers.get('x-audit-log-reason') });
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
    // round 2: PatchPing leaving a server (/updates leave, "Leave server"): it is no longer in it afterwards
    if ((m = path.match(/^\/users\/@me\/guilds\/(\d+)$/)) && method === 'DELETE') {
      s.left.push(m[1]);
      if (s.refuseLeave) return res(500, { message: 'Internal Server Error', code: 0 });
      if (!s.guilds[m[1]] || s.kicked.has(m[1])) return res(404, { message: 'Unknown Guild', code: 10004 });
      s.kicked.add(m[1]); delete s.members[m[1]]?.[APP];
      return new Response(null, { status: 204 });
    }
    if (path === '/users/@me/guilds' && method === 'GET') return bearer ? res(200, s.userGuilds[bearer[1]] || []) : res(401, { message: '401: Unauthorized', code: 0 });
    if ((m = path.match(/^\/guilds\/(\d+)\/members\/(\d+)$/)) && method === 'GET') {
      const lim = limited('memberGet'); if (lim) return lim;
      if (s.kicked.has(m[1]) || !s.guilds[m[1]]) return res(403, { message: 'Missing Access', code: 50001 });
      const roles = s.members[m[1]]?.[m[2]];
      return roles ? res(200, { user: { id: m[2] }, roles }) : res(404, { message: 'Unknown Member', code: 10007 });
    }
    if ((m = path.match(/^\/channels\/(\d+)\/messages$/)) && method === 'POST') {
      const ch = m[1];
      const lim = s.limits.findIndex((x) => !x.kind && (!x.channel || x.channel === ch));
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
      if (s.failList.has(m[2])) return res(500, { message: 'Internal Server Error', code: 0 }); // 'channels' | 'roles'
      return res(200, s.guilds[m[1]][m[2]].filter((c) => !s.gone.has(c.id)));
    }
    if ((m = path.match(/^\/webhooks\/(\d+)\/([^/]+)\/messages\/@original$/)) && method === 'PATCH') {
      s.edits.push({ token: m[2], ...body });
      return res(200, { id: String(++n), ...body });
    }
    const more = await extra(method, path, body, headers);
    if (more) return more;
    if ((m = path.match(/^\/users\/(\d+)$/)) && method === 'GET') return s.users[m[1]] ? res(200, s.users[m[1]]) : res(404, { message: 'Unknown User', code: 10013 });
    return res(404, { message: 'Not found (pretend Discord)', code: 0 });
  };
  s.dmUser = {};
  return s;
}
