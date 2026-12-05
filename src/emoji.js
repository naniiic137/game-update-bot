// The game picker's reactions: a default emoji per catalogue game, a pool for games a server added, and the two
// fixed ones ("All games", "DM me"). Every default is from Emoji 12 or older, so Windows 10 browsers show them too.
// An emoji is kept as text: a Unicode emoji ("🦙") or a server's own emoji ("name:id", also accepted as "<:name:id>" /
// "<a:name:id>" as Discord shows it when copied).
export const DEFAULT_EMOJI = {
  fortnite: '🦙', valorant: '🎯', cs2: '💣', deadlock: '🎩', minecraft: '⛏️', 'minecraft-snapshots': '🧪', roblox: '🧱', lol: '⚔️',
  dota2: '🐉', tf2: '🔧', rust: '⚒️', pubg: '🍳', apex: '🔺', r6: '🛡️', 'marvel-rivals': '🦸', 'the-finals': '🏆', dbd: '🔪',
  valheim: '🪓', 'rocket-league': '🚗', bg3: '🐙', helldivers2: '🦅', cod: '🎖️', palworld: '🐾', terraria: '🌳', hunt: '🤠',
};
export const POOL = ['🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '🟫', '🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '🟤', '⚫', '⚪', '🔶', '🔷', '🔸', '🔹', '♦️', '♠️', '♣️', '♥️', '🎲'];
export const ALL_EMOJI = '⭐', DM_EMOJI = '📩';

const CUSTOM = [/^<(a)?:(\w{2,32}):(\d{15,25})>$/, /^(?:(a):)?(\w{2,32}):(\d{15,25})$/];
const UNICODE = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)$/u;

// text → { name, id, animated } | null (not an emoji)
export function parseEmoji(s) {
  const t = String(s ?? '').trim();
  if (!t || t.length > 64) return null;
  const m = CUSTOM[0].exec(t) || CUSTOM[1].exec(t);
  if (m) return { name: m[2], id: m[3], animated: !!m[1] };
  return UNICODE.test(t) ? { name: t, id: null, animated: false } : null;
}
// the stored form: "name:id" ("a:name:id" when animated) or the Unicode emoji
export const emojiText = (e) => (e.id ? `${e.animated ? 'a:' : ''}${e.name}:${e.id}` : e.name);
// how two reactions are compared: a server emoji by its id, a Unicode one without its variation selector
export const emojiKey = (e) => (e?.id ? String(e.id) : String(e?.name || '').replace(/\uFE0F/g, ''));
export const keyOf = (s) => { const e = parseEmoji(s); return e ? emojiKey(e) : null; };
// in a REST path (/reactions/<this>)
export const emojiPath = (s) => { const e = typeof s === 'string' ? parseEmoji(s) : s; return encodeURIComponent(e.id ? `${e.name || '_'}:${e.id}` : e.name); };
// in a message: <:name:id>, <a:name:id> or the emoji itself
export const emojiShow = (s) => { const e = parseEmoji(s); return !e ? '' : e.id ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : e.name; };
