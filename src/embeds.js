// The Discord messages. Fortnite, VALORANT, CS2 and Deadlock look exactly like check_update.py's embeds.
import { clip, safe, httpUrl, parse } from './util.js';
import { BY_ID, ICON, steamArtUrl } from './catalog.js';

const iso = (at) => new Date(at).toISOString();
const linkText = (s) => clip(String(s || '').replace(/[[\]]/g, (c) => (c === '[' ? '(' : ')')).replace(/@(everyone|here)/g, '@​$1'), 200);
const lk = (u) => String(u).replace(/\)/g, '%29').replace(/ /g, '%20');

export function fortniteEmbed(info, at) {
  const fields = [
    { name: 'Release', value: String(info.release), inline: true },
    { name: 'Build (CL)', value: String(info.cl ?? '?'), inline: true },
  ];
  if (info.motd_title) {
    const body = String(info.motd_body || '');
    let trimmed = body.slice(0, 250);
    if (body.length > 250) trimmed += '...';
    fields.push({ name: '\u{1f4f0} What\'s New', value: clip(`**${info.motd_title}**\n${trimmed}`, 1024), inline: false });
  }
  fields.push({ name: '\u{1f4d6} Patch Notes', value: '[View on Fortnite News](https://www.fortnite.com/news)', inline: false });
  const hotfix = info.kind === 'hotfix';
  return {
    title: hotfix ? '\u{1f527} Fortnite Hotfix Detected!' : '\u{1f680} Fortnite Update Detected!',
    description: hotfix ? 'A new Fortnite hotfix patch is available for download!' : `Fortnite ${info.release} is out and ready to download!`,
    color: 0x00bfff, fields,
    footer: { text: 'Download size varies — check the Epic Games Launcher' },
    timestamp: iso(at),
  };
}

export function valorantEmbed(info, at) {
  const fields = [
    { name: 'Version', value: String(info.release), inline: true },
    { name: 'Build', value: String(info.version), inline: true },
  ];
  if (info.build_date && info.build_date !== '?') fields.push({ name: 'Build Date', value: String(info.build_date), inline: true });
  fields.push({ name: '\u{1f4d6} Patch Notes', value: '[View on VALORANT News](https://playvalorant.com/en-us/news/)', inline: false });
  return {
    title: '\u{1f680} VALORANT Update Detected!', description: 'A new VALORANT update is available for download!',
    color: 0xfd4556, fields, footer: { text: 'Check the Riot Client for the update' }, timestamp: iso(at),
  };
}

export function cs2Embed(info, at) {
  const title = info.title || 'CS2 Update', url = info.url || '';
  const fields = url
    ? [{ name: '\u{1f4f0} Patch Notes', value: `[${linkText(title)}](${lk(url)})`, inline: false }]
    : [{ name: '\u{1f4d6} Patch Notes', value: '[View on Steam](https://store.steampowered.com/news/app/730)', inline: false }];
  return {
    title: '\u{1f680} CS2 Update Detected!', description: 'A new Counter-Strike 2 update is available!',
    color: 0xde9b35, fields, footer: { text: 'Steam will auto-update the game' }, timestamp: iso(at),
  };
}

export function deadlockEmbed(info, at) {
  const title = info.title || 'Deadlock Update';
  const url = info.url || 'https://store.steampowered.com/news/app/1422450';
  const isPatch = info.patchnotes || title.toLowerCase().includes('update');
  return {
    title: isPatch ? '\u{1f680} Deadlock Update Detected!' : '\u{1f4e2} Deadlock News from Valve',
    description: isPatch ? 'A new Deadlock update is out! Steam will download it automatically.' : 'Valve posted a new Deadlock announcement.',
    color: 0xc8a165,
    fields: [{ name: isPatch ? '\u{1f4f0} Patch Notes' : '\u{1f4f0} Announcement', value: `[${linkText(title)}](${lk(url)})`, inline: false }],
    footer: { text: 'Deadlock is in early access on Steam' }, timestamp: iso(at),
  };
}

// ---- every other game
function steamEmbed(src, info, at) {
  const name = safe(src.name), title = info.title || `${src.name} news`;
  const url = httpUrl(info.url) || `https://store.steampowered.com/news/app/${Number(src.cfg.appid)}`;
  const isPatch = info.patchnotes || /\b(update|patch|hotfix|release notes|bug ?fix)/i.test(title);
  return {
    title: clip(isPatch ? `\u{1f680} ${src.name} Update Detected!` : `\u{1f4e2} ${src.name} News`, 256),
    description: isPatch ? `A new ${name} update is out!` : `New announcement from the ${name} developers.`,
    color: src.color ?? 0x66c0f4,
    fields: [{ name: isPatch ? '\u{1f4f0} Patch Notes' : '\u{1f4f0} Announcement', value: `[${linkText(title)}](${lk(url)})`, inline: false }],
    footer: { text: 'Steam will update the game automatically' }, timestamp: iso(at),
  };
}
function rssEmbed(src, info, at) {
  const url = httpUrl(info.url);
  const head = url ? `**[${linkText(info.title || 'New post')}](${lk(url)})**` : `**${safe(clip(info.title || 'New post', 200))}**`;
  return {
    title: clip(`\u{1f4f0} ${src.name}`, 256),
    description: clip(head + (info.text ? '\n' + safe(clip(info.text, 300)) : ''), 4000),
    color: src.color ?? 0xf26522, footer: { text: 'From the feed' }, timestamp: iso(at),
  };
}
function minecraftEmbed(src, info, at) {
  const snap = src.cfg.channel === 'snapshot';
  return {
    title: snap ? `\u{1f9ea} New Minecraft snapshot: ${info.version}` : `⛏️ Minecraft ${info.version} is out!`,
    description: snap ? 'A new Minecraft: Java Edition test build is out in the launcher.' : `Minecraft: Java Edition ${info.version} is out and ready to play!`,
    color: src.color ?? 0x62b246,
    fields: [
      { name: 'Version', value: String(info.version), inline: true },
      { name: 'Type', value: String(info.type || (snap ? 'snapshot' : 'release')), inline: true },
      { name: '\u{1f4d6} Changelog', value: '[Minecraft news](https://www.minecraft.net/en-us/articles)', inline: false },
    ],
    footer: { text: 'Update in the Minecraft Launcher' }, timestamp: iso(at),
  };
}
function robloxEmbed(src, info, at) {
  return {
    title: '\u{1f680} Roblox Update Detected!', description: 'A new Roblox client is rolling out.',
    color: src.color ?? 0xe2231a,
    fields: [{ name: 'Version', value: String(info.release || '?'), inline: true }, { name: 'Build', value: String(info.version), inline: true }],
    footer: { text: 'Roblox updates itself the next time you play' }, timestamp: iso(at),
  };
}
function lolEmbed(src, info, at) {
  return {
    title: `\u{1f680} League of Legends Patch ${info.patch}!`, description: `Patch ${info.patch} is live (also for Teamfight Tactics).`,
    color: src.color ?? 0xc89b3c,
    fields: [{ name: 'Version', value: String(info.version), inline: true }, { name: '\u{1f4d6} Patch Notes', value: '[Patch notes](https://www.leagueoflegends.com/en-us/news/tags/patch-notes/)', inline: false }],
    footer: { text: 'Update in the Riot Client' }, timestamp: iso(at),
  };
}

// The game's picture in its messages (05/12): a catalogue game shows its icon from the website
// (<site>/icons/<id>.png, a copy of the official icon); a Steam game added later shows Steam's own store image.
// Feeds have none. Without a site address (SITE_URL), catalogue games have no picture.
export function pictureOf(src, site = '') {
  const base = String(site || '').replace(/\/+$/, '');
  if (BY_ID.has(src.id)) return /^https?:\/\//.test(base) ? base + ICON(src.id) : null;
  const cfg = typeof src.cfg === 'object' && src.cfg ? src.cfg : parse(src.config, {});
  return src.kind === 'steam' && Number.isInteger(cfg.appid) ? steamArtUrl(cfg.appid) : null;
}

// src: a source row or catalogue entry ({ id, name, kind, cfg, color?, style? }); site: the website's address
export function buildEmbed(src, info, at = Date.now(), site = '') {
  const e = baseEmbed(src, info, at);
  const pic = pictureOf(src, site);
  return pic ? { ...e, thumbnail: { url: pic } } : e;
}
function baseEmbed(src, info, at) {
  const def = BY_ID.get(src.id) || {};
  const s = { ...def, ...src, cfg: typeof src.cfg === 'object' && src.cfg ? src.cfg : parse(src.config, def.cfg || {}) };
  const style = def.style || s.kind;
  if (style === 'fortnite') return fortniteEmbed(info, at);
  if (style === 'valorant') return valorantEmbed(info, at);
  if (style === 'cs2') return cs2Embed(info, at);
  if (style === 'deadlock') return deadlockEmbed(info, at);
  if (style === 'steam') return steamEmbed(s, info, at);
  if (style === 'rss') return rssEmbed(s, info, at);
  if (style === 'minecraft') return minecraftEmbed(s, info, at);
  if (style === 'roblox') return robloxEmbed(s, info, at);
  if (style === 'lol') return lolEmbed(s, info, at);
  return { title: clip(`\u{1f680} ${s.name} update`, 256), color: 0x5865f2, timestamp: iso(at) };
}

// a short line for lists (the website, /updates list)
export function titleOf(src, info) {
  if (info.title) return clip(info.title, 200);
  if (src.kind === 'fortnite') return info.kind === 'hotfix' ? `Hotfix for ${info.release} (CL ${info.cl})` : `Fortnite ${info.release}`;
  if (src.kind === 'valorant') return `VALORANT ${info.release}`;
  if (src.kind === 'lol') return `Patch ${info.patch}`;
  if (src.kind === 'roblox') return `Roblox ${info.release}`;
  return `${src.name} ${info.version || ''}`.trim();
}

// 06/12: update posts in a server that has a game picker tell newcomers about /games, at the end of the footer
export const PICK_HINT = 'Pick your games: /games';
export const withPickHint = (e) => ({ ...e, footer: { ...(e.footer || {}), text: clip(e.footer?.text ? `${e.footer.text} · ${PICK_HINT}` : PICK_HINT, 2048) } });

// /updates test and the website's Test button: the game's last known update (or a made-up one), marked as a test
const SAMPLES = {
  fortnite: { version: '43.10', release: '43.10', cl: '60000000', kind: 'update' },
  valorant: { version: '13.11.00.6022148', release: '13.11', build_date: '2026-11-24T00:44:09Z', kind: 'update' },
  steam: { title: 'Sample patch notes', url: '', patchnotes: true, kind: 'update' },
  rss: { title: 'Sample post', url: '', text: 'This is what a new post from this feed will look like.', kind: 'update' },
  minecraft: { version: '1.0', type: 'release', kind: 'update' },
  roblox: { version: 'version-0000000000000000', release: '0.000.0', kind: 'update' },
  lol: { version: '16.1.1', patch: '16.1', kind: 'update' },
};
export function testEmbed(src, at = Date.now(), site = '', where = 'here') {
  const state = parse(src.state, null);
  const info = state && state.version != null ? { ...SAMPLES[src.kind], ...state, kind: 'update' } : SAMPLES[src.kind] || { kind: 'update' };
  const e = buildEmbed(src, info, at, site);
  return { ...e, title: clip('\u{1f9ea} TEST · ' + (e.title || src.name), 256), footer: { text: `Test message: this is how update messages will look ${where}` } };
}
export const GENERIC_TEST = (at = Date.now()) => ({
  title: '\u{1f9ea} TEST · PatchPing', description: 'Update messages will be posted here. Pick games with `/updates games`.',
  color: 0x5865f2, footer: { text: 'Test message' }, timestamp: iso(at),
});
// a test DM (/updates test where:dm, the personal page's "Test my DMs")
export const DM_TEST_TEXT = '\u{1f9ea} **This is a test DM from PatchPing.** Nothing updated: this only checks that PatchPing can reach your DMs. Real updates for the games you follow in DMs look like the message below.\nDon\'t want DMs from PatchPing? Press **Stop these DMs** below (one tap, every server). Change your games with `/mysettings`.';
export const GENERIC_DM_TEST = (at = Date.now()) => ({
  title: '\u{1f9ea} TEST · PatchPing DMs work', description: 'Your DMs are open to PatchPing: game updates you follow with `/updates dm` will arrive here.',
  color: 0x5865f2, footer: { text: 'Test message' }, timestamp: iso(at),
});
