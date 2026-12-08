// A local copy of the bot and its website, with a pretend Discord and a pretend internet (recorded game data):
// nothing is ever sent anywhere. For looking at the website and for scripts/check-site.mjs.
//   node scripts/dev.mjs [port]            (default 9251; prints the dashboard and personal page links)
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import worker from '../src/worker.js';
import { world, G, OWNER, MEMBER, CH1, CH2, ROLE } from '../tests/kit/world.js';
import { assetsFrom } from '../tests/kit/assets.js';

export async function startDev({ port = 9251, host = '127.0.0.1' } = {}) {
  const w = await world({ assets: assetsFrom() });
  w.env.SITE_URL = `http://${host}:${port}`;
  // a server like the owner's: the four built-in games, Rust in its own channel with a ping, an added RSS feed
  const opt = (name, value, type = 3) => ({ type, name, value });
  await w.cmd('setup', []);
  await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock', 'rust', 'lol']);
  await w.post(w.payload({ sub: 'channel', options: [opt('game', 'rust'), opt('channel', CH2, 7)], resolved: { channels: { [CH2]: { id: CH2, type: 0 } } } }));
  await w.post(w.payload({ sub: 'ping', options: [opt('game', 'fortnite'), opt('role', ROLE, 8)], resolved: { roles: { [ROLE]: { id: ROLE, mentionable: true } } } }));
  await w.cmd('add', [opt('feed', 'https://store.steampowered.com/feeds/news/app/892970/'), opt('name', 'Valheim news (RSS)')]);
  await w.cmd('dm', [opt('game', 'cs2')], { guild: null, user: MEMBER });
  await w.cmd('dm', [opt('game', 'fortnite')], { guild: null, user: MEMBER });
  // a little history: a first check, then two updates and one refused post
  const t = Date.now() - 3 * 3600000;
  await w.cron(t);
  w.net.epic = { version: '43.20' };
  w.net.lol = ['16.24.1', '16.23.1'];
  await w.cron(t + 16 * 60000);
  w.discord.refuse.set(CH2, 50013);
  w.net.steam['252490'] = { appnews: { newsitems: [{ gid: '9001', title: 'FROSTBITE', url: 'https://store.steampowered.com/news/app/252490/view/9001', date: Math.floor((t + 30 * 60000) / 1000), feedname: 'steam_community_announcements' }] } };
  await w.cron(t + 32 * 60000);
  w.discord.refuse.delete(CH2);
  w.discord.messages.length = 0;
  // the game picker: posted (it makes the roles), three members picked (one picked every game: on All games)
  await w.cmd('panel', []);
  const pick = await w.db.prepare('SELECT channel_id, message_id FROM panels').first();
  const players = [['200000000000000021', 'Sam', ['🦙', '💣']], ['200000000000000022', 'Lina', ['🎯']], ['200000000000000023', 'Max', ['🦙', '🎯', '💣', '🎩', '⚒️', '⚔️', '🟥']], [MEMBER, 'Member', ['💣']]]; // MEMBER: the personal page's person
  for (const [id, name, emojis] of players) {
    w.discord.members[G][id] = [];
    for (const e of emojis) {
      w.discord.react(pick.message_id, { id: null, name: e }, id);
      await w.gateway.reaction(true, { guild_id: G, channel_id: pick.channel_id, message_id: pick.message_id, user_id: id, emoji: { id: null, name: e }, member: { user: { id, username: name.toLowerCase(), global_name: name }, roles: [] } });
    }
  }
  await w.gateway.idle();

  // "Sign in with Discord", pretend: the owner signs in once (the real /auth/login → /auth/callback round trip)
  w.env.DISCORD_CLIENT_SECRET = 'pretend-client-secret';
  const login = await w.api('/auth/login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const cookieOf = (r, name) => r.headers.getSetCookie().find((c) => c.startsWith(name + '=')).split(';')[0];
  w.discord.oauthCodes.devcode = OWNER;
  const back = await w.api(`/auth/callback?code=devcode&state=${state}`, { headers: { cookie: cookieOf(login, 'pp_oauth') } });
  // Discord's picture server isn't reachable from here: server icons and avatars show their letters instead
  w.net.down.add('img');

  const links = {
    manage: `${w.env.SITE_URL}/manage#t=${await w.link('g', G, { minutes: 720 })}`,
    me: `${w.env.SITE_URL}/me#t=${await w.link('u', MEMBER, { minutes: 720 })}`,
    servers: `${w.env.SITE_URL}/servers`,
    session: cookieOf(back, 'pp_session'), // "pp_session=<value>": a cookie for the browser (scripts/check-site.mjs)
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const r = await worker.fetch(new Request(`http://${host}:${port}${req.url}`, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body }), w.env, w.ctx);
      await w.settle();
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { res.writeHead(500); res.end(String(e?.stack || e)); }
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, host, ok); });
  return { url: w.env.SITE_URL, links, world: w, owner: OWNER, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2]) || 9251;
  const d = await startDev({ port });
  console.log(`Game Update Bot (pretend Discord, recorded game data) on ${d.url}`);
  console.log(`  dashboard:     ${d.links.manage}`);
  console.log(`  personal page: ${d.links.me}`);
  console.log(`  your servers:  ${d.links.servers} (set the cookie ${d.links.session.split('=')[0]} to sign in as the owner)`);
  console.log('Ctrl+C to stop.');
}
