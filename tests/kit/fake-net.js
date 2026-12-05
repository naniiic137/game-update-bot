// A pretend internet for the game sources, answering from recorded responses (tests/kit/fixtures, recorded
// 05/12/2026 from the real public endpoints). Any other address throws: tests never reach the real network.
import { readFileSync } from 'node:fs';

const fx = (f) => readFileSync(new URL('./fixtures/' + f, import.meta.url), 'utf8');
export const FIX = {
  steam: JSON.parse(fx('steam-news.json')),
  misc: JSON.parse(fx('misc.json')),
  minecraft: JSON.parse(fx('minecraft.json')),
  valheimRss: fx('valheim-rss.xml'),
};
export const clone = (x) => structuredClone(x);
// a 1x1 PNG (the pretend picture servers answer with it)
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

export function fakeNet() {
  const s = {
    epic: { app: 'fortnite', version: '43.11', branch: 'Release-43.11' },
    aes: { status: 200, data: { build: '++Fortnite+Release-43.11-CL-60803671' } },
    fnnews: clone(FIX.misc.fortnite_news),
    valorant: { status: 200, data: { version: '13.11.00.6022148', branch: 'release-13.11', buildDate: '2026-11-24T00:44:09Z' } },
    minecraft: clone(FIX.minecraft),
    roblox: { version: '0.749.0.7491426', clientVersionUpload: 'version-a6be0dc9d0dd480e', bootstrapperVersion: '' },
    lol: ['16.23.1', '16.22.1', '16.21.1'],
    steam: {}, // "<appid>" (announcements) or "<appid>_all" (every post): overrides of the recordings
    search: { valheim: clone(FIX.misc.storesearch_valheim) },
    apps: { 892970: clone(FIX.misc.appdetails_892970) },
    feeds: { 'https://store.steampowered.com/feeds/news/app/892970/': FIX.valheimRss },
    down: new Set(), // hosts that answer 503
    calls: [],
  };
  const res = (status, body, type = 'application/json') => new Response(body == null ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
  s.handle = async (url) => {
    const u = new URL(url);
    s.calls.push(url);
    if (s.down.has(u.host)) return res(503, { error: 'down' });
    const val = (v) => (v == null ? res(503, { error: 'unavailable' }) : res(200, v));
    if (url === 'https://fortnite-public-service-prod11.ol.epicgames.com/fortnite/api/version') return val(s.epic);
    if (url === 'https://fortnite-api.com/v2/aes') return val(s.aes);
    if (url === 'https://fortnite-api.com/v2/news/br') return val(s.fnnews);
    if (url === 'https://valorant-api.com/v1/version') return val(s.valorant);
    if (url === 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json') return val(s.minecraft);
    if (url === 'https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer') return val(s.roblox);
    if (url === 'https://ddragon.leagueoflegends.com/api/versions.json') return val(s.lol);
    if (u.host === 'api.steampowered.com' && u.pathname === '/ISteamNews/GetNewsForApp/v2/') {
      const app = u.searchParams.get('appid'), key = u.searchParams.get('feeds') === 'steam_community_announcements' ? app : app + '_all';
      const data = s.steam[key] ?? FIX.steam[key] ?? (key === '730_all' ? FIX.steam['730_all'] : null);
      return data ? res(200, data) : res(200, { appnews: { appid: Number(app), newsitems: [], count: 0 } });
    }
    if (u.host === 'store.steampowered.com' && u.pathname === '/api/storesearch/') return res(200, s.search[String(u.searchParams.get('term')).toLowerCase()] || { total: 0, items: [] });
    if (u.host === 'store.steampowered.com' && u.pathname === '/api/appdetails') { const id = u.searchParams.get('appids'); return res(200, s.apps[id] || { [id]: { success: false } }); }
    // pictures (the website's /api/img/*): a tiny PNG for any Steam store image or Discord icon / avatar
    if (u.host === 'shared.steamstatic.com' || u.host === 'cdn.discordapp.com') {
      if (s.down.has('img') || /\/0\/header\.jpg$/.test(u.pathname)) return res(404, 'not found', 'text/plain');
      return new Response(PNG, { status: 200, headers: { 'content-type': u.host === 'cdn.discordapp.com' ? 'image/png' : 'image/jpeg' } });
    }
    if (s.feeds[url] != null) return res(200, s.feeds[url], 'application/rss+xml');
    if (u.host.endsWith('.example') || u.host === 'feeds.test') return res(404, 'not found', 'text/plain');
    throw new TypeError('no network in tests: ' + url);
  };
  return s;
}
