// PatchPing's ear (05/12, for the game picker): ONE always-on Durable Object (idFromName('gateway'), SQLite-backed,
// free plan) holding a connection to Discord's gateway, because reactions only arrive there. The same pattern as
// Setupcord's listener, with nothing else in it:
//   intents  GUILDS (servers, their roles and owners: who counts as staff) + GUILD_MESSAGE_REACTIONS. No privileged
//            intent, never message content.
//   heartbeats run on the object's one alarm; no answer to a heartbeat = a dead connection → resume.
//   the cron (every 5 minutes) pokes it (src/worker.js), so it comes back if it ever died.
//   resume after a drop (Discord's resume_gateway_url + session id + last sequence); a session Discord ended → identify
//   again; a close that means "stop" (bad token, bad intents...) stops it (tried again 6 hours later).
// It only looks at reactions on the game pickers (a Set lookup: any other reaction costs nothing), one member at a
// time (their changes in order), and every reaction call the bot makes goes through one line per channel (src/rq.js).
// 06/12: it also heals the picker: members whose roles or reactions don't match their saved picks yet ("to fix",
// src/panel.js) are tried again on its alarm and on the cron's poke, and once after this update every picker posted
// before it is repaired (the owner's drifted roles).
import { makeDiscord } from './discord.js';
import { ReactionQueue } from './rq.js';
import { panelConfig, onReaction, setPicks, syncReactions, healPass, repairPicker, HEAL_BATCH } from './panel.js';
import { PERMS } from './site.js';
import { sleep as realSleep } from './util.js';

export const INTENTS = { GUILDS: 1, GUILD_MESSAGE_REACTIONS: 1 << 10 };
export const GATEWAY_INTENTS = INTENTS.GUILDS | INTENTS.GUILD_MESSAGE_REACTIONS; // 1025
export const STOP = { 4004: 'Discord refused the bot token', 4010: 'invalid shard', 4011: 'sharding required', 4012: 'invalid API version', 4013: 'invalid intents', 4014: 'intents not allowed' };
const FRESH = [4003, 4007, 4009]; // the session is gone: identify again
const RETRY_STOPPED = 6 * 3600000;
const CFG_TTL = 60000; // a server's picker settings are read again after a minute (or at once when the Worker says so)
// the roles a reaction event carries were read when the member reacted: trusted only when that was clearly after
// PatchPing last wrote their roles (fast clicks: Discord's copy may not have the last change yet → asked again)
export const SNAPSHOT_MARGIN = 3000;
const HEAL_IDLE = 10 * 60000; // nothing to heal: look again after this (the cron's poke looks every 5 minutes anyway)
const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });

// a client WebSocket from a Worker: fetch with Upgrade, then accept
export async function openSocket(url) {
  const r = await fetch(url.replace(/^wss:/, 'https:'), { headers: { upgrade: 'websocket' } });
  if (!r.webSocket) throw new Error(`gateway answered ${r.status}`);
  r.webSocket.accept();
  return r.webSocket;
}

export class Gateway {
  constructor(state, env) {
    this.state = state; this.env = env;
    this.dc = makeDiscord(env);
    this.q = new ReactionQueue(this.dc);
    this.open = openSocket;
    this.now = () => Date.now();
    this.ws = null; this.ready = false; this.s = null; this.seq = null; this.acked = true; this.interval = 41250; this.lastBeat = 0; this.connecting = false;
    this.guilds = new Map(); // server → { owner, roles: Map(role → permissions) } (from GUILD_CREATE and the role events)
    this.pickers = null; // picker message → server (every posted picker; read from D1 when needed)
    this.cfgs = new Map(); // server → { at, cfg }
    this.members = new Map(); // "server:member" → the end of their line of changes
    this.work = new Set(); this.seen_t = {}; this.frames = 0; this.bad = 0; this.handled = 0;
    this.sleep = realSleep;
    this.touched = new Map(); // "server:member" → when PatchPing last wrote their roles
    this.healAt = 0; this.healing = null; this.repairing = null; this.repairedAll = false; this.healed = 0;
  }
  get io() { return { env: this.env, dc: this.dc, q: this.q, now: this.now, sleep: this.sleep, touch: (g, u) => this.touch(g, u) }; }
  touch(g, u) {
    const t = this.now();
    if (this.touched.size > 5000) for (const [k, at] of this.touched) if (t - at > 60000) this.touched.delete(k);
    this.touched.set(`${g}:${u}`, t);
  }
  later(at) { if (at != null) this.healAt = Math.min(this.healAt, at); }
  async load() {
    if (!this.s) { this.s = { sessionId: null, resumeUrl: null, seq: null, stopped: null, attempts: 0, ...((await this.state.storage.get('gw')) || {}) }; this.seq ??= this.s.seq; }
    return this.s;
  }
  save() { this.s.seq = this.seq; return this.state.storage.put('gw', { ...this.s }); }
  track(p) { const q = Promise.resolve(p).catch((e) => console.error('gateway', e?.stack || e?.message || e)).finally(() => this.work.delete(q)); this.work.add(q); return q; }
  // everything started so far is done (tests)
  async idle() { for (let n = 0; n < 500 && (this.work.size || this.q.lines.size); n++) { await Promise.all([...this.work]); await this.q.idle(); } }
  status() { return { connected: !!this.ws && this.ready, stopped: this.s?.stopped || null, guilds: this.guilds.size, pickers: this.pickers?.size ?? null, since: this.s?.readyAt || null, frames: this.frames, bad: this.bad, handled: this.handled, healed: this.healed, events: this.seen_t }; }

  // ---- the heal pass (src/panel.js healPass): members marked "to fix" whose turn it is, a few at a time, each in
  // their own line. Runs on the alarm when one is due, and on every cron poke.
  heal() {
    if (this.healing) return this.healing;
    this.healing = (async () => {
      try {
        const r = await healPass(this.io, { config: (g) => this.config(g), line: (k, fn) => this.inLine(k, fn) });
        this.healed += r.healed;
        this.healAt = r.tried >= HEAL_BATCH ? this.now() : r.next ?? this.now() + HEAL_IDLE;
        return r;
      } finally { this.healing = null; }
    })();
    return this.healing;
  }
  // members were just marked: a pass that starts after that (one already running may have missed them)
  async healSoon() { this.healAt = 0; if (this.healing) await this.healing.catch(() => {}); return this.heal(); }
  // once after the 06/12 update: every picker posted before it is repaired (panels.repaired_at), picks decided from
  // the roles members hold where the saved picks drifted (src/panel.js derivePicks)
  autoRepair() {
    if (this.repairedAll || this.repairing) return this.repairing;
    this.repairing = (async () => {
      try {
        const rows = (await this.env.DB.prepare('SELECT guild_id FROM panels WHERE message_id IS NOT NULL AND repaired_at IS NULL LIMIT 5').all()).results || [];
        let queued = 0, waiting = 0;
        for (const { guild_id: g } of rows) {
          const r = await repairPicker(this.io, await panelConfig(this.env, g), { derive: true });
          if (r.ok || r.status === 403 || r.status === 404) await this.env.DB.prepare('UPDATE panels SET repaired_at = ?2 WHERE guild_id = ?1').bind(g, this.now()).run();
          else waiting++; // Discord didn't answer in time: the next poke tries again
          if (r.ok) queued += r.queued; else console.error('picker repair', g, r.error);
        }
        if (rows.length < 5 && !waiting) this.repairedAll = true;
        if (queued) await this.healSoon();
        return { servers: rows.length, queued };
      } finally { this.repairing = null; }
    })();
    return this.repairing;
  }

  // ---- asked by the Worker: /poke (the cron), /status (/health), /panel?g= (a picker was posted or changed: forget
  // its settings, sync the bot's reactions), /forget?g=, /picks (staff changed a member's picks), /repair?g= (an admin
  // asked for "Repair picker roles")
  async fetch(request) {
    await this.load();
    const url = new URL(request.url), path = url.pathname, g = url.searchParams.get('g');
    if (path === '/poke') {
      if (this.ws && this.now() - this.lastBeat > this.interval * 2) await this.state.storage.setAlarm(this.now()); // the heartbeat chain stopped: restart it
      await this.ensure();
      this.pickers = null; // read again on the next reaction (a picker deleted or moved by hand)
      this.track(this.autoRepair());
      this.track(this.heal());
    }
    if (path === '/repair' && request.method === 'POST' && /^\d{15,25}$/.test(g || '')) {
      this.cfgs.delete(g);
      const r = await repairPicker(this.io, await this.config(g));
      if (!r.ok) return json(r, r.status === 404 ? 404 : 200);
      this.track(this.healSoon()); // in the background, a few members at a time (the alarm goes on with the rest)
      return json({ ...r, background: true });
    }
    if ((path === '/panel' || path === '/forget') && /^\d{15,25}$/.test(g || '')) {
      this.cfgs.delete(g);
      await this.loadPickers(true);
      if (path === '/panel') { const r = await syncReactions(this.io, await this.config(g)); await this.q.idle(); return json(r); }
      return json({ ok: true });
    }
    if (path === '/picks' && request.method === 'POST') {
      const b = await request.json().catch(() => ({}));
      if (!/^\d{15,25}$/.test(b.g || '') || !/^\d{15,25}$/.test(b.u || '') || !Array.isArray(b.picks)) return json({ ok: false, error: 'bad request' }, 400);
      this.cfgs.delete(b.g);
      // the Worker waits for this answer (a deferred interaction has 30 s): at most 20 s for Discord, the rest is healed
      const r = await this.inLine(`${b.g}:${b.u}`, async () => setPicks({ ...this.io, cap: 20000 }, await this.config(b.g), b.u, b.picks.map(String), { by: b.by || null, name: b.name || null }));
      this.later(r?.heal);
      await this.q.idle();
      return json(r);
    }
    return json(this.status());
  }

  async ensure() {
    if (this.ws || this.connecting) return;
    if (this.s.stopped) { if (this.now() - this.s.stopped.at < RETRY_STOPPED) return; this.s.stopped = null; }
    await this.connect();
  }
  async connect() {
    this.connecting = true;
    try {
      let url = this.s.sessionId && this.seq != null ? this.s.resumeUrl : null;
      if (!url) {
        const gw = await this.dc('GET', '/gateway/bot');
        if (gw.status === 401) return await this.stop(4004);
        if (!gw.ok) return await this.retry();
        const lim = gw.data?.session_start_limit;
        if (lim && lim.remaining < 1) { await this.state.storage.setAlarm(this.now() + (lim.reset_after || 60000)); return; }
        url = gw.data?.url || 'wss://gateway.discord.gg';
      }
      const ws = await this.open(`${String(url).replace(/\/+$/, '')}/?v=10&encoding=json`);
      this.ws = ws; this.ready = false; this.acked = true;
      const gone = (code) => { if (this.ws !== ws) return; this.ws = null; this.ready = false; this.track(this.closed(code)); };
      ws.addEventListener('message', (e) => { if (this.ws === ws) this.onMessage(e.data); });
      ws.addEventListener('close', (e) => gone(e.code));
      ws.addEventListener('error', () => gone(1006));
    } catch {
      await this.retry();
    } finally { this.connecting = false; }
  }
  async retry() {
    const ms = Math.min(60000, 1000 * 2 ** (this.s.attempts || 0)) + Math.floor(Math.random() * 1000);
    this.s.attempts = (this.s.attempts || 0) + 1;
    await this.save();
    await this.state.storage.setAlarm(this.now() + ms);
  }
  async stop(code) {
    this.drop(1000);
    this.s.stopped = { code, reason: STOP[code] || 'stopped', at: this.now() };
    await this.save();
    await this.state.storage.deleteAlarm();
    console.error('gateway stopped', code, STOP[code] || '');
  }
  drop(code) { const ws = this.ws; this.ws = null; this.ready = false; try { ws?.close(code, 'reconnecting'); } catch { /* already closed */ } }
  send(op, d) { try { this.ws?.send(JSON.stringify({ op, d })); } catch { /* the close event follows */ } }
  beat() { this.send(1, this.seq ?? null); this.acked = false; this.lastBeat = this.now(); }
  async reconnect(resume, wait = 0) {
    this.drop(resume ? 4000 : 1000); // 1000 ends the session; any other code keeps it resumable
    if (!resume) { this.s.sessionId = null; this.seq = null; }
    await this.save();
    if (wait) await this.state.storage.setAlarm(this.now() + wait); else await this.connect();
  }
  async closed(code) {
    if (STOP[code]) return this.stop(code);
    if (FRESH.includes(code)) { this.s.sessionId = null; this.seq = null; }
    await this.retry();
  }
  async alarm() {
    await this.load();
    if (this.now() >= this.healAt) this.track(this.heal());
    if (!this.ws) return this.ensure();
    if (!this.acked) return this.reconnect(true); // no answer to the last heartbeat: a dead connection
    this.beat();
    if (this.seq !== this.s.seq) await this.save();
    await this.state.storage.setAlarm(this.now() + this.interval);
  }

  onMessage(raw) {
    this.frames++;
    let p; try { p = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch { this.bad++; return; }
    if (p.t) this.seen_t[p.t] = (this.seen_t[p.t] || 0) + 1;
    if (p.s != null) this.seq = p.s;
    if (p.op === 10) return this.track(this.hello(p.d));
    if (p.op === 11) { this.acked = true; return; }
    if (p.op === 1) return this.beat();
    if (p.op === 7) return this.track(this.reconnect(true));
    if (p.op === 9) return this.track(this.reconnect(!!p.d, 1000 + Math.floor(Math.random() * 4000)));
    if (p.op !== 0) return;
    this.track(this.dispatch(p.t, p.d || {}));
  }
  async hello(d) {
    this.interval = d?.heartbeat_interval || 41250;
    // resume only while this object still knows its servers (who is staff); after a restart (a deploy) identify again
    if (this.s.sessionId && this.seq != null && this.guilds.size) this.send(6, { token: this.env.DISCORD_TOKEN, session_id: this.s.sessionId, seq: this.seq });
    else { this.s.sessionId = null; this.seq = null; this.send(2, { token: this.env.DISCORD_TOKEN, intents: GATEWAY_INTENTS, properties: { os: 'cloudflare', browser: 'patchping', device: 'patchping' } }); }
    this.lastBeat = this.now();
    await this.state.storage.setAlarm(this.now() + Math.floor(this.interval * Math.random())); // the first heartbeat, jittered
  }

  async dispatch(t, d) {
    switch (t) {
      case 'READY': this.ready = true; Object.assign(this.s, { sessionId: d.session_id, resumeUrl: d.resume_gateway_url, attempts: 0, stopped: null, readyAt: this.now() }); return this.save();
      case 'RESUMED': this.ready = true; this.s.attempts = 0; return this.save();
      case 'GUILD_CREATE': case 'GUILD_UPDATE':
        if (d.id) this.guilds.set(d.id, { owner: d.owner_id || null, roles: new Map((d.roles || []).map((r) => [r.id, BigInt(r.permissions || '0')])) });
        // round 2: PatchPing is in this server, so a server it left (or was removed from) within the last 30 days
        // gets its kept settings back (src/server.js leaveServer)
        if (t === 'GUILD_CREATE' && d.id && !d.unavailable) {
          try { await this.env.DB.prepare('UPDATE guilds SET removed_at = NULL, left_by = NULL, fail_streak = 0 WHERE id = ?1 AND removed_at IS NOT NULL').bind(d.id).run(); } catch (e) { console.error('restore a server', e?.message || e); }
        }
        return null;
      case 'GUILD_DELETE': if (!d.unavailable) { this.guilds.delete(d.id); this.cfgs.delete(d.id); } return null;
      case 'GUILD_ROLE_CREATE': case 'GUILD_ROLE_UPDATE': this.guilds.get(d.guild_id)?.roles.set(d.role?.id, BigInt(d.role?.permissions || '0')); this.cfgs.delete(d.guild_id); return null;
      case 'GUILD_ROLE_DELETE': this.guilds.get(d.guild_id)?.roles.delete(d.role_id); this.cfgs.delete(d.guild_id); return null;
      case 'CHANNEL_DELETE': // the picker's channel was deleted: forget the picker there
        if (d.guild_id && (await this.loadPickers()) && [...this.pickers.values()].includes(d.guild_id)) {
          await this.env.DB.prepare('UPDATE panels SET message_id = NULL WHERE guild_id = ?1 AND channel_id = ?2').bind(d.guild_id, d.id).run();
          this.cfgs.delete(d.guild_id); await this.loadPickers(true);
        }
        return null;
      case 'MESSAGE_REACTION_ADD': case 'MESSAGE_REACTION_REMOVE': return this.reaction(t === 'MESSAGE_REACTION_ADD', d);
      case 'MESSAGE_REACTION_REMOVE_ALL': case 'MESSAGE_REACTION_REMOVE_EMOJI': { // someone cleared the picker's reactions: the bot's come back
        const g = d.guild_id && (await this.loadPickers()).get(d.message_id);
        if (g) await syncReactions(this.io, await this.config(g));
        return null;
      }
      default: return null;
    }
  }

  async loadPickers(fresh = false) {
    if (this.pickers && !fresh) return this.pickers;
    const rows = (await this.env.DB.prepare('SELECT guild_id, message_id FROM panels WHERE message_id IS NOT NULL').all()).results || [];
    this.pickers = new Map(rows.map((r) => [r.message_id, r.guild_id]));
    return this.pickers;
  }
  async config(g) {
    const hit = this.cfgs.get(g);
    if (hit && this.now() - hit.at < CFG_TTL) return hit.cfg;
    const cfg = await panelConfig(this.env, g);
    this.cfgs.set(g, { at: this.now(), cfg });
    return cfg;
  }
  // staff = the server's owner, Manage Server or Administrator, or the picker's staff role
  isStaff(g, member, cfg) {
    const roles = member?.roles || [];
    if (cfg.staffRole && roles.includes(cfg.staffRole)) return true;
    const info = this.guilds.get(g);
    if (!info) return false;
    if (info.owner && info.owner === member?.user?.id) return true;
    let p = info.roles.get(g) || 0n;
    for (const r of roles) p |= info.roles.get(r) || 0n;
    return (p & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n;
  }
  // one member's changes one after the other (fast clicks never cross)
  inLine(key, fn) {
    const prev = this.members.get(key) || Promise.resolve();
    const p = prev.then(fn, fn);
    const end = p.then(() => {}, () => {});
    this.members.set(key, end);
    end.then(() => { if (this.members.get(key) === end) this.members.delete(key); });
    return p;
  }
  async reaction(add, d) {
    if (!d.guild_id || !d.message_id || !d.user_id) return null;
    if (d.user_id === this.env.APP_ID) return null; // its own reactions: never acted on (no loop)
    if (!(await this.loadPickers()).has(d.message_id)) return null; // not a picker: nothing to do
    const g = this.pickers.get(d.message_id), key = `${g}:${d.user_id}`, at = this.now();
    return this.inLine(key, async () => {
      const cfg = await this.config(g);
      const u = d.member?.user;
      const t = this.touched.get(key);
      const roles = add && Array.isArray(d.member?.roles) && (t == null || t < at - SNAPSHOT_MARGIN) ? d.member.roles : null;
      const r = await onReaction(this.io, cfg, { add, channel: d.channel_id, message: d.message_id, user: d.user_id, emoji: d.emoji || {}, bot: !!u?.bot, name: d.member?.nick || u?.global_name || u?.username || null, staff: add ? this.isStaff(g, d.member, cfg) : false, roles });
      this.later(r?.heal);
      this.handled++;
      return r;
    });
  }
}

// for the Worker: poke (the cron) or ask (/health) the one Gateway object
export async function gatewayStatus(env, { poke = false } = {}) {
  if (!env.GATEWAY) return null;
  try { const r = await env.GATEWAY.get(env.GATEWAY.idFromName('gateway')).fetch(`https://gateway/${poke ? 'poke' : 'status'}`); return await r.json(); }
  catch { return { connected: false, error: 'unreachable' }; }
}
