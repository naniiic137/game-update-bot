// The dashboard's "Game picker" section (/api/manage/panel*, /api/manage/picks, /api/manage/role/make). Same link as
// the rest of the dashboard (an admin's, for one server). See src/panel.js for how the picker works.
import { makeDiscord } from './discord.js';
import { DEFAULT_EMOJI, parseEmoji, emojiText, keyOf } from './emoji.js';
import { reinviteUrl } from './site.js';
import { serverGames } from './store.js';
import { gatewayStatus } from './gateway.js';
import {
  ALL, LOCK_GRACE, makeIo, panelConfig, savePanel, postPanel, refreshPanel, makeChannel, makeRoles, getPicks,
  setPicksSomewhere, repairSomewhere, repairText, missingOf, permNames, PICKER_NEEDS, PICKER_WANTS, pickerChannelFlow,
} from './panel.js';
import { json, ID, parse, MINUTE } from './util.js';

const isId = (s) => ID.test(String(s ?? ''));
const bad = (error, status = 400) => json({ error }, status);
const pickRow = (cfg, r, now = Date.now()) => ({
  id: r.user_id, name: r.name || null, picks: parse(r.picks, []), dm: !!r.dm, by: r.by_staff || null, at: r.updated_at,
  locked: cfg.lock && r.first_at != null && now - r.first_at >= LOCK_GRACE,
});

async function view(env, gid, m, games = null) {
  const list = games || (await serverGames(env, gid));
  const cfg = await panelConfig(env, gid, list);
  const c = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN picks LIKE '%\"*all\"%' THEN 1 ELSE 0 END), 0) AS a, COALESCE(SUM(dm), 0) AS d FROM panel_picks WHERE guild_id = ?1").bind(gid).first();
  const listener = await gatewayStatus(env);
  return {
    posted: !!cfg.message, channel: cfg.channel, message: cfg.message, updateChannel: cfg.updateChannel,
    lock: cfg.lock, button: cfg.button, dm: cfg.dmSetting, dmShown: cfg.dm, serverDmsOff: cfg.serverDmsOff, pingAll: cfg.pingAll, allRole: cfg.allRole, staffRole: cfg.staffRole, allEmoji: cfg.allEmoji, dmEmoji: cfg.dmEmoji,
    cap: cfg.cap, lockMinutes: LOCK_GRACE / MINUTE, madeChannel: cfg.madeChannel,
    // 06/12: its own channel (made by PatchPing), pinned or why not, and whether update posts share its channel
    pickerChannel: cfg.pickerChannel, pinned: cfg.pinned, pinNote: cfg.pinNote, shared: cfg.shared,
    games: list.filter((g) => g.enabled).map((g) => {
      const a = cfg.all.find((x) => x.id === g.id);
      return { id: g.id, name: g.name, short: g.short || null, icon: g.icon || null, art: g.art || null, color: g.color ?? null, role: g.role || null, onPanel: g.onPanel, own: !!g.emoji, emoji: a?.emoji || g.emoji || DEFAULT_EMOJI[g.id] || null, fits: !!a?.fits };
    }),
    missing: permNames(missingOf(m?.perms ?? null, [...PICKER_NEEDS, ...PICKER_WANTS, 'MANAGE_CHANNELS'])),
    reinvite: env.APP_ID ? reinviteUrl(env.APP_ID, gid) : null,
    members: c?.n || 0, onAll: c?.a || 0, dms: c?.d || 0,
    listener: listener ? !!listener.connected : null,
  };
}

// a reaction typed on the dashboard: a Unicode emoji or one of the server's own (checked with Discord)
async function emojiOk(env, gid, s) {
  const e = parseEmoji(s);
  if (!e) return { error: 'That is not an emoji. Type one emoji (like 🎮), or a server emoji as <:name:id>.' };
  if (e.id) {
    const r = await makeDiscord(env)('GET', `/guilds/${gid}/emojis`);
    if (!r.ok || !Array.isArray(r.data) || !r.data.some((x) => x.id === e.id)) return { error: "That emoji isn't one of this server's own emojis." };
  }
  return { text: emojiText(e), key: keyOf(emojiText(e)) };
}
const answer = async (env, gid, getMeta, extra = {}) => json({ ok: true, ...extra, picker: await view(env, gid, await getMeta(false)) });
const failed = (r, what) => (r.missing ? json({ error: `PatchPing can't ${what}: it is missing ${permNames(r.missing).join(', ')} in this server. Switch it on in Server Settings → Roles → PatchPing, or re-invite PatchPing (the button above).`, missing: permNames(r.missing) }, 403) : bad(`PatchPing couldn't ${what}: ${r.error}.`, 502));

async function route(env, a, p, method, body, url, getMeta) {
  const gid = a.guild.id;
  const io = makeIo(env, makeDiscord(env));
  if (p === '/picks' && method === 'GET') { // members who used the picker: the newest first, or by name / id
    const cfg = await panelConfig(env, gid);
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
    const r = q ? await env.DB.prepare('SELECT * FROM panel_picks WHERE guild_id = ?1 AND (user_id = ?2 OR LOWER(name) LIKE ?3) ORDER BY updated_at DESC LIMIT 20').bind(gid, q, '%' + q.toLowerCase().replace(/[%_]/g, '') + '%').all()
      : await env.DB.prepare('SELECT * FROM panel_picks WHERE guild_id = ?1 ORDER BY updated_at DESC LIMIT 20').bind(gid).all();
    const members = (r.results || []).map((x) => pickRow(cfg, x));
    if (isId(q) && !members.length) { // someone who never used it: ask Discord whether they are a member
      const mm = await io.dc('GET', `/guilds/${gid}/members/${q}`);
      if (mm.ok) members.push({ id: q, name: mm.data?.nick || mm.data?.user?.global_name || mm.data?.user?.username || null, picks: [], dm: false, by: null, at: null, locked: false });
    }
    return json({ members });
  }
  if (method !== 'POST') return bad('Not found.', 404);

  if (p === '/panel/settings') { // { lock?, button?, dm?, pingAll?, staffRole?, channel?, allEmoji?, dmEmoji? }
    const m = await getMeta(false);
    if (m.error) return bad("Discord couldn't be reached. Try again.", 502);
    const patch = {};
    for (const [k, col] of [['lock', 'lock'], ['button', 'button'], ['dm', 'dm'], ['pingAll', 'ping_all']]) if (k in body) patch[col] = !!body[k];
    if ('staffRole' in body) { if (body.staffRole !== null && !m.roles.some((r) => r.id === body.staffRole)) return bad('Pick a role of this server.'); patch.staff_role_id = body.staffRole; }
    const cfg = await panelConfig(env, gid);
    const taken = new Set(cfg.games.concat(cfg.noRole).map((x) => keyOf(x.emoji)));
    for (const [k, col, other] of [['allEmoji', 'all_emoji', 'dmEmoji'], ['dmEmoji', 'dm_emoji', 'allEmoji']]) {
      if (!(k in body)) continue;
      if (body[k] === null || body[k] === '') { patch[col] = null; continue; }
      const e = await emojiOk(env, gid, body[k]);
      if (e.error) return bad(e.error);
      if (taken.has(e.key) || e.key === keyOf(body[other] || cfg[other])) return bad('That emoji is already used on the picker.');
      patch[col] = e.text;
    }
    let move = null;
    if ('channel' in body) {
      if (body.channel !== null && !m.channels.some((c) => c.id === body.channel)) return bad('Pick a text channel of this server.');
      if (cfg.message && body.channel && body.channel !== cfg.channel) move = body.channel; else patch.channel_id = body.channel;
    }
    await savePanel(env, gid, patch);
    const r = move ? await postPanel(io, gid, { channel: move, perms: m.perms, roles: false }) : await refreshPanel(io, gid);
    if (r && r.ok === false) return failed(r, 'update the picker');
    return answer(env, gid, getMeta);
  }
  if (p === '/panel/game') { // { id, emoji? (null = its default), onPanel? }
    const games = await serverGames(env, gid), g = games.find((x) => x.id === body.id);
    if (!g) return bad('Unknown game.', 404);
    const sets = [], args = [gid, g.id];
    if ('emoji' in body) {
      let text = null;
      if (body.emoji) {
        const e = await emojiOk(env, gid, body.emoji);
        if (e.error) return bad(e.error);
        const cfg = await panelConfig(env, gid, games);
        if (cfg.all.some((x) => x.id !== g.id && keyOf(x.emoji) === e.key) || e.key === keyOf(cfg.allEmoji) || (cfg.dm && e.key === keyOf(cfg.dmEmoji))) return bad('That emoji is already used on the picker.');
        text = e.text;
      }
      args.push(text); sets.push(`emoji = ?${args.length}`);
    }
    if ('onPanel' in body) { args.push(body.onPanel ? 1 : 0); sets.push(`on_panel = ?${args.length}`); }
    if (!sets.length) return bad('Nothing to change.');
    await env.DB.prepare(`UPDATE subs SET ${sets.join(', ')} WHERE guild_id = ?1 AND source_id = ?2`).bind(...args).run();
    const m = await getMeta(false);
    const r = await refreshPanel(io, gid, { roles: !!body.onPanel, perms: m.perms ?? null });
    if (r && r.ok === false && r.missing) return failed(r, 'update the picker');
    return answer(env, gid, getMeta);
  }
  if (p === '/panel/post') { // { channel? }
    const m = await getMeta(false);
    if (m.error) return bad("Discord couldn't be reached. Try again.", 502);
    if (body.channel && !m.channels.some((c) => c.id === body.channel)) return bad('Pick a text channel of this server.');
    const r = await postPanel(io, gid, { channel: body.channel || null, perms: m.perms ?? null, pin: true });
    if (!r.ok) return failed(r, 'post the picker');
    const fresh = await getMeta(true);
    return json({ ok: true, created: !!r.created, channel: r.channel, made: r.made ? r.made.made : [], left: r.cfg.left.map((x) => x.name), roles: fresh.roles, channels: fresh.channels, games: await serverGames(env, gid), picker: await view(env, gid, fresh) });
  }
  if (p === '/panel/make-channel') { // { category? }
    const m = await getMeta(false);
    const r = await makeChannel(io, gid, { category: !!body.category, perms: m.perms ?? null });
    if (!r.ok) return failed(r, 'make the channel');
    if (!r.existed) await io.dc('POST', `/channels/${r.channel}/messages`, { embeds: [{ title: '✅ Game updates will be posted here', description: 'Members can read and react here, not type.', color: 0x5865f2 }], allowed_mentions: { parse: [] } });
    const fresh = await getMeta(true);
    return json({ ok: true, channel: r.channel, existed: !!r.existed, channels: fresh.channels, picker: await view(env, gid, fresh) });
  }
  if (p === '/panel/picker-channel') { // "Make a picker channel" / "Move the picker to its own channel at the top"
    const m = await getMeta(false);
    if (m.error) return bad("Discord couldn't be reached. Try again.", 502);
    const r = await pickerChannelFlow(io, gid, { perms: m.perms ?? null });
    if (!r.ok) return failed(r, r.picker ? 'post the picker' : 'make the picker channel');
    const fresh = await getMeta(true);
    return json({ ok: true, channel: r.picker.channel, existed: !!r.picker.existed, top: !!r.picker.top, topError: r.picker.topError || null, created: !!r.created, made: r.made ? r.made.made : [], pin: r.pin || null, roles: fresh.roles, channels: fresh.channels, games: await serverGames(env, gid), picker: await view(env, gid, fresh) });
  }
  if (p === '/panel/make-roles' || p === '/role/make') { // all missing ones, or { id } one game ("+ New role"), or { id: "*all" }
    const m = await getMeta(false);
    let r;
    if (p === '/role/make') {
      if (body.id === ALL) r = await makeRoles(io, gid, { all: true, perms: m.perms ?? null });
      else {
        const g = (await serverGames(env, gid)).find((x) => x.id === body.id);
        if (!g) return bad('Unknown game.', 404);
        r = await makeRoles(io, gid, { games: [g], perms: m.perms ?? null });
      }
    } else {
      const cfg = await panelConfig(env, gid);
      r = await makeRoles(io, gid, { games: cfg.noRole, all: true, perms: m.perms ?? null });
    }
    if (!r.ok && (r.missing || r.error)) return failed(r, 'make the roles');
    await refreshPanel(io, gid);
    const fresh = await getMeta(true);
    return json({ ok: true, made: r.made, reused: r.reused, failed: r.failed, mentionable: r.mentionable, role: body.id ? r.roles[body.id] || null : null, roles: fresh.roles, games: await serverGames(env, gid), picker: await view(env, gid, fresh) });
  }
  if (p === '/panel/repair') { // "Repair picker roles": every member's roles and reactions made to match their saved picks
    const r = await repairSomewhere(io, gid);
    if (!r.ok) return bad(repairText(r), /not posted/.test(r.error || '') ? 400 : 502);
    return answer(env, gid, getMeta, { repair: r, text: repairText(r) });
  }
  if (p === '/picks') { // { user, picks: [game ids] | ["*all"] }: staff change a member's picks
    if (!isId(body.user) || !Array.isArray(body.picks) || body.picks.length > 30) return bad('Pick a member and their games.');
    const cfg = await panelConfig(env, gid);
    if (!cfg.games.length) return bad('The picker has no game with a role yet: post it first.');
    const row = await getPicks(env, gid, body.user);
    let name = row?.name || null;
    if (!row) { // never used the picker: they must be in the server
      const mm = await io.dc('GET', `/guilds/${gid}/members/${body.user}`);
      if (!mm.ok) return bad("That person isn't a member of this server.", 404);
      if (mm.data?.user?.bot) return bad("Bots don't pick games.");
      name = mm.data?.nick || mm.data?.user?.global_name || mm.data?.user?.username || null;
    }
    const r = await setPicksSomewhere(io, gid, body.user, body.picks.map(String), { by: a.link.by || null, name });
    const now = await getPicks(env, gid, body.user);
    return json({ ok: true, member: pickRow(cfg, now), failed: (r.failed || []).length, note: (r.failed || []).length ? 'Some roles could not be changed: PatchPing needs Manage Roles, and its role above the game roles.' : null });
  }
  return bad('Not found.', 404);
}

export const picker = { view, route };
