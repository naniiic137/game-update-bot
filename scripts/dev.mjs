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

  const links = {
    manage: `${w.env.SITE_URL}/manage#t=${await w.link('g', G, { minutes: 720 })}`,
    me: `${w.env.SITE_URL}/me#t=${await w.link('u', MEMBER, { minutes: 720 })}`,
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
  console.log('Ctrl+C to stop.');
}
