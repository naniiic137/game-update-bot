// The game catalogue: every game here has a public, key-less source that has been checked by hand (05/12/2026).
// Each entry is one source, read once per check whatever the number of servers following it.
//   kind    how it is read (src/sources.js)
//   cfg     the kind's settings. Steam: appid, feed ('all' = every news post of the app, 'announcements' = the
//           developer's own posts only), count, which posts count as an update (tag: Steam's "patchnotes" tag;
//           title: a pattern for the post's title; match 'any' = every post), pick ('first' in Steam's order, or
//           'newest' by date) and max (new posts announced per check)
//   about   where the updates come from, shown on the website
// The four games of the original bot keep their exact rules from check_update.py (built-in: true).
//
// Left out on purpose (no public key-less source, or it would need scraping a web page):
//   Genshin Impact / Honkai: Star Rail / Zenless Zone Zero (only the undocumented HoYoPlay launcher API),
//   Minecraft Bedrock, GTA Online (Rockstar Newswire is a web page), Escape from Tarkov, Clash Royale / Brawl Stars
//   (official APIs need a key), Overwatch 2, Warframe, Destiny 2 and Path of Exile 2 (they are on Steam but their
//   patch notes are not posted there: anyone can still add them with /updates add and "All official news").
export const STEAM_PATCH_TITLE = '\\b(patch|hotfix|update|release notes|bug ?fix(es)?)\\b';

const steam = (appid, more = {}) => ({ appid, feed: 'announcements', count: 10, tag: true, title: null, match: 'filter', pick: 'newest', max: 3, ...more });
const ann = (appid) => `Steam: the developer's announcements for app ${appid}`;

export const CATALOG = [
  // ---- built-in: the original four, exactly as check_update.py checks them
  { id: 'fortnite', name: 'Fortnite', kind: 'fortnite', color: 0x00bfff, builtin: true, cfg: {},
    about: "Epic's live version endpoint (release day) + fortnite-api.com /v2/aes (client build, hotfixes)" },
  { id: 'valorant', name: 'VALORANT', kind: 'valorant', color: 0xfd4556, builtin: true, cfg: {},
    about: 'valorant-api.com /v1/version (client version)' },
  { id: 'cs2', name: 'Counter-Strike 2', short: 'CS2', kind: 'steam', color: 0xde9b35, builtin: true, style: 'cs2',
    cfg: { appid: 730, feed: 'all', count: 10, tag: true, title: null, match: 'filter', pick: 'first', max: 1 },
    about: 'Steam news for app 730, posts tagged "patchnotes"' },
  { id: 'deadlock', name: 'Deadlock', kind: 'steam', color: 0xc8a165, builtin: true, style: 'deadlock',
    cfg: { appid: 1422450, feed: 'announcements', count: 5, tag: false, title: null, match: 'any', pick: 'newest', max: 1 },
    about: "Steam: Valve's announcements for app 1422450 (patches and big updates)" },

  // ---- popular games with a ready source
  { id: 'minecraft', name: 'Minecraft: Java Edition', kind: 'minecraft', color: 0x62b246, cfg: { channel: 'release' },
    about: "Mojang's official launcher version manifest (new releases)" },
  { id: 'minecraft-snapshots', name: 'Minecraft snapshots', kind: 'minecraft', color: 0x8b6a3e, cfg: { channel: 'snapshot' },
    about: "Mojang's official launcher version manifest (snapshots, pre-releases, release candidates)" },
  { id: 'roblox', name: 'Roblox', kind: 'roblox', color: 0xe2231a, cfg: {},
    about: "Roblox's public client-version endpoint (Windows client builds)" },
  { id: 'lol', name: 'League of Legends', kind: 'lol', color: 0xc89b3c, cfg: {},
    about: "Riot's Data Dragon version list (a new patch; also Teamfight Tactics)" },
  { id: 'dota2', name: 'Dota 2', kind: 'steam', color: 0xa72714, cfg: steam(570, { title: 'gameplay (patch|update)' }), about: ann(570) + ', patches only' },
  { id: 'tf2', name: 'Team Fortress 2', kind: 'steam', color: 0xcf6a32, cfg: steam(440, { title: 'update released' }), about: ann(440) + ', updates only' },
  { id: 'rust', name: 'Rust', kind: 'steam', color: 0xce422b, cfg: steam(252490, { tag: false, match: 'any' }), about: ann(252490) + ' (every post: Rust names its monthly updates)' },
  { id: 'pubg', name: 'PUBG: Battlegrounds', kind: 'steam', color: 0xf2a900, cfg: steam(578080, { tag: false, title: 'patch notes' }), about: ann(578080) + ', patch notes only' },
  { id: 'apex', name: 'Apex Legends', kind: 'steam', color: 0xda292a, cfg: steam(1172470, { tag: false, title: 'latest update|patch notes' }), about: ann(1172470) + ', updates and patch notes' },
  { id: 'r6', name: 'Rainbow Six Siege', kind: 'steam', color: 0x4a90d9, cfg: steam(359550, { tag: false, title: 'patch notes' }), about: ann(359550) + ', patch notes only' },
  { id: 'marvel-rivals', name: 'Marvel Rivals', kind: 'steam', color: 0xe4002b, cfg: steam(2767030, { tag: false, title: 'patch notes' }), about: ann(2767030) + ', patch notes only' },
  { id: 'the-finals', name: 'THE FINALS', kind: 'steam', color: 0xd31f3c, cfg: steam(2073850, { tag: false, title: '^update \\d' }), about: ann(2073850) + ', "Update x.y" posts' },
  { id: 'dbd', name: 'Dead by Daylight', kind: 'steam', color: 0x8b0000, cfg: steam(381210, { title: 'patch' }), about: ann(381210) + ', patches only' },
  { id: 'valheim', name: 'Valheim', kind: 'steam', color: 0x3f6d8e, cfg: steam(892970, { title: 'patch|hotfix' }), about: ann(892970) + ', patches and hotfixes' },
  { id: 'rocket-league', name: 'Rocket League', kind: 'steam', color: 0x0078f2, cfg: steam(252950, { title: 'patch notes' }), about: ann(252950) + ', patch notes only' },
  { id: 'bg3', name: "Baldur's Gate 3", kind: 'steam', color: 0x9b2d30, cfg: steam(1086940, { title: 'hotfix|patch' }), about: ann(1086940) + ', patches and hotfixes' },
  { id: 'helldivers2', name: 'Helldivers 2', kind: 'steam', color: 0xffe710, cfg: steam(553850, { title: 'patch|hotfix' }), about: ann(553850) + ', patches only' },
  { id: 'cod', name: 'Call of Duty', kind: 'steam', color: 0x5e8c31, cfg: steam(1938090, { title: 'patch notes' }), about: ann(1938090) + ', patch notes only' },
  { id: 'palworld', name: 'Palworld', kind: 'steam', color: 0x41b6e6, cfg: steam(1623730, { title: 'patch notes|hotfix' }), about: ann(1623730) + ', patches only' },
  { id: 'terraria', name: 'Terraria', kind: 'steam', color: 0x5aa83d, cfg: steam(105600, { tag: false, title: '\\b\\d+\\.\\d+\\.\\d+' }), about: ann(105600) + ', version posts (1.4.x)' },
  { id: 'hunt', name: 'Hunt: Showdown 1896', kind: 'steam', color: 0xa0522d, cfg: steam(594650, { title: 'patch notes|hotfix|update \\d' }), about: ann(594650) + ', patches only' },
];

export const BY_ID = new Map(CATALOG.map((g) => [g.id, g]));
export const BY_APPID = new Map(CATALOG.filter((g) => g.kind === 'steam').map((g) => [Number(g.cfg.appid), g]));
export const BUILTIN = CATALOG.filter((g) => g.builtin).map((g) => g.id);

// ---- the games' pictures (05/12). Every catalogue game has a copy of its official icon (public/icons/<id>.png,
// 128 px, also the thumbnail of its Discord messages) and of its official artwork (public/art/<id>.webp, 460x215).
// Sources: Steam's own store images for Steam games; the games' official sites for the others (see README: Credits).
// A Steam game added later gets Steam's store image: straight from Steam in Discord, through /api/img/steam/<appid>
// on the website (the site only loads its own files).
export const ICON = (id) => (BY_ID.has(id) ? `/icons/${id}.png` : null);
export const ART = (id) => (BY_ID.has(id) ? `/art/${id}.webp` : null);
export const steamArtUrl = (appid) => `https://shared.steamstatic.com/store_item_assets/steam/apps/${Number(appid)}/header.jpg`;

// a short line: where a game's updates come from
const SOURCE_LINE = { fortnite: "Epic's live version + client builds", valorant: 'VALORANT client version', minecraft: "Mojang's launcher", roblox: 'Roblox client builds', lol: "Riot's Data Dragon", rss: 'RSS / Atom feed' };
export function sourceLine(kind, cfg = {}) {
  if (kind === 'steam') return cfg.match === 'any' ? 'Steam: official news' : 'Steam: patch notes';
  return SOURCE_LINE[kind] || kind;
}
