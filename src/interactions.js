// /updates: every answer is ephemeral (only the person who asked sees it). Work that calls the web or Discord is
// deferred (Discord wants an answer within 3 seconds) and finished in ctx.waitUntil by editing the first answer.
//
// Who can do what (05/12, the owner: "no one else can use it or configure it unless he's an admin"):
//   in a server  only people with Manage Server or Administrator, for EVERY command, menu, button and autocomplete.
//                (/updates is registered with default_member_permissions = Manage Server, so members don't even see it;
//                if a server owner shows it to others in Server Settings > Integrations, this check still says no.)
//   in DMs       everyone: /updates dm (their own DM updates), /updates test where:dm (a test DM) and /updates help.
import { makeDiscord, editOriginal, explain, CANNOT_DM } from './discord.js';
import { makeNet, steamSearch } from './sources.js';
import { testEmbed, GENERIC_TEST, DM_TEST_TEXT, GENERIC_DM_TEST } from './embeds.js';
import { makeLink, LINK_MINUTES } from './links.js';
import { BY_ID, BY_APPID, CATALOG } from './catalog.js';
import { PERMS, inviteUrl, userInstallUrl, siteOf } from './site.js';
import {
  ensureGuild, getGuild, setGuildChannel, serverGames, setSub, setEnabledMany, customCount, addGame, getSource,
  ensureDmUser, userGames, setDm, setDmMany, failuresOf, cooldown, LIMITS,
} from './store.js';
import { clip, safe } from './util.js';

const EPHEMERAL = 64, COLOR = 0x5865f2, TEXT = new Set([0, 5]);
export const TEST_GAP = 30000;

const reply = (content, extra = {}) => ({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] }, ...extra } });
const updateMsg = (content, extra = {}) => ({ type: 7, data: { content, allowed_mentions: { parse: [] }, ...extra } });
const DEFERRED = { type: 5, data: { flags: EPHEMERAL } };
const userOf = (i) => i.member?.user?.id || i.user?.id || null;
export const canManage = (i) => { try { const p = BigInt(i.member?.permissions || '0'); return (p & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n; } catch { return false; } };
const installedHere = (i) => !!i.guild_id && (!i.authorizing_integration_owners || i.authorizing_integration_owners['0'] === i.guild_id);
const optsOf = (i) => { const sub = i.data?.options?.[0]; return { sub: sub?.name, o: Object.fromEntries((sub?.options || []).map((x) => [x.name, x])) }; };
const textChannelHere = (i) => (i.channel && TEXT.has(i.channel.type) ? i.channel_id : null) || (i.channel ? null : i.channel_id) || null;
// the bot isn't in this server (its commands can still show here when a person added PatchPing for themselves)
const notHere = (env, gid) => reply("**PatchPing isn't in this server yet.** A server manager can add it with the button below, then run `/updates setup` again. (You can see its commands here because PatchPing is added to your account for DMs.)",
  { components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Add PatchPing to this server', url: `${inviteUrl(env.APP_ID)}&guild_id=${gid}&disable_guild_select=true` }] }] });
export const NOT_ADMIN = "**PatchPing is managed by this server's admins** (Manage Server or Administrator), so it only answers them here.\nWant game updates for yourself? Open your DMs with PatchPing and use `/updates dm` there.";

// ---- the select menus (25 games each, at most 5): custom_id "<g|d>:<cat|own>:<n>"
const GROUP_NAMES = { cat: 'Popular games', own: 'Games added here' };
export function gameMenus(games, prefix) {
  const rows = [];
  for (const group of ['cat', 'own']) {
    const list = games.filter((g) => g.group === group);
    for (let n = 0; n * 25 < list.length && rows.length < 5; n++) {
      const part = list.slice(n * 25, n * 25 + 25);
      rows.push({ type: 1, components: [{
        type: 3, custom_id: `${prefix}:${group}:${n}`, min_values: 0, max_values: part.length,
        placeholder: `${GROUP_NAMES[group]}${list.length > 25 ? ` (${n + 1})` : ''}: pick the ones you want`,
        options: part.map((g) => ({ label: clip(g.name, 100), value: g.id, description: clip(g.about || g.kind, 100) || undefined, default: !!g.enabled })),
      }] });
    }
  }
  return rows;
}
const partOf = (games, group, n) => games.filter((g) => g.group === group).slice(n * 25, n * 25 + 25);
const onList = (games) => { const on = games.filter((g) => g.enabled).map((g) => g.short || g.name); return on.length ? clip(on.join(', '), 1500) : 'none yet'; };
const findGame = (games, v) => games.find((x) => x.id === v) || games.find((x) => x.name.toLowerCase() === String(v || '').toLowerCase());
// a game as a source (for test messages): its row, or the catalogue entry when nobody follows it yet
export async function sourceFor(env, id) {
  if (BY_ID.has(id)) return (await getSource(env, id)) || { ...BY_ID.get(id), config: JSON.stringify(BY_ID.get(id).cfg) };
  return getSource(env, id);
}

async function gamesMessage(env, gid) {
  const [g, games] = [await getGuild(env, gid), await serverGames(env, gid)];
  const where = g?.channel_id ? `<#${g.channel_id}>` : 'no channel yet (use `/updates setup`)';
  return {
    content: `**Games for this server**: updates go to ${where}.\n**On:** ${onList(games)}\nPick games in the menus (changes save right away). Add any Steam game or feed with \`/updates add\`.`,
    components: gameMenus(games, 'g'),
  };
}
async function dmMessage(env, uid, gid) {
  const games = await userGames(env, uid, gid);
  return {
    content: `**Your DM updates** (only you see this).\n**On:** ${onList(games)}\nPick games in the menus. DMs only arrive while your DMs are open to the bot (you share a server with it, or you added it to your apps). Not sure? Press **Send me a test DM**.`,
    components: gameMenus(games, 'd'),
  };
}

// ---- entry point: → the JSON answer for Discord
export async function handleInteraction(env, i, ctx, origin) {
  if (i.type === 1) return { type: 1 };
  const gid = i.guild_id || null;
  // in a server: managers only, whatever was pressed or typed (an old message's menu or button included)
  if (gid && !canManage(i)) return i.type === 4 ? { type: 8, data: { choices: [] } } : reply(NOT_ADMIN);
  if (i.type === 4) return autocomplete(env, i);
  if (i.type === 3) return component(env, i, ctx, origin);
  if (i.type !== 2 || i.data?.name !== 'updates') return reply('Unknown command.');
  const { sub, o } = optsOf(i);
  const uid = userOf(i);
  const site = siteOf(env, origin);

  if (sub === 'help') return reply(HELP(env));
  if (sub === 'dm') return dmCommand(env, i, o, uid, gid, site);
  if (sub === 'test' && o.where?.value === 'dm') return dmTestCommand(env, i, ctx, o, uid, gid, site);

  // everything else is about a server
  if (!gid) return reply('This works in a server, for its admins. Here you can use `/updates dm` (your DM updates), `/updates test where:dm` (a test DM) and `/updates help`.');
  if (!installedHere(i)) return notHere(env, gid);
  if (sub === 'list') return listCommand(env, i, gid);

  if (sub === 'setup') {
    const chosen = o.channel ? i.data.resolved?.channels?.[o.channel.value] : null;
    const ch = chosen ? chosen.id : textChannelHere(i);
    if (!ch || (chosen && !TEXT.has(chosen.type))) return reply('Pick a text or announcement channel.');
    defer(ctx, env, i, async (dc) => {
      const r = await dc('POST', `/channels/${ch}/messages`, { embeds: [{ title: '✅ Game updates will be posted here', description: 'Pick games with `/updates games`, or on the website with `/updates web`.', color: COLOR }], allowed_mentions: { parse: [] } });
      if (!r.ok) {
        // 05/12: the commands can show in a server where the bot USER isn't a member (added only for the person, or commands only):
        // then every post fails as if a permission were missing. Say so plainly, with a button that adds it to this server.
        const me = await dc('GET', `/guilds/${gid}`);
        if (!me.ok) return notHere(env, gid).data;
        return { content: `I can't post in <#${ch}>: ${explain(r)}. Give the bot **View Channel**, **Send Messages** and **Embed Links** there, then run \`/updates setup\` again.` };
      }
      await ensureGuild(env, gid, ch);
      await setGuildChannel(env, gid, ch);
      const m = await gamesMessage(env, gid);
      return { content: `✅ Updates will be posted in <#${ch}>.\n` + m.content, components: m.components };
    });
    return DEFERRED;
  }
  if (sub === 'games') {
    await ensureGuild(env, gid, textChannelHere(i));
    return reply('', await gamesMessage(env, gid));
  }
  if (sub === 'add') {
    const steam = o.steam?.value?.trim() || null, feed = o.feed?.value?.trim() || null;
    if (!!steam === !!feed) return reply('Give **either** `steam` (a Steam game) **or** `feed` (an RSS / Atom link).');
    const known = steam && /^\d+$/.test(steam) ? BY_APPID.get(Number(steam)) : null;
    if (!known && (await customCount(env, gid)) >= LIMITS.customPerServer) return reply(`This server already has ${LIMITS.customPerServer} added games. Remove one on the website (\`/updates web\`) first.`);
    defer(ctx, env, i, async () => {
      const net = makeNet();
      const r = await addGame(env, net, { steam, feed, only: o.only?.value || 'patch', name: o.name?.value || null, match: o.filter?.value || null, by: gid });
      if (!r.ok) return { content: '❌ ' + r.error };
      await ensureGuild(env, gid, textChannelHere(i));
      await setSub(env, gid, r.source.id, { enabled: true });
      const g = await getGuild(env, gid);
      const where = g?.channel_id ? `<#${g.channel_id}>` : 'your update channel once you pick one with `/updates setup`';
      const what = r.catalog ? ' (it is in the catalogue)' : r.existed ? '' : '. What is there now was saved, so only new posts will be announced';
      return { content: `✅ **${safe(r.source.name)}** is on for this server${what}.\nUpdates go to ${where}. Give it its own channel with \`/updates channel\` or a ping with \`/updates ping\`.` };
    });
    return DEFERRED;
  }
  if (sub === 'channel' || sub === 'ping') {
    const games = await serverGames(env, gid);
    const gm = findGame(games, o.game?.value);
    if (!gm) return reply('Pick a game from the list (start typing its name). Add new ones with `/updates add`.');
    await ensureGuild(env, gid, textChannelHere(i));
    if (sub === 'channel') {
      const chosen = o.channel ? i.data.resolved?.channels?.[o.channel.value] : null;
      if (o.channel && (!chosen || !TEXT.has(chosen.type))) return reply('Pick a text or announcement channel.');
      await setSub(env, gid, gm.id, { enabled: true, channel: chosen ? chosen.id : null });
      return reply(chosen ? `✅ **${safe(gm.name)}** updates now go to <#${chosen.id}> (and the game is on).` : `✅ **${safe(gm.name)}** updates go to the server's update channel again.`);
    }
    const role = o.role ? i.data.resolved?.roles?.[o.role.value] : null;
    if (role && role.id === gid) return reply("Use a role, not @everyone.");
    if (role && role.managed) return reply("That role belongs to a bot or integration: pick another one.");
    await setSub(env, gid, gm.id, { role: role ? role.id : null });
    if (!role) return reply(`✅ No ping for **${safe(gm.name)}** updates any more.`);
    const canPing = role.mentionable || botMentionsAll(i);
    return reply(`✅ **${safe(gm.name)}** updates will mention <@&${role.id}>.` + (gm.enabled ? '' : ' (The game is off: turn it on with `/updates games`.)') + (canPing ? ' Check it with `/updates test game:… ping:True`.' : "\n⚠️ That role can't be mentioned by everyone: make it mentionable, or give the bot **Mention @everyone, @here and All Roles**, or the ping will be silent."));
  }
  if (sub === 'test') return channelTest(env, i, ctx, o, gid, site);
  if (sub === 'web') {
    if (!env.LINK_SECRET) return reply('The website links are not set up on this bot (LINK_SECRET is missing).');
    await ensureGuild(env, gid, textChannelHere(i));
    if (o.revoke?.value) await env.DB.prepare('UPDATE guilds SET link_gen = link_gen + 1 WHERE id = ?1').bind(gid).run();
    const g = await getGuild(env, gid);
    const url = `${site}/manage#t=${await makeLink(env.LINK_SECRET, { kind: 'g', id: gid, by: uid, gen: g.link_gen })}`;
    return reply(`Your private link to manage this server (works for ${LINK_MINUTES} minutes, only for this server). Don't share it.${o.revoke?.value ? '\nOlder links for this server no longer work.' : ''}`,
      { components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Open the dashboard', url }] }] });
  }
  return reply('Unknown subcommand. Try `/updates help`.');
}
const botMentionsAll = (i) => { try { return (BigInt(i.app_permissions || '0') & (PERMS.MENTION_EVERYONE | PERMS.ADMINISTRATOR)) !== 0n; } catch { return false; } };

// the deferred part: ctx.waitUntil keeps the Worker alive until the answer is edited
function defer(ctx, env, i, work) {
  const dc = makeDiscord(env);
  const p = (async () => {
    let data;
    try { data = await work(dc); } catch (e) { console.error('updates:', e?.stack || e); data = { content: '❌ Something went wrong. Please try again.' }; }
    await editOriginal(dc, env, i.token, { allowed_mentions: { parse: [] }, components: [], ...data });
  })();
  ctx.waitUntil(p);
}

// ---- /updates test (in the server): a sample message in the game's channel; ping:true really mentions its role
async function channelTest(env, i, ctx, o, gid, site) {
  const g = await ensureGuild(env, gid, textChannelHere(i));
  const wantPing = !!o.ping?.value;
  let gm = null, src = null, target = g?.channel_id || null;
  if (o.game?.value) {
    gm = findGame(await serverGames(env, gid), o.game.value);
    if (!gm) return reply('Pick a game from the list (start typing its name).');
    src = await sourceFor(env, gm.id);
    target = gm.channel || target;
  }
  if (wantPing && !gm) return reply("Add `game:` to test that game's ping, like `/updates test game:Fortnite ping:True`.");
  if (!target) return reply('Pick an update channel first with `/updates setup`.');
  if (!(await cooldown(env, 'test:' + gid, TEST_GAP))) return reply('One test every 30 seconds, please.');
  defer(ctx, env, i, async (dc) => {
    const r = await postTest(env, dc, { gid, target, src, role: wantPing ? gm.role : null, testPing: wantPing, site, appPerms: i.app_permissions });
    if (!r.ok) return { content: `❌ The test couldn't be posted in <#${target}>: ${r.error}.` };
    return { content: `✅ Test sent to <#${target}>.` + (wantPing ? '\n' + r.pingNote(safe(gm.name)) : '') };
  });
  return DEFERRED;
}
// shared with the website's Test and Test ping buttons → { ok, error?, pinged?, pingNote(name) }
export async function postTest(env, dc, { gid, target, src, role = null, site = '', appPerms = null, testPing = role !== null }) {
  let ping = null, note = null;
  if (testPing && !role) note = (n) => `**No ping role is set for ${n}**, so nobody was mentioned. Pick one with \`/updates ping\` (or on the website).`;
  if (role) {
    const roles = await dc('GET', `/guilds/${gid}/roles`);
    const found = roles.ok && Array.isArray(roles.data) ? roles.data.find((x) => x.id === role) : null;
    if (roles.ok && !found) note = (n) => `The ping role for ${n} no longer exists, so nobody was mentioned. Pick another with \`/updates ping\`.`;
    else {
      ping = role;
      let all = false; try { all = appPerms != null && (BigInt(appPerms) & (PERMS.MENTION_EVERYONE | PERMS.ADMINISTRATOR)) !== 0n; } catch { /* unknown */ }
      const quiet = found && !found.mentionable && !all;
      note = (n) => `It mentioned <@&${role}>, the ${n} ping role.` + (quiet ? "\n⚠️ That role isn't mentionable by everyone and the bot can't mention all roles, so Discord may not notify anyone: make the role mentionable, or give the bot **Mention @everyone, @here and All Roles**." : '');
    }
  }
  const embed = src ? testEmbed(src, Date.now(), site) : GENERIC_TEST();
  const body = ping ? { content: `<@&${ping}> (test ping)`, embeds: [embed], allowed_mentions: { roles: [ping] } } : { embeds: [embed], allowed_mentions: { parse: [] } };
  const r = await dc('POST', `/channels/${target}/messages`, body);
  if (!r.ok) return { ok: false, error: explain(r) };
  return { ok: true, pinged: ping, pingNote: note || (() => '') };
}

// ---- a test DM to the person who asks (/updates test where:dm, the "Send me a test DM" button, the personal page)
async function dmTestCommand(env, i, ctx, o, uid, gid, site) {
  let src = null;
  if (o.game?.value) {
    const gm = findGame(await userGames(env, uid, gid), o.game.value);
    if (!gm) return reply('Pick a game from the list (start typing its name).');
    src = await sourceFor(env, gm.id);
  }
  if (!(await cooldown(env, 'dmtest:' + uid, TEST_GAP))) return reply('One test DM every 30 seconds, please.');
  defer(ctx, env, i, async (dc) => {
    const r = await sendTestDm(env, dc, uid, src, site);
    return { content: r.ok ? '✅ Test DM sent: check your DMs with PatchPing.' : '❌ ' + r.error };
  });
  return DEFERRED;
}
export async function sendTestDm(env, dc, uid, src = null, site = '', now = Date.now()) {
  const ch = await dc('POST', '/users/@me/channels', { recipient_id: uid });
  if (!ch.ok || !ch.data?.id) return { ok: false, error: dmWhy(ch, env), closed: isClosed(ch) };
  const r = await dc('POST', `/channels/${ch.data.id}/messages`, { content: DM_TEST_TEXT, embeds: [src ? testEmbed(src, now, site, 'in your DMs') : GENERIC_DM_TEST(now)], allowed_mentions: { parse: [] } });
  if (!r.ok) return { ok: false, error: dmWhy(r, env), closed: isClosed(r) };
  // it worked: remember the DM channel, and lift a DM pause
  await env.DB.prepare('INSERT INTO dm_users (user_id, dm_channel_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (user_id) DO UPDATE SET dm_channel_id = ?2, blocked_at = NULL').bind(uid, ch.data.id, now).run();
  return { ok: true };
}
const isClosed = (r) => r.code === CANNOT_DM || r.status === 403;
function dmWhy(r, env) {
  if (isClosed(r)) return `Discord refused the DM: your DMs are closed to PatchPing. Allow direct messages from a server you share with PatchPing (that server's Privacy Settings), or add PatchPing to your apps (${userInstallUrl(env.APP_ID)}), then try again.`;
  return `The test DM couldn't be sent: ${explain(r)}.`;
}

async function listCommand(env, i, gid) {
  const g = await getGuild(env, gid);
  const games = (await serverGames(env, gid)).filter((x) => x.enabled);
  if (!g && !games.length) return reply('Nothing set up here yet. Start with `/updates setup`.');
  const lines = games.map((x) => `• **${safe(x.short || x.name)}** → ${x.channel ? `<#${x.channel}>` : g?.channel_id ? `<#${g.channel_id}>` : '_no channel_'}${x.role ? ` · pings <@&${x.role}>` : ''}${x.problem ? ' · ⚠️ source unreachable' : ''}`);
  let text = `**Update channel:** ${g?.channel_id ? `<#${g.channel_id}>` : '_none: `/updates setup`_'}\n**Games on (${games.length}):**\n${lines.join('\n') || '_none: `/updates games`_'}`;
  const f = await failuresOf(env, { guild: gid }, 3);
  if (f.length) text += '\n**Recent problems:**\n' + f.map((x) => `• <t:${Math.floor(x.at / 1000)}:R> ${x.error}`).join('\n');
  return reply(clip(text, 1900));
}

async function dmCommand(env, i, o, uid, gid, site) {
  await ensureDmUser(env, uid);
  if (o.game?.value) {
    const gm = findGame(await userGames(env, uid, gid), o.game.value);
    if (!gm) return reply('Pick a game from the list (start typing its name).');
    await setDm(env, uid, gm.id, !gm.enabled);
    return reply(!gm.enabled ? `\u{1f514} You'll get **${safe(gm.name)}** updates in your DMs. (Keep DMs open to the bot: \`/updates test where:dm\` checks it.)` : `\u{1f515} No more **${safe(gm.name)}** DMs.`);
  }
  const m = await dmMessage(env, uid, gid);
  const comps = [...m.components];
  if (comps.length < 5) {
    const buttons = [];
    if (env.LINK_SECRET) {
      const u = await env.DB.prepare('SELECT link_gen FROM dm_users WHERE user_id = ?1').bind(uid).first();
      buttons.push({ type: 2, style: 5, label: 'Open my page', url: `${site}/me#t=${await makeLink(env.LINK_SECRET, { kind: 'u', id: uid, by: uid, gen: u?.link_gen || 0 })}` });
    }
    buttons.push({ type: 2, style: 2, label: 'Send me a test DM', custom_id: 'dmtest', emoji: { name: '\u{1f9ea}' } });
    comps.push({ type: 1, components: buttons });
  }
  return reply(m.content, { components: comps });
}

// ---- the select menus and buttons (in a server, handleInteraction already checked Manage Server)
async function component(env, i, ctx, origin) {
  const cid = i.data?.custom_id || '', uid = userOf(i), gid = i.guild_id || null;
  if (cid === 'dmtest') {
    if (!(await cooldown(env, 'dmtest:' + uid, TEST_GAP))) return reply('One test DM every 30 seconds, please.');
    defer(ctx, env, i, async (dc) => {
      const r = await sendTestDm(env, dc, uid, null, siteOf(env, origin));
      return { content: r.ok ? '✅ Test DM sent: check your DMs with PatchPing.' : '❌ ' + r.error };
    });
    return DEFERRED;
  }
  const m = /^([gd]):(cat|own):(\d)$/.exec(cid);
  if (!m) return reply('This menu is out of date. Run the command again.');
  const [, kind, group, n] = m;
  const picked = new Set(Array.isArray(i.data.values) ? i.data.values : []);
  if (kind === 'g') {
    if (!gid) return reply('This menu is out of date. Run the command again.');
    await ensureGuild(env, gid, textChannelHere(i));
    const part = partOf(await serverGames(env, gid), group, Number(n));
    await setEnabledMany(env, gid, Object.fromEntries(part.map((g) => [g.id, picked.has(g.id)])));
    return updateMsg('', await gamesMessage(env, gid));
  }
  await ensureDmUser(env, uid);
  const part = partOf(await userGames(env, uid, gid), group, Number(n));
  await setDmMany(env, uid, Object.fromEntries(part.map((g) => [g.id, picked.has(g.id)])));
  const msg = await dmMessage(env, uid, gid);
  const buttons = i.message?.components?.find((r) => r.components?.[0]?.type === 2); // keep the "Open my page" / test DM buttons
  return updateMsg(msg.content, { components: buttons ? [...msg.components, buttons] : msg.components });
}

// ---- autocomplete: games by name; Steam games from the Steam store search
async function autocomplete(env, i) {
  const { sub, o } = optsOf(i);
  const focused = Object.values(o).find((x) => x.focused);
  const q = String(focused?.value || '').trim().toLowerCase();
  const choices = (list) => ({ type: 8, data: { choices: list.slice(0, 25) } });
  if (focused?.name === 'steam') {
    if (!i.guild_id) return choices([]);
    if (q.length < 2) return choices(CATALOG.filter((g) => g.kind === 'steam' && !g.builtin).map((g) => ({ name: `${g.name} (${g.cfg.appid}) · in the catalogue`, value: String(g.cfg.appid) })));
    const hits = await steamSearch(q, makeNet({ timeout: 2000 })).catch(() => []);
    const list = hits.map((h) => ({ name: clip(`${h.name} (${h.appid})${BY_APPID.has(h.appid) ? ' · in the catalogue' : ''}`, 100), value: String(h.appid) }));
    if (/^\d{1,10}$/.test(q) && !list.some((x) => x.value === q)) list.unshift({ name: `Steam app ${q}`, value: q });
    return choices(list);
  }
  if (focused?.name === 'game') {
    const uid = userOf(i), gid = i.guild_id || null;
    const mine = sub === 'dm' || (sub === 'test' && o.where?.value === 'dm');
    const games = mine ? await userGames(env, uid, gid) : gid ? await serverGames(env, gid) : [];
    const list = games.filter((g) => !q || g.name.toLowerCase().includes(q) || g.id.includes(q) || (g.short || '').toLowerCase().includes(q))
      .sort((a, b) => (b.enabled - a.enabled) || a.name.localeCompare(b.name))
      .map((g) => ({ name: clip(`${g.name}${g.enabled ? (mine ? ' · on in your DMs' : ' · on') : ''}`, 100), value: g.id }));
    return choices(list);
  }
  return choices([]);
}

const HELP = (env) => [
  '**PatchPing** posts a message when a game gets an update: Fortnite, VALORANT, CS2, Deadlock, Minecraft, League of Legends, Roblox, many Steam games, and any Steam game or RSS / Atom feed you add.',
  '',
  "**In a server, PatchPing is for its admins** (Manage Server or Administrator): other members don't see `/updates`, and the bot answers no one else. A server owner can change who sees the command in **Server Settings → Integrations → PatchPing**; the settings still need Manage Server.",
  '`/updates setup` pick the channel · `/updates games` turn games on or off · `/updates add` add any Steam game or a feed',
  "`/updates channel` a game's own channel · `/updates ping` mention a role · `/updates web` manage it all on the website",
  "`/updates test` a test message: `ping:True` really mentions the game's role, `where:dm` sends you a test DM · `/updates list` what this server follows",
  '',
  '**Your own DMs** (anyone, in your DMs with PatchPing): `/updates dm` pick games · `/updates test where:dm` check that DMs reach you',
  '',
  `Add the bot to another server: ${inviteUrl(env.APP_ID)}`,
].join('\n');
