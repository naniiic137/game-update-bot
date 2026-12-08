// A whole pretend world for the tests (and scripts/dev.mjs): the Worker, a fresh D1 (all migrations), a pretend
// Discord, a pretend internet, a real Ed25519 key pair to sign interactions, and helpers.
import worker from '../../src/worker.js';
import { runCron } from '../../src/checker.js';
import { makeLink } from '../../src/links.js';
import { forgetMeta } from '../../src/api.js';
import { forgetMemberCache } from '../../src/api-web.js';
import { FakeD1 } from './fake-d1.js';
import { fakeDiscord, APP, G, OWNER, CH1 } from './fake-discord.js';
import { fakeNet } from './fake-net.js';
import { Gateway } from '../../src/gateway.js';

export * from './fake-discord.js';
export const SITE = 'https://gub.example';
export const MANAGE = String(0x20), NOTHING = '0', ADMIN = String(0x8);
const LOCAL_FETCH = globalThis.fetch; // only for this machine (127.0.0.1): scripts/dev.mjs and its check
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function world({ assets = null, signIn = false } = {}) {
  const db = new FakeD1().migrate();
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const publicKey = hex(await crypto.subtle.exportKey('raw', keys.publicKey));
  const discord = fakeDiscord(), net = fakeNet();
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (/^http:\/\/127\.0\.0\.1:\d+\//.test(u)) return LOCAL_FETCH(url, init);
    if (u.startsWith('https://discord.com/api/v10/')) {
      let body; if (init.body) { try { body = JSON.parse(init.body); } catch { body = String(init.body); } }
      return discord.handle(init.method || 'GET', u.slice('https://discord.com/api/v10'.length), body, new Headers(init.headers || {}));
    }
    return net.handle(u, init);
  };
  forgetMeta(); forgetMemberCache();
  const env = { DB: db, DISCORD_TOKEN: 'pretend-token', DISCORD_PUBLIC_KEY: publicKey, APP_ID: APP, LINK_SECRET: 'pretend-link-secret-for-tests-only-0123456789', SITE_URL: SITE, ...(assets ? { ASSETS: assets } : {}), ...(signIn ? { DISCORD_CLIENT_SECRET: 'pretend-client-secret' } : {}) };
  // the gateway listener (one Durable Object): a real Gateway with pretend storage and no socket until a test opens one
  const storage = { data: new Map(), alarm: null, async get(k) { return structuredClone(this.data.get(k)); }, async put(k, v) { this.data.set(k, structuredClone(v)); }, async setAlarm(t) { this.alarm = t; }, async deleteAlarm() { this.alarm = null; }, async getAlarm() { return this.alarm; } };
  const gateway = new Gateway({ storage }, env);
  gateway.q.gap = 0; gateway.q.sleep = async () => {};
  gateway.slept = []; gateway.sleep = async (ms) => { gateway.slept.push(ms); }; // a 429 waited out (src/discord.js patient): noted, not waited
  env.GATEWAY = { idFromName: (n) => n, get: () => ({ fetch: (u, init) => gateway.fetch(new Request(u, init)) }) };
  const waits = [];
  const ctx = { waitUntil: (p) => { waits.push(p); } };
  const settle = async () => { while (waits.length) await waits.shift(); };
  let tok = 0;

  // an interaction as Discord sends it
  const payload = ({ type = 2, sub, options = [], guild = G, user = OWNER, perms = MANAGE, channel = CH1, channelType = 0, resolved, custom_id, values, installed = true, appPerms = '268528720', message, roles = [] } = {}) => ({
    id: String(++tok), application_id: APP, type, token: 'itok' + tok, version: 1,
    ...(guild ? { guild_id: guild, member: { user: { id: user, username: 'u' + user.slice(-2) }, permissions: String(perms), roles } } : { user: { id: user, username: 'u' + user.slice(-2) } }),
    channel_id: channel, channel: { id: channel, type: guild ? channelType : 1 }, app_permissions: appPerms,
    authorizing_integration_owners: guild && installed ? { 0: guild } : { 1: user },
    ...(message ? { message } : {}),
    data: type === 3 ? { custom_id, component_type: 3, values } : { id: 'c1', name: 'updates', type: 1, options: [{ type: 1, name: sub, options }], ...(resolved ? { resolved } : {}) },
  });
  async function post(i, { timestamp = Math.floor(Date.now() / 1000), sign = true, badSig = false, raw = null } = {}) {
    const body = raw ?? JSON.stringify(i);
    const ts = String(timestamp);
    const sig = sign ? hex(await crypto.subtle.sign({ name: 'Ed25519' }, keys.privateKey, new TextEncoder().encode(ts + body))) : '';
    const headers = { 'content-type': 'application/json', 'x-signature-timestamp': ts, 'x-signature-ed25519': badSig ? sig.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) : sig };
    const r = await worker.fetch(new Request(SITE + '/interactions', { method: 'POST', headers, body }), env, ctx);
    await settle();
    const t = await r.text(); let json = null; try { json = JSON.parse(t); } catch { /* text */ }
    return { status: r.status, json, text: t };
  }
  const cmd = (sub, options = [], o = {}) => post(payload({ sub, options, ...o }));
  const select = (custom_id, values, o = {}) => post(payload({ type: 3, custom_id, values, ...o }));
  const auto = (sub, options, o = {}) => post(payload({ type: 4, sub, options, ...o }));
  const lastEdit = () => discord.edits[discord.edits.length - 1];

  async function api(path, { token = null, method = 'GET', body, headers = {} } = {}) {
    const r = await worker.fetch(new Request(SITE + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }), env, ctx);
    await settle();
    const t = await r.text(); let json = null; try { json = JSON.parse(t); } catch { /* text */ }
    return { status: r.status, json, text: t, headers: r.headers };
  }
  const link = (kind, id, { gen = 0, now = Date.now(), minutes } = {}) => makeLink(env.LINK_SECRET, { kind, id, by: OWNER, gen }, now, minutes);
  const cron = (now, opts = {}) => runCron(env, now, { purge: false, wait: async () => {}, ...opts });
  const rows = (sql, ...a) => db.rows(sql, ...a);

  return { env, db, discord, net, gateway, storage, ctx, settle, payload, post, cmd, select, auto, api, link, cron, rows, lastEdit, publicKey, keys };
}

// a server set up like the owner's today: channel CH1, the 4 built-in games on
export async function ownerServer(w) {
  await w.cmd('setup', []);
  await w.select('g:cat:0', ['fortnite', 'valorant', 'cs2', 'deadlock']);
}
export { G, OWNER, CH1, APP };
