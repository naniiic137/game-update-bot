// A small Discord REST client. Each call is one subrequest (counted on `calls`). Rate limits come from Discord's
// answers: a 429 waits `retry_after` once when it is short (≤ 1.5 s), otherwise the caller gets `retryAfter` (ms)
// and tries again in a later run (or waits it out with patient() below). `remaining: 0` on an answer tells the caller
// that route is spent for now (`resetAfter` = ms until it opens again).
// opts (4th argument): { reason } = the X-Audit-Log-Reason header (what the server's audit log shows).
import { sleep } from './util.js';

export const API = 'https://discord.com/api/v10';
export const UA = 'DiscordBot (https://github.com/naniiic137/game-update-bot, 4.0)';

// → (method, path, body?, opts?) → { ok, status, data, code, retryAfter, resetAfter, global, remaining }
export function makeDiscord(env, { wait = sleep } = {}) {
  const send = async (method, path, body, opts, retried) => {
    call.calls++;
    let r;
    try {
      r = await globalThis.fetch(API + path, {
        method,
        headers: {
          authorization: 'Bot ' + env.DISCORD_TOKEN, 'user-agent': UA,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(opts?.reason ? { 'x-audit-log-reason': encodeURIComponent(String(opts.reason).slice(0, 300)) } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      return { ok: false, status: 0, data: null, code: 0, network: true };
    }
    let data = null;
    if (r.status !== 204) { try { data = await r.json(); } catch { data = null; } }
    const remaining = r.headers.get('x-ratelimit-remaining'), reset = Number(r.headers.get('x-ratelimit-reset-after'));
    const out = { ok: r.ok, status: r.status, data, code: data?.code || 0, remaining: remaining == null ? null : Number(remaining) };
    if (Number.isFinite(reset) && reset > 0) out.resetAfter = Math.ceil(reset * 1000);
    if (r.status === 429) {
      const after = Math.ceil(1000 * Number(data?.retry_after ?? r.headers.get('retry-after') ?? 1));
      out.retryAfter = Number.isFinite(after) && after > 0 ? after : 1000;
      out.global = !!data?.global || r.headers.get('x-ratelimit-global') === 'true';
      if (!retried && out.retryAfter <= 1500) { await wait(out.retryAfter); return send(method, path, body, opts, true); }
    }
    return out;
  };
  const call = (method, path, body, opts) => send(method, path, body, opts, false);
  call.calls = 0;
  return call;
}

// A call that must not be dropped (a member's roles, a reaction list): a 429 is waited out for as long as Discord
// says (retry_after, or the bucket's reset when that is longer) and the same call is tried again, several times; a
// network error or a 5xx is tried again after a short wait. `budget` = { left: ms } is shared by every call of one
// change (about 60 s in all): once it is spent, Discord's last answer is returned and the caller keeps the member on
// its "to fix" list (src/panel.js), so nothing is ever silently dropped.
export const PATIENCE = 60000;
export async function patient(dc, method, path, body, { reason = null, nap = sleep, budget = { left: PATIENCE }, tries = 8 } = {}) {
  for (let n = 1; ; n++) {
    const r = await dc(method, path, body, reason ? { reason } : undefined);
    if (r.status !== 429 && !r.network && !(r.status >= 500)) return r;
    const ms = r.status === 429 ? Math.max(r.retryAfter || 1000, r.remaining === 0 ? r.resetAfter || 0 : 0) : 1000 * n;
    if (n >= tries || ms > budget.left) return r;
    budget.left -= ms;
    await nap(ms);
  }
}

// the answer to an interaction that was deferred (type 5): edit it once the work is done
export const editOriginal = (dc, env, token, data) => dc('PATCH', `/webhooks/${env.APP_ID}/${token}/messages/@original`, data);

// what a refused post means
export const GONE_CHANNEL = 10003, UNKNOWN_GUILD = 10004, MISSING_ACCESS = 50001, MISSING_PERMS = 50013, CANNOT_DM = 50007, UNKNOWN_USER = 10013;
export const UNKNOWN_MEMBER = 10007, UNKNOWN_MESSAGE = 10008, UNKNOWN_ROLE = 10011, UNKNOWN_EMOJI = 10014;
export function explain(res) {
  if (res.network) return 'Discord could not be reached';
  if (res.code === GONE_CHANNEL) return 'the channel was deleted';
  if (res.code === MISSING_ACCESS) return "the bot can't see that channel (View Channel)";
  if (res.code === MISSING_PERMS) return 'the bot is missing a permission there (Send Messages / Embed Links)';
  if (res.code === CANNOT_DM) return 'Discord refused the DM (DMs closed, or no server shared with the bot)';
  if (res.status === 429) return 'Discord asked to slow down';
  return `Discord answered ${res.status}${res.data?.message ? ': ' + String(res.data.message).slice(0, 120) : ''}`;
}
