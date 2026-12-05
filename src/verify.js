// Discord signs every interaction with Ed25519 (headers X-Signature-Ed25519 and X-Signature-Timestamp, over
// timestamp + body). A bad signature must get a 401: Discord sends some on purpose and drops the endpoint if they pass.
export const MAX_SKEW_S = 300; // a signed request is good for 5 minutes either way (an old one sent again is refused)
const hex = (s) => new Uint8Array((s.match(/.{2}/g) || []).map((b) => parseInt(b, 16)));
let cached = null;

export async function verifyDiscord(request, publicKey, now = Date.now()) {
  const sig = request.headers.get('x-signature-ed25519');
  const ts = request.headers.get('x-signature-timestamp');
  const body = await request.text();
  if (!sig || !ts || !/^[0-9a-f]{128}$/i.test(sig) || !/^[0-9a-f]{64}$/i.test(publicKey || '')) return { ok: false, body };
  if (!/^\d{1,12}$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > MAX_SKEW_S) return { ok: false, body, stale: true };
  if (!cached || cached.pk !== publicKey) cached = { pk: publicKey, key: await crypto.subtle.importKey('raw', hex(publicKey), { name: 'Ed25519' }, false, ['verify']) };
  let ok = false;
  try { ok = await crypto.subtle.verify({ name: 'Ed25519' }, cached.key, hex(sig), new TextEncoder().encode(ts + body)); } catch { ok = false; }
  return { ok, body };
}
