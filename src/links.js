// Magic links for the website: no Discord sign-in. /updates web (Manage Server) gives a link for ONE server,
// /updates dm a link for ONE person. A link is signed with HMAC-SHA256 (secret LINK_SECRET), carries who it is for
// and when it runs out (LINK_MINUTES), and a generation number: /updates web revoke:true raises the server's number,
// so every older link for that server stops working at once.
//   token = "v1." + base64url(JSON payload) + "." + base64url(HMAC(secret, "v1." + payload))
//   payload = { k: "g" (server) | "u" (person), id: the server or person, by: who asked, gen, exp: seconds, n: random }
// The page keeps the token in the address's #fragment, which browsers never send to a server or in a Referer.
export const LINK_MINUTES = 30;
const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const keys = new Map();
async function key(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('LINK_SECRET is missing or shorter than 32 characters');
  if (!keys.has(secret)) keys.set(secret, await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  return keys.get(secret);
}

export async function makeLink(secret, { kind, id, by = null, gen = 0 }, now = Date.now(), minutes = LINK_MINUTES) {
  if (!['g', 'u'].includes(kind) || !/^\d{15,25}$/.test(String(id))) throw new Error('bad link subject');
  const n = b64u(crypto.getRandomValues(new Uint8Array(9)));
  const body = 'v1.' + b64u(enc.encode(JSON.stringify({ k: kind, id: String(id), by: by ? String(by) : null, gen: Number(gen) || 0, exp: Math.floor(now / 1000) + minutes * 60, n })));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await key(secret), enc.encode(body)));
  return body + '.' + b64u(sig);
}

// → { ok: true, kind, id, by, gen, exp } | { ok: false, why: 'bad' | 'expired' }
export async function readLink(secret, token, now = Date.now()) {
  const t = String(token || '');
  const m = /^(v1\.[A-Za-z0-9_-]{10,600})\.([A-Za-z0-9_-]{43})$/.exec(t);
  if (!m) return { ok: false, why: 'bad' };
  let good = false;
  try { good = await crypto.subtle.verify('HMAC', await key(secret), unb64u(m[2]), enc.encode(m[1])); } catch { good = false; }
  if (!good) return { ok: false, why: 'bad' };
  let p; try { p = JSON.parse(new TextDecoder().decode(unb64u(m[1].slice(3)))); } catch { return { ok: false, why: 'bad' }; }
  if (!p || !['g', 'u'].includes(p.k) || !/^\d{15,25}$/.test(String(p.id)) || !Number.isFinite(p.exp)) return { ok: false, why: 'bad' };
  if (p.exp * 1000 <= now) return { ok: false, why: 'expired' };
  return { ok: true, kind: p.k, id: String(p.id), by: p.by || null, gen: Number(p.gen) || 0, exp: p.exp * 1000 };
}
