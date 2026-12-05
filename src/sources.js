// How each kind of game source is read, and what counts as a new update.
//   read(cfg, net)            → a snapshot, or null when the source could not be read (nothing changes then)
//   diff(prev, snap, cfg, seen) → { state, events: [{ key, info }], seenAdd: [keys] }
//     prev  the saved state (null on the very first read: that read only saves, it never announces)
//     seen  the keys already announced: a key is never announced twice
//   cost(cfg)                 → the number of web requests one read makes (the cron's budget)
// Fortnite, VALORANT, CS2 and Deadlock follow check_update.py exactly (the Python is kept until the move is done).
import { clip, httpUrl, DAY } from './util.js';

export const UA = 'GameUpdateBot/4.0 (+https://github.com/naniiic137/game-update-bot)';
export class SourceError extends Error {}
const MAX_BYTES = 1e6, TIMEOUT = 8000;

// ---- the web, counted: every read is a subrequest (Workers free plan: 50 per run)
export function makeNet({ timeout = TIMEOUT } = {}) {
  const net = { used: 0, errors: [] };
  async function get(url, accept) {
    net.used++;
    const ac = new AbortController(), timer = setTimeout(() => ac.abort(), timeout);
    try {
      const r = await globalThis.fetch(url, { headers: { 'user-agent': UA, accept }, signal: ac.signal, redirect: 'follow' });
      if (r.status !== 200) { net.errors.push(`${new URL(url).host} returned ${r.status}`); try { await r.body?.cancel?.(); } catch { /* nothing */ } return null; }
      const t = await r.text();
      return t.length > MAX_BYTES ? t.slice(0, MAX_BYTES) : t;
    } catch (e) {
      net.errors.push(`${safeHost(url)}: ${e?.name === 'AbortError' ? 'timed out' : 'unreachable'}`);
      return null;
    } finally { clearTimeout(timer); }
  }
  net.text = (url) => get(url, 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5');
  net.json = async (url) => { const t = await get(url, 'application/json'); if (t == null) return null; try { return JSON.parse(t); } catch { net.errors.push(`${safeHost(url)}: not JSON`); return null; } };
  return net;
}
const safeHost = (u) => { try { return new URL(u).host; } catch { return 'source'; } };

// ---- version-style sources: any change of `version` is an update (check_update.py default_compare)
const versionDiff = (keyOf = (s) => 'v:' + s.version) => (prev, snap, cfg, seen) => {
  if (!prev || prev.version == null) return { state: snap, events: [], seenAdd: [keyOf(snap)] };
  if (prev.version === snap.version) return { state: prev, events: [], seenAdd: [] };
  const key = keyOf(snap);
  return { state: snap, events: seen.has(key) ? [] : [{ key, info: { ...snap, kind: 'update' } }], seenAdd: [key] };
};

// ======================================================================= Fortnite
// Release number: Epic's own public version endpoint (live, no key). It changes the moment a new release goes out,
// unlike the community API below, which only updates once the new build has been datamined (that lag hid 42.30 on
// 1 Oct 2026). Client build (CL): fortnite-api.com /v2/aes, used for the CL shown in the message and to spot hotfix
// patches that keep the same release number. News (/v2/news/br) is flavour text only, read only when there is
// something to announce, never compared.
export const EPIC_VERSION_URL = 'https://fortnite-public-service-prod11.ol.epicgames.com/fortnite/api/version';
export const FORTNITE_AES_URL = 'https://fortnite-api.com/v2/aes';
export const FORTNITE_NEWS_URL = 'https://fortnite-api.com/v2/news/br';

// '++Fortnite+Release-42.20-CL-58011042' -> '42.20'; '42.30' stays '42.30'
export const fortniteReleaseOf = (v) => (v && String(v).includes('Release-') ? String(v).split('Release-')[1].split('-CL-')[0] : v);

export async function fortniteRead(cfg, net) {
  let release = null;
  const epic = await net.json(EPIC_VERSION_URL);
  if (epic && epic.version) release = String(epic.version);
  let build = '', apiRelease = null, cl = '?';
  const body = await net.json(FORTNITE_AES_URL);
  if (body) {
    build = (body.data || {}).build || '';
    if (build.includes('Release-')) {
      const parts = build.split('Release-')[1].split('-CL-');
      if (parts.length === 2) [apiRelease, cl] = parts;
    }
  }
  if (release == null) release = apiRelease; // Epic unreachable: fall back to the community API
  if (release == null) return null;
  if (apiRelease !== release) { cl = '?'; build = ''; } // the community API hasn't caught up with this release yet
  return { version: release, release, cl, build };
}

// 'update' for a new release, 'hotfix' for a new client build of the same release, 'silent' when only the build
// number became known, else null (check_update.py fortnite_compare)
export function fortniteCompare(old, nu) {
  if (fortniteReleaseOf(old.version) !== nu.release) return 'update';
  const oldCl = old.cl ?? '?', newCl = nu.cl ?? '?';
  if (newCl === '?' || oldCl === newCl) return null;
  if (oldCl === '?') return 'silent';
  return 'hotfix';
}

function fortniteDiff(prev, snap, cfg, seen) {
  if (!prev || prev.version == null) return { state: snap, events: [], seenAdd: ['update:' + snap.release] };
  const kind = fortniteCompare(prev, snap);
  if (kind === 'update' || kind === 'hotfix') {
    const key = kind === 'update' ? 'update:' + snap.release : `hotfix:${snap.release}:${snap.cl}`;
    return { state: snap, events: seen.has(key) ? [] : [{ key, info: { ...snap, kind } }], seenAdd: [key] };
  }
  if (kind === 'silent') return { state: snap, events: [], seenAdd: [] }; // same release, details filled in: no message
  return { state: prev, events: [], seenAdd: [] }; // the stored entry stays as it is
}

// the flavour text, only when there is a message to send
async function fortniteEnrich(info, net) {
  const news = await net.json(FORTNITE_NEWS_URL);
  const motds = (news && (news.data || {}).motds) || [];
  return { ...info, motd_title: motds[0]?.title || '', motd_body: motds[0]?.body || '' };
}

// ======================================================================= VALORANT
export const VALORANT_URL = 'https://valorant-api.com/v1/version';
export async function valorantRead(cfg, net) {
  const body = await net.json(VALORANT_URL);
  if (!body) return null;
  const data = body.data || {};
  const version = data.version;
  if (!version) return null;
  const branch = data.branch ?? '?';
  const release = String(branch).startsWith('release-') ? String(branch).replace('release-', '') : branch;
  return { version, release, build_date: data.buildDate ?? '?' };
}

// ======================================================================= Steam news (CS2, Deadlock, any Steam game)
// ISteamNews/GetNewsForApp (free, no key). The URL keeps check_update.py's exact form for CS2 and Deadlock.
export const steamNewsUrl = (cfg) => `https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${Number(cfg.appid)}&count=${Number(cfg.count) || 10}&maxlength=300${cfg.feed === 'announcements' ? '&feeds=steam_community_announcements' : ''}&format=json`;
const regexCache = new Map();
const rx = (s) => { if (!regexCache.has(s)) { let r = null; try { r = new RegExp(s, 'i'); } catch { r = null; } regexCache.set(s, r); } return regexCache.get(s); };
export function steamMatches(item, cfg) {
  if (cfg.match === 'any') return true;
  const tags = Array.isArray(item.tags) ? item.tags : [];
  if (cfg.tag && tags.includes('patchnotes')) return true;
  const r = cfg.title ? rx(cfg.title) : null;
  return !!(r && r.test(String(item.title || '')));
}
export async function steamRead(cfg, net) {
  const news = await net.json(steamNewsUrl(cfg));
  if (!news) return null;
  const list = (news.appnews || {}).newsitems;
  if (!Array.isArray(list)) return null;
  let items = list.filter((i) => i && i.gid != null && steamMatches(i, cfg)).map((i) => ({
    id: String(i.gid), title: String(i.title || ''), url: String(i.url || ''), date: (Number(i.date) || 0) * 1000,
    patchnotes: (i.tags || []).includes('patchnotes'), text: String(i.contents || ''),
  }));
  // 'first' = the first match in Steam's order (CS2); 'newest' = by date (Deadlock: max(items, key=date))
  if (cfg.pick !== 'first') items = items.map((x, n) => [x, n]).sort((a, b) => (b[0].date - a[0].date) || (a[1] - b[1])).map(([x]) => x);
  return { items };
}

// ======================================================================= RSS / Atom
// A light scan of the text (no XML library, little CPU): at most 20 items.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decode = (s) => String(s ?? '').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; } catch { return ''; } }
  return ENT[e.toLowerCase()] ?? m;
});
const cdata = (s) => String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const blocks = (xml, tag, max) => { const out = [], re = new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`, 'gi'); let m; while ((m = re.exec(xml)) && out.length < max) out.push(m[1]); return out; };
const raw = (b, tag) => { const m = new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`, 'i').exec(b); return m ? cdata(m[1]) : ''; };
const text = (b, tag) => decode(raw(b, tag)).trim();
const attr = (b, tag, name, where = '') => { const m = new RegExp(`<${esc(tag)}\\s(?=[^>]*${where})[^>]*?\\b${esc(name)}\\s*=\\s*["']([^"']*)["']`, 'i').exec(b); return m ? decode(m[1]).trim() : ''; };
export const plain = (s) => decode((/&lt;\/?[a-z]/i.test(String(s ?? '')) ? decode(s) : String(s ?? ''))
  .replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/\[\/?(?:b|i|u|s|h\d|url[^\]]*|list|\*|olist|quote|code|strike|spoiler|p|img|table|tr|td|th|hr)\]/gi, ''))
  .replace(/[ \t ]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
const ms = (s) => { const t = Date.parse(String(s || '').trim()); return Number.isFinite(t) ? t : 0; };

// RSS 2.0 or Atom → { title, items: [{ id, title, url, date, text }] }; throws SourceError when it isn't a feed
export function parseFeed(xml) {
  const s = String(xml || '');
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(s)) throw new SourceError("That link isn't an RSS or Atom feed.");
  const atom = /<feed[\s>]/i.test(s) && !/<rss[\s>]/i.test(s);
  const i0 = s.search(/<(entry|item)[\s>]/i), top = i0 < 0 ? s : s.slice(0, i0);
  const items = (atom ? blocks(s, 'entry', 20) : blocks(s, 'item', 20)).map((b) => {
    const link = atom ? (attr(b, 'link', 'href', 'rel=["\']alternate') || attr(b, 'link', 'href')) : (text(b, 'link') || attr(b, 'link', 'href') || (/^https?:/.test(text(b, 'guid')) ? text(b, 'guid') : ''));
    const body = atom ? raw(b, 'summary') || raw(b, 'content') : raw(b, 'description') || raw(b, 'content:encoded');
    return {
      id: (atom ? text(b, 'id') : text(b, 'guid')) || link || text(b, 'title'),
      title: plain(text(b, 'title')), url: httpUrl(link),
      date: ms(atom ? text(b, 'published') || text(b, 'updated') : text(b, 'pubDate') || text(b, 'dc:date')),
      text: clip(plain(body), 400),
    };
  }).filter((x) => x.id);
  return { title: plain(text(top, 'title')).slice(0, 100), items };
}
export async function rssRead(cfg, net) {
  const body = await net.text(cfg.url);
  if (body == null) return null;
  let feed; try { feed = parseFeed(body); } catch { net.errors.push('not an RSS or Atom feed any more'); return null; }
  let items = feed.items;
  if (cfg.match) { const w = String(cfg.match).toLowerCase(); items = items.filter((i) => i.title.toLowerCase().includes(w)); }
  if (items.length && items.every((i) => i.date)) items = items.map((x, n) => [x, n]).sort((a, b) => (b[0].date - a[0].date) || (a[1] - b[1])).map(([x]) => x);
  return { items };
}

// ---- news-style diff (Steam, RSS): announce the posts not seen yet, at most cfg.max per read, oldest first.
// With max 1 (CS2, Deadlock) it is check_update.py's rule: the top post changed → announce that post.
// A post older than 7 days is never "new" (a feed that re-orders or brings back an old post stays quiet).
const OLD = 7 * DAY;
const stateOf = (i) => ({ version: i.id, title: i.title, url: i.url, date: i.date, patchnotes: !!i.patchnotes });
export function newsDiff(prev, snap, cfg, seen, now = Date.now()) {
  const items = snap.items || [];
  if (!items.length) return { state: prev, events: [], seenAdd: [] };
  const top = items[0], key = (i) => 'n:' + i.id;
  if (!prev || prev.version == null) return { state: stateOf(top), events: [], seenAdd: items.map(key) };
  const max = Math.max(1, Number(cfg.max) || 1);
  if (max === 1) {
    if (top.id === prev.version) return { state: prev, events: [], seenAdd: [] };
    const fresh = !seen.has(key(top)) && !(top.date && top.date < now - OLD);
    return { state: stateOf(top), events: fresh ? [{ key: key(top), info: { ...top, kind: 'update' } }] : [], seenAdd: [key(top)] };
  }
  const fresh = items.filter((i) => !seen.has(key(i)) && i.id !== prev.version);
  const recent = fresh.filter((i) => !(i.date && i.date < now - OLD)).slice(0, max).reverse();
  return { state: stateOf(top), events: recent.map((i) => ({ key: key(i), info: { ...i, kind: 'update' } })), seenAdd: fresh.map(key) };
}

// ======================================================================= Minecraft (Java)
export const MINECRAFT_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
export async function minecraftRead(cfg, net) {
  const j = await net.json(MINECRAFT_URL);
  const id = j?.latest?.[cfg.channel === 'snapshot' ? 'snapshot' : 'release'];
  if (!id) return null;
  const v = (Array.isArray(j.versions) ? j.versions : []).find((x) => x.id === id) || {};
  return { version: String(id), type: v.type || (cfg.channel === 'snapshot' ? 'snapshot' : 'release'), released: v.releaseTime || null };
}

// ======================================================================= Roblox
export const ROBLOX_URL = 'https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer';
export async function robloxRead(cfg, net) {
  const j = await net.json(ROBLOX_URL);
  if (!j || !j.clientVersionUpload) return null;
  return { version: String(j.clientVersionUpload), release: String(j.version || '?') };
}

// ======================================================================= League of Legends (Data Dragon)
export const LOL_URL = 'https://ddragon.leagueoflegends.com/api/versions.json';
export async function lolRead(cfg, net) {
  const j = await net.json(LOL_URL);
  if (!Array.isArray(j) || !j.length || !/^\d+\.\d+/.test(String(j[0]))) return null;
  const version = String(j[0]);
  return { version, patch: version.split('.').slice(0, 2).join('.') };
}

export const KINDS = {
  fortnite: { read: fortniteRead, diff: fortniteDiff, cost: () => 2, enrich: fortniteEnrich, enrichCost: 1 },
  valorant: { read: valorantRead, diff: versionDiff(), cost: () => 1 },
  steam: { read: steamRead, diff: newsDiff, cost: () => 1 },
  rss: { read: rssRead, diff: newsDiff, cost: () => 1 },
  minecraft: { read: minecraftRead, diff: versionDiff(), cost: () => 1 },
  roblox: { read: robloxRead, diff: versionDiff(), cost: () => 1 },
  lol: { read: lolRead, diff: versionDiff(), cost: () => 1 },
};

// ---- Steam store: search (for /updates add and the website) and one app's name. Public, no key.
export const steamSearchUrl = (q) => `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(q)}&l=english&cc=US`;
export async function steamSearch(q, net) {
  const term = String(q || '').trim().slice(0, 60);
  if (term.length < 2) return [];
  const j = await net.json(steamSearchUrl(term));
  return (Array.isArray(j?.items) ? j.items : []).filter((x) => x && x.type === 'app' && Number.isInteger(x.id)).slice(0, 10).map((x) => ({ appid: x.id, name: clip(String(x.name || 'App ' + x.id), 90) }));
}
export async function steamApp(appid, net) {
  const j = await net.json(`https://store.steampowered.com/api/appdetails?appids=${Number(appid)}&filters=basic`);
  const d = j?.[String(appid)];
  if (!d) return null; // Steam didn't answer
  if (d.success === false) return { missing: true };
  return { name: clip(String(d.data?.name || 'App ' + appid), 90), type: String(d.data?.type || 'game') };
}
