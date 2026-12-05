// A small Discord REST client. Each call is one subrequest (counted on `calls`). Rate limits come from Discord's
// answers: a 429 waits `retry_after` once when it is short (≤ 1.5 s), otherwise the caller gets `retryAfter` (ms)
// and tries again in a later run. `remaining: 0` on an answer tells the caller that route is spent for now.
import { sleep } from './util.js';

export const API = 'https://discord.com/api/v10';
export const UA = 'DiscordBot (https://github.com/naniiic137/game-update-bot, 4.0)';

// → (method, path, body?) → { ok, status, data, code, retryAfter, global, remaining }
export function makeDiscord(env, { wait = sleep } = {}) {
  const call = async (method, path, body, retried = false) => {
    call.calls++;
    let r;
    try {
      r = await globalThis.fetch(API + path, {
        method,
        headers: { authorization: 'Bot ' + env.DISCORD_TOKEN, 'user-agent': UA, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      return { ok: false, status: 0, data: null, code: 0, network: true };
    }
    let data = null;
    if (r.status !== 204) { try { data = await r.json(); } catch { data = null; } }
    const remaining = r.headers.get('x-ratelimit-remaining');
    const out = { ok: r.ok, status: r.status, data, code: data?.code || 0, remaining: remaining == null ? null : Number(remaining) };
    if (r.status === 429) {
      const after = Math.ceil(1000 * Number(data?.retry_after ?? r.headers.get('retry-after') ?? 1));
      out.retryAfter = Number.isFinite(after) && after > 0 ? after : 1000;
      out.global = !!data?.global || r.headers.get('x-ratelimit-global') === 'true';
      if (!retried && out.retryAfter <= 1500) { await wait(out.retryAfter); return call(method, path, body, true); }
    }
    return out;
  };
  call.calls = 0;
  return call;
}

// the answer to an interaction that was deferred (type 5): edit it once the work is done
export const editOriginal = (dc, env, token, data) => dc('PATCH', `/webhooks/${env.APP_ID}/${token}/messages/@original`, data);

// what a refused post means
export const GONE_CHANNEL = 10003, UNKNOWN_GUILD = 10004, MISSING_ACCESS = 50001, MISSING_PERMS = 50013, CANNOT_DM = 50007, UNKNOWN_USER = 10013;
export function explain(res) {
  if (res.network) return 'Discord could not be reached';
  if (res.code === GONE_CHANNEL) return 'the channel was deleted';
  if (res.code === MISSING_ACCESS) return "the bot can't see that channel (View Channel)";
  if (res.code === MISSING_PERMS) return 'the bot is missing a permission there (Send Messages / Embed Links)';
  if (res.code === CANNOT_DM) return 'Discord refused the DM (DMs closed, or no server shared with the bot)';
  if (res.status === 429) return 'Discord asked to slow down';
  return `Discord answered ${res.status}${res.data?.message ? ': ' + String(res.data.message).slice(0, 120) : ''}`;
}
