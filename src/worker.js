// PatchPing: a Cloudflare Worker.
//   POST /interactions   Discord's interactions (signature checked), src/interactions.js
//   /api/*               the website's API, src/api.js
//   /auth/*              optional "Sign in with Discord" (src/auth.js; off until DISCORD_CLIENT_SECRET is set)
//   anything else        the website's files (public/, Workers static assets)
//   cron                 src/checker.js (reads the games, queues and sends the updates), and a poke for the listener
//   Gateway              the Durable Object holding the Discord gateway connection (reactions on the game picker), src/gateway.js
import { verifyDiscord } from './verify.js';
import { handleInteraction } from './interactions.js';
import { handleApi } from './api.js';
import { runCron } from './checker.js';
import { handleAuth } from './auth.js';
import { json } from './util.js';
import { Gateway, gatewayStatus } from './gateway.js';

export { Gateway };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/interactions') {
      if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
      const v = await verifyDiscord(request, env.DISCORD_PUBLIC_KEY);
      if (!v.ok) return new Response('Bad request signature', { status: 401 });
      let i; try { i = JSON.parse(v.body); } catch { return new Response('Bad JSON', { status: 400 }); }
      try {
        return json(await handleInteraction(env, i, ctx, url.origin));
      } catch (e) {
        console.error('interaction failed:', e?.stack || e);
        return json({ type: 4, data: { content: '❌ Something went wrong. Please try again.', flags: 64 } });
      }
    }
    if (url.pathname.startsWith('/api/')) {
      try { return await handleApi(request, env, ctx, url); } catch (e) { console.error('api failed:', e?.stack || e); return json({ error: 'Something went wrong. Please try again.' }, 500); }
    }
    if (url.pathname.startsWith('/auth/')) {
      try { return await handleAuth(request, env, url); } catch (e) { console.error('auth failed:', e?.stack || e); return Response.redirect(new URL('/servers?signin=failed', url).href, 302); }
    }
    if (url.pathname === '/health') return json({ ok: true, listener: await gatewayStatus(env) });
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(gatewayStatus(env, { poke: true }).catch((e) => console.error('listener poke', e?.message || e))); // the gateway listener comes back if it died
    ctx.waitUntil(runCron(env, event.scheduledTime || Date.now()).then((s) => console.log('cron:', JSON.stringify({ checked: s.checked.length, events: s.events.length, sent: s.sent, failed: s.failed, deferred: s.deferred, reads: s.reads, discord: s.discordCalls }))));
  },
};
