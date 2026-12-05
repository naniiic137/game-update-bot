// Small shared helpers (no dependencies).
export const ID = /^\d{15,25}$/;
export const MINUTE = 60000, HOUR = 3600000, DAY = 86400000;

export const parse = (s, d) => { try { const v = JSON.parse(s); return v ?? d; } catch { return d; } };
export const clip = (s, n) => { const v = String(s ?? ''); return v.length > n ? v.slice(0, n - 1).trimEnd() + '…' : v; };

export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

// Words that come from someone else (a feed title, a game name typed by a user): no Discord formatting tricks, no
// @everyone / @here, no masked links.
export const safe = (s) => String(s ?? '').replace(/[\\*_~`|[\]<>]/g, '\\$&').replace(/^([#>-])/gm, '\\$1').replace(/@(everyone|here)/g, '@\u200b$1');

// A link someone pasted: only plain public http(s) addresses (no user:pass@, no odd ports, no local or bare-IP hosts).
export function safeUrl(s) {
  let u; try { u = new URL(String(s || '').trim()); } catch { return ''; }
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || (u.port && !['80', '443'].includes(u.port))) return '';
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || /^(localhost|.*\.local|.*\.internal|.*\.localhost)$/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.startsWith('[')) return '';
  u.hash = '';
  return u.href.length <= 500 ? u.href : '';
}
// a link we put in a message ourselves (from a feed): http(s) only
export const httpUrl = (u) => (/^https?:\/\/[^\s<>]+$/i.test(String(u || '').trim()) && String(u).length <= 1000 ? String(u).trim() : '');

export async function sha256hex(s) {
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
