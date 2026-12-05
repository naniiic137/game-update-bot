// /updates: every answer is ephemeral (only the person who asked sees it). Server settings need Manage Server
// (or Administrator); /updates list, dm and help are for everyone. Work that calls the web or Discord is deferred
// (Discord wants an answer within 3 seconds) and finished in ctx.waitUntil by editing the first answer.
import { makeDiscord, editOriginal, explain } from './discord.js';
import { makeNet, steamSearch } from './sources.js';
import { testEmbed, GENERIC_TEST } from './embeds.js';
import { makeLink, LINK_MINUTES } from './links.js';
import { BY_ID, BY_APPID, CATALOG } from './catalog.js';
import { PERMS, inviteUrl, siteOf } from './site.js';
import {
  ensureGuild, getGuild, setGuildChannel, serverGames, setSub, setEnabledMany, customCount, addGame, getSource, ensureCatalogSource,
  ensureDmUser, userGames, setDm, setDmMany, failuresOf, cooldown, LIMITS,
} from './store.js';
import { clip, safe, MINUTE } from './util.js';

const EPHEMERAL = 64, COLOR = 0x5865f2, TEXT = new Set([0, 5]);
export const TEST_GAP = 30000;

const reply = (content, extra = {}) => ({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] }, ...extra } });
const updateMsg = (content, extra = {}) => ({ type: 7, data: { content, allowed_mentions: { parse: [] }, ...extra } });
const DEFERRED = { type: 5, data: { flags: EPHEMERAL } };
const userOf = (i) => i.member?.user?.id || i.user?.id || null;
const canManage = (i) => { try { const p = BigInt(i.member?.permissions || '0'); return (p & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n; } catch { return false; } };
const installedHere = (i) => !!i.guild_id && (!i.authorizing_integration_owners || i.authorizing_integration_owners['0'] === i.guild_id);
const optsOf = (i) => { const sub = i.data?.options?.[0]; return { sub: sub?.name, o: Object.fromEntries((sub?.options || []).map((x) => [x.name, x])) }; };
const textChannelHere = (i) => (i.channel && TEXT.has(i.channel.type) ? i.channel_id : null) || (i.channel ? null : i.channel_id) || null;
// the bot isn't in this server (its commands can still show here when a person added PatchPing for themselves)
const notHere = (env, gid) => reply("**PatchPing isn't in this server yet.** A server manager can add it with the button below, then run `/updates setup` again. (You can see its commands here because PatchPing is added to your account for DMs.)",
  { components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Add PatchPing to this server', url: `${inviteUrl(env.APP_ID)}&guild_id=${gid}&disable_guild_select=true` }] }] });
const NEED_MANAGE = 'You need the **Manage Server** permission for this.';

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
    content: `**Your DM updates** (only you see this).\n**On:** ${onList(games)}\nPick games in the menus. DMs only arrive while your DMs are open to the bot (you share a server with it, or you added it to your apps).`,
    components: gameMenus(games, 'd'),
  };
}

// ---- entry point: → the JSON answer for Discord
export async function handleInteraction(env, i, ctx, origin) {
  if (i.type === 1) return { type: 1 };
  if (i.type === 4) return autocomplete(env, i);
  if (i.type === 3) return component(env, i);
  if (i.type !== 2 || i.data?.name !== 'updates') return reply('Unknown command.');
  const { sub, o } = optsOf(i);
  const uid = userOf(i), gid = i.guild_id || null;
  const site = siteOf(env, origin);

  if (sub === 'help') return reply(HELP(env));
  if (sub === 'dm') return dmCommand(env, i, o, uid, gid, site);

  // everything else is about a server
  if (!gid) return reply('This works in a server. Here you can use `/updates dm` (your DM updates) and `/updates help`.');
  if (!installedHere(i)) return notHere(env, gid);
  if (sub === 'list') return listCommand(env, i, gid);
  if (!canManage(i)) return reply(NEED_MANAGE);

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
    const gm = games.find((x) => x.id === o.game?.value) || games.find((x) => x.name.toLowerCase() === String(o.game?.value || '').toLowerCase());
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
    let canPing = role.mentionable; try { canPing = canPing || (BigInt(i.app_permissions || '0') & (PERMS.MENTION_EVERYONE | PERMS.ADMINISTRATOR)) !== 0n; } catch { /* unknown */ }
    return reply(`✅ **${safe(gm.name)}** updates will mention <@&${role.id}>.` + (gm.enabled ? '' : ' (The game is off: turn it on with `/updates games`.)') + (canPing ? '' : "\n⚠️ That role can't be mentioned by everyone: make it mentionable, or give the bot **Mention @everyone, @here and All Roles**, or the ping will be silent."));
  }
  if (sub === 'test') {
    const g = await ensureGuild(env, gid, textChannelHere(i));
    let src = null, target = g?.channel_id || null;
    if (o.game?.value) {
      const games = await serverGames(env, gid);
      const gm = games.find((x) => x.id === o.game.value);
      if (!gm) return reply('Pick a game from the list (start typing its name).');
      src = BY_ID.has(gm.id) ? (await getSource(env, gm.id)) || { ...BY_ID.get(gm.id), config: JSON.stringify(BY_ID.get(gm.id).cfg) } : await getSource(env, gm.id);
      target = gm.channel || target;
    }
    if (!target) return reply('Pick an update channel first with `/updates setup`.');
    if (!(await cooldown(env, 'test:' + gid, TEST_GAP))) return reply('One test every 30 seconds, please.');
    defer(ctx, env, i, async (dc) => {
      const r = await dc('POST', `/channels/${target}/messages`, { embeds: [src ? testEmbed(src) : GENERIC_TEST()], allowed_mentions: { parse: [] } });
      return { content: r.ok ? `✅ Test sent to <#${target}>.` : `❌ The test couldn't be posted in <#${target}>: ${explain(r)}.` };
    });
    return DEFERRED;
  }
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

async function listCommand(env, i, gid) {
  const g = await getGuild(env, gid);
  const games = (await serverGames(env, gid)).filter((x) => x.enabled);
  if (!g && !games.length) return reply('Nothing set up here yet. A server manager can start with `/updates setup`.');
  const lines = games.map((x) => `• **${safe(x.short || x.name)}** → ${x.channel ? `<#${x.channel}>` : g?.channel_id ? `<#${g.channel_id}>` : '_no channel_'}${x.role ? ` · pings <@&${x.role}>` : ''}${x.problem ? ' · ⚠️ source unreachable' : ''}`);
  let text = `**Update channel:** ${g?.channel_id ? `<#${g.channel_id}>` : '_none: `/updates setup`_'}\n**Games on (${games.length}):**\n${lines.join('\n') || '_none: `/updates games`_'}`;
  if (canManage(i)) {
    const f = await failuresOf(env, { guild: gid }, 3);
    if (f.length) text += '\n**Recent problems:**\n' + f.map((x) => `• <t:${Math.floor(x.at / 1000)}:R> ${x.error}`).join('\n');
  }
  return reply(clip(text, 1900));
}

async function dmCommand(env, i, o, uid, gid, site) {
  await ensureDmUser(env, uid);
  if (o.game?.value) {
    const games = await userGames(env, uid, gid);
    const gm = games.find((x) => x.id === o.game.value) || games.find((x) => x.name.toLowerCase() === String(o.game.value).toLowerCase());
    if (!gm) return reply('Pick a game from the list (start typing its name).');
    await setDm(env, uid, gm.id, !gm.enabled);
    return reply(!gm.enabled ? `\u{1f514} You'll get **${safe(gm.name)}** updates in your DMs. (Keep DMs open to the bot.)` : `\u{1f515} No more **${safe(gm.name)}** DMs.`);
  }
  const m = await dmMessage(env, uid, gid);
  const comps = [...m.components];
  if (env.LINK_SECRET && comps.length < 5) {
    const u = await env.DB.prepare('SELECT link_gen FROM dm_users WHERE user_id = ?1').bind(uid).first();
    const url = `${site}/me#t=${await makeLink(env.LINK_SECRET, { kind: 'u', id: uid, by: uid, gen: u?.link_gen || 0 })}`;
    comps.push({ type: 1, components: [{ type: 2, style: 5, label: 'Open my page', url }] });
  }
  return reply(m.content, { components: comps });
}

// ---- the select menus
async function component(env, i) {
  const m = /^([gd]):(cat|own):(\d)$/.exec(i.data?.custom_id || '');
  if (!m) return updateMsg('This menu is out of date. Run the command again.', { components: [] });
  const [, kind, group, n] = m, uid = userOf(i), gid = i.guild_id || null;
  const picked = new Set(Array.isArray(i.data.values) ? i.data.values : []);
  if (kind === 'g') {
    if (!gid) return updateMsg('This menu is out of date.', { components: [] });
    if (!canManage(i)) return reply(NEED_MANAGE);
    await ensureGuild(env, gid, textChannelHere(i));
    const part = partOf(await serverGames(env, gid), group, Number(n));
    await setEnabledMany(env, gid, Object.fromEntries(part.map((g) => [g.id, picked.has(g.id)])));
    return updateMsg('', await gamesMessage(env, gid));
  }
  await ensureDmUser(env, uid);
  const part = partOf(await userGames(env, uid, gid), group, Number(n));
  await setDmMany(env, uid, Object.fromEntries(part.map((g) => [g.id, picked.has(g.id)])));
  const msg = await dmMessage(env, uid, gid);
  const link = i.message?.components?.find((r) => r.components?.[0]?.type === 2); // keep the "Open my page" button
  return updateMsg(msg.content, { components: link ? [...msg.components, link] : msg.components });
}

// ---- autocomplete: games by name; Steam games from the Steam store search
async function autocomplete(env, i) {
  const { sub, o } = optsOf(i);
  const focused = Object.values(o).find((x) => x.focused);
  const q = String(focused?.value || '').trim().toLowerCase();
  const choices = (list) => ({ type: 8, data: { choices: list.slice(0, 25) } });
  if (focused?.name === 'steam') {
    if (q.length < 2) return choices(CATALOG.filter((g) => g.kind === 'steam' && !g.builtin).map((g) => ({ name: `${g.name} (${g.cfg.appid}) · in the catalogue`, value: String(g.cfg.appid) })));
    const hits = await steamSearch(q, makeNet({ timeout: 2000 })).catch(() => []);
    const list = hits.map((h) => ({ name: clip(`${h.name} (${h.appid})${BY_APPID.has(h.appid) ? ' · in the catalogue' : ''}`, 100), value: String(h.appid) }));
    if (/^\d{1,10}$/.test(q) && !list.some((x) => x.value === q)) list.unshift({ name: `Steam app ${q}`, value: q });
    return choices(list);
  }
  if (focused?.name === 'game') {
    const uid = userOf(i), gid = i.guild_id || null;
    const games = sub === 'dm' ? await userGames(env, uid, gid) : gid ? await serverGames(env, gid) : [];
    const list = games.filter((g) => !q || g.name.toLowerCase().includes(q) || g.id.includes(q) || (g.short || '').toLowerCase().includes(q))
      .sort((a, b) => (b.enabled - a.enabled) || a.name.localeCompare(b.name))
      .map((g) => ({ name: clip(`${g.name}${g.enabled ? (sub === 'dm' ? ' · on in your DMs' : ' · on') : ''}`, 100), value: g.id }));
    return choices(list);
  }
  return choices([]);
}

const HELP = (env) => [
  '**PatchPing** posts a message when a game gets an update: Fortnite, VALORANT, CS2, Deadlock, Minecraft, League of Legends, Roblox, many Steam games, and any Steam game or RSS / Atom feed you add.',
  '',
  '**For server managers** (Manage Server):',
  '`/updates setup` pick the channel · `/updates games` turn games on or off · `/updates add` add any Steam game or a feed',
  '`/updates channel` a game\'s own channel · `/updates ping` mention a role · `/updates test` send a test · `/updates web` manage it all on the website',
  '**For everyone:** `/updates list` what this server follows · `/updates dm` updates in your DMs',
  '',
  `Add the bot to another server: ${inviteUrl(env.APP_ID)}`,
].join('\n');
