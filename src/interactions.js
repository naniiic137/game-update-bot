// /updates: every answer is ephemeral (only the person who asked sees it). Work that calls the web or Discord is
// deferred (Discord wants an answer within 3 seconds) and finished in ctx.waitUntil by editing the first answer.
//
// Who can do what (05/12, the owner: "no one else can use it or configure it unless he's an admin"):
//   in a server  only people with Manage Server or Administrator, for EVERY command, menu, button and autocomplete.
//                (/updates is registered with default_member_permissions = Manage Server, so members don't even see it;
//                if a server owner shows it to others in Server Settings > Integrations, this check still says no.)
//   in DMs       everyone: /updates dm (their own DM updates), /updates test where:dm (a test DM), /updates latest
//                (the latest update of each of their DM games, again) and /updates help.
//   the game picker's staff role (05/12) may also use /updates picks (a member's picks), and nothing else.
import { makeDiscord, editOriginal, explain, CANNOT_DM } from './discord.js';
import { ALL, makeIo, panelConfig, getPanel, savePanel, postPanel, refreshPanel, forgetSomewhere, makeChannel, makeRoles, getPicks, setPicksSomewhere, repairSomewhere, repairText, permsHelp, missingOf, LOCK_GRACE, isLocked, setDmFor, setPingsFor, pickerChannelFlow, OPEN_ID } from './panel.js';
import { helpPage, HELP_PAGES } from './help.js';
import { madePlan, cleanText } from './cleanup.js';
import { serverSwitches, setServerSwitches, switchesText, switchesHelp, isOwner, leaveConfirm, leaveServer, LEAVE_ID, LEAVE_NO, KEEP_DAYS } from './server.js';
import { parseEmoji } from './emoji.js';
import { makeNet, steamSearch } from './sources.js';
import { testEmbed, GENERIC_TEST, DM_TEST_TEXT, GENERIC_DM_TEST } from './embeds.js';
import { makeLink, LINK_MINUTES } from './links.js';
import { LATEST, planServer, planDm, resend, summaryText } from './latest.js';
import { BY_ID, BY_APPID, CATALOG } from './catalog.js';
import { PERMS, PERM_NAMES, inviteUrl, userInstallUrl, siteOf } from './site.js';
import {
  ensureGuild, getGuild, setGuildChannel, serverGames, setSub, setEnabledMany, customCount, addGame, getSource,
  ensureDmUser, userGames, setDm, setDmMany, failuresOf, cooldown, LIMITS,
} from './store.js';
import { sendDm, dmsOff, setDmsOff, serverDmsOff, muteGame, unmuteGame, mutedList, gameName, OFF_TEXT, SERVER_OFF_TEXT, onButton, STOP_ID, ON_ID, SETTINGS_ID, UNMUTES_ID, muteId, unmuteId } from './dm.js';
import { clip, safe, parse, MINUTE } from './util.js';

const EPHEMERAL = 64, COLOR = 0x5865f2, TEXT = new Set([0, 5]);
export const TEST_GAP = 30000;

const reply = (content, extra = {}) => ({ type: 4, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] }, ...extra } });
const updateMsg = (content, extra = {}) => ({ type: 7, data: { content, allowed_mentions: { parse: [] }, ...extra } });
const DEFERRED = { type: 5, data: { flags: EPHEMERAL } };
const userOf = (i) => i.member?.user?.id || i.user?.id || null;
export const canManage = (i) => { try { const p = BigInt(i.member?.permissions || '0'); return (p & (PERMS.MANAGE_GUILD | PERMS.ADMINISTRATOR)) !== 0n; } catch { return false; } };
const installedHere = (i) => !!i.guild_id && (!i.authorizing_integration_owners || i.authorizing_integration_owners['0'] === i.guild_id);
const optsOf = (i) => { const sub = i.data?.options?.[0]; return { sub: sub?.name, o: Object.fromEntries((sub?.options || []).map((x) => [x.name, x])) }; };
// what the bot may do where the command was used (Discord sends it with every interaction); null = unknown
const appPerms = (i) => { try { return i.app_permissions != null ? BigInt(i.app_permissions) : null; } catch { return null; } };
const onOff = (b) => (b ? 'on' : 'off');
// the game picker's staff role: /updates picks and its menu only
async function staffMayPick(env, i) {
  const sub = i.data?.options?.[0]?.name;
  if (!((i.type === 2 && sub === 'picks') || (i.type === 3 && /^p:\d+$/.test(i.data?.custom_id || '')))) return false;
  const p = await getPanel(env, i.guild_id);
  return !!p?.staff_role_id && (i.member?.roles || []).includes(p.staff_role_id);
}
const textChannelHere = (i) => (i.channel && TEXT.has(i.channel.type) ? i.channel_id : null) || (i.channel ? null : i.channel_id) || null;
// the bot isn't in this server (its commands can still show here when a person added PatchPing for themselves)
const notHere = (env, gid) => reply("**PatchPing isn't in this server yet.** A server manager can add it with the button below, then run `/updates setup` again. (You can see its commands here because PatchPing is added to your account for DMs.)",
  { components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Add PatchPing to this server', url: `${inviteUrl(env.APP_ID)}&guild_id=${gid}&disable_guild_select=true` }] }] });
export const NOT_ADMIN = "**PatchPing is managed by this server's admins** (Manage Server or Administrator), so it only answers them here.\nYour own settings (your games, DMs on or off): use `/mysettings` (or `/updates dm` in your DMs with PatchPing).";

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
// their DM games: the text, the game menus (at most 5 rows) and their muted games ([{ id, name }]); dmView() lays
// out the rows (the menus first, then the buttons, then "Unmute" when there is room) and says what it had to leave out
async function dmMessage(env, uid, gid, { off = false, note = '', menus = null, muted = null, buttons = true, unmute = true } = {}) {
  const games = await userGames(env, uid, gid);
  muted = muted || (await mutedList(env, uid));
  const head = off ? '🔕 **DMs from PatchPing are off** (every server): nothing is sent to you. Your games below are kept for when you turn DMs back on.\n' : '';
  const mutedLine = muted.length ? `\n**Muted:** ${safe(clip(muted.map((x) => x.name).join(', '), 300))} (${unmute ? 'pick one under **Unmute a game** to get it back' : 'press **Undo** under its DM to get it back'})` : '';
  const sw = buttons ? 'Every DM has a **Stop these DMs** button.' : `Too many games for buttons here: \`/mysettings dms:${off ? 'on' : 'off'}\` turns all DMs ${off ? 'back on' : 'off'}.`;
  return {
    content: clip(`${note ? note + '\n' : ''}${head}**Your DM updates** (only you see this).\n**On:** ${onList(games)}${mutedLine}\nPick games in the menus. DMs only arrive while your DMs are open to the bot (you share a server with it, or you added it to your apps). ${buttons && !off ? 'Not sure? Press **Send me a test DM**. ' : ''}${sw}`, 1900),
    components: menus || gameMenus(games, 'd'),
  };
}
// DMs from PatchPing on or off (every server): the one button for it in the settings answers
const dmSwitch = (off) => (off ? { type: 2, style: 3, custom_id: ON_ID, label: 'Turn DMs back on', emoji: { name: '🔔' } } : { type: 2, style: 4, custom_id: STOP_ID, label: 'Stop all DMs', emoji: { name: '🔕' } });

// ---- entry point: → the JSON answer for Discord
export async function handleInteraction(env, i, ctx, origin) {
  if (i.type === 1) return { type: 1 };
  const gid = i.guild_id || null;
  // in a server: managers only, whatever was pressed or typed (an old message's menu or button included)
  // /games, its menu, and the picker's "Pick my games" button (m:open): for everyone (each person only ever changes
  // their own picks)
  // 08/12: /mysettings is the same place (games, DMs on or off), and the buttons under every DM ("dm:...", pressed in
  // DMs: no server) and a person's own DM games (menus "d:...", the test DM button) are for everyone too: each
  // only ever changes the settings of the person who pressed it
  const cid = i.type === 3 ? i.data?.custom_id || '' : '';
  if (i.type === 2 && (i.data?.name === 'games' || i.data?.name === 'mysettings')) return gamesCommand(env, i, origin, ctx);
  // round 2: /help (everyone) and its section buttons (h:members, h:staff, h:settings), and the leave confirm buttons
  // (lv:..., their own check: the person who presses must manage the server, or be the bot's owner)
  if (i.type === 2 && i.data?.name === 'help') return reply('', helpPage(gid && canManage(i) ? 'staff' : 'members', { invite: inviteUrl(env.APP_ID) }));
  const hp = /^h:(\w+)$/.exec(cid);
  if (hp && HELP_PAGES.some(([p]) => p === hp[1])) return updateMsg('', helpPage(hp[1], { invite: inviteUrl(env.APP_ID) }));
  if (cid.startsWith('lv:')) return leaveButton(env, i, ctx);
  if (cid === OPEN_ID) return gamesCommand(env, i, origin, ctx);
  if (/^m:(pick|dm|ping)$/.test(cid)) return memberComponent(env, i, ctx);
  if (cid === MY_DM_ID) return reply('', await dmView(env, userOf(i), gid, siteOf(env, origin)));
  if (cid.startsWith('dm:')) return dmButton(env, i, origin);
  if (cid === 'dmtest' || /^d:(cat|own):\d$/.test(cid)) return component(env, i, ctx, origin);
  const ownerLeave = i.type === 2 && i.data?.name === 'updates' && i.data?.options?.[0]?.name === 'leave' && isOwner(env, userOf(i));
  if (gid && !canManage(i) && !ownerLeave && !(await staffMayPick(env, i))) return i.type === 4 ? { type: 8, data: { choices: [] } } : reply(NOT_ADMIN);
  if (i.type === 4) return autocomplete(env, i);
  if (i.type === 3) return component(env, i, ctx, origin);
  if (i.type !== 2 || i.data?.name !== 'updates') return reply('Unknown command.');
  const { sub, o } = optsOf(i);
  const uid = userOf(i);
  const site = siteOf(env, origin);

  if (sub === 'help') return reply('', helpPage('staff', { invite: inviteUrl(env.APP_ID) }));
  if (sub === 'dm') return dmCommand(env, i, o, uid, gid, site);
  if (sub === 'test' && o.where?.value === 'dm') return dmTestCommand(env, i, ctx, o, uid, gid, site);
  if (sub === 'latest' && !gid) return latestDm(env, i, ctx, o, uid, site);

  // everything else is about a server
  if (!gid) return reply('This works in a server, for its admins. Here you can use `/updates dm` (your DM updates), `/updates test where:dm` (a test DM), `/updates latest` (the latest update of your DM games, again) and `/updates help`.');
  if (!installedHere(i)) return notHere(env, gid);
  if (sub === 'list') return listCommand(env, i, gid);
  if (sub === 'server') return serverCommand(env, i, ctx, o, gid);
  if (sub === 'leave') return reply('', leaveConfirm(gid, await madePlan(env, gid)));
  if (sub === 'latest') return latestCommand(env, i, ctx, o, gid, site);

  if (sub === 'setup' && o.create?.value) return setupCreate(env, i, ctx, o, gid);
  if (sub === 'panel') return panelCommand(env, i, ctx, o, gid);
  if (sub === 'picks') return picksCommand(env, i, o, gid);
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
  if (sub === 'ping' && o.game?.value === ALL) return allRoleCommand(env, i, ctx, o, gid);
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
    if (o.make?.value) return makeRoleCommand(env, i, ctx, o, gid, gm);
    const role = o.role ? i.data.resolved?.roles?.[o.role.value] : null;
    if (role && role.id === gid) return reply("Use a role, not @everyone.");
    if (role && role.managed) return reply("That role belongs to a bot or integration: pick another one.");
    await setSub(env, gid, gm.id, { role: role ? role.id : null });
    ctx.waitUntil(refreshPanel(makeIo(env, makeDiscord(env)), gid).catch((e) => console.error('picker refresh', e?.message || e))); // the game picker shows the new role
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
const MENTIONABLE_NOTE = "\nThe new roles can be mentioned by anyone (that's how the bot can ping them). To keep that for PatchPing only, give it **Mention @everyone, @here and All Roles** and switch off **Allow anyone to @mention this role** on each.";

// ---- /updates setup create:True: "make it for me" (05/12): a #game-updates channel members can read and react in,
// never type in; it becomes the update channel
async function setupCreate(env, i, ctx, o, gid) {
  if (o.channel) return reply('Give **either** `channel` (a channel you have) **or** `create:True` (a new one).');
  const perms = appPerms(i);
  const miss = missingOf(perms, ['MANAGE_CHANNELS']);
  if (miss.length) { const h = permsHelp(env, gid, miss, 'make a channel'); return reply(h.content, { components: h.components }); }
  defer(ctx, env, i, async (dc) => {
    const r = await makeChannel(makeIo(env, dc), gid, { category: !!o.category?.value, perms });
    if (!r.ok) return r.missing ? permsHelp(env, gid, r.missing, 'make the channel') : { content: `❌ The channel couldn't be made: ${r.error}.` };
    if (!r.existed) await dc('POST', `/channels/${r.channel}/messages`, { embeds: [{ title: '✅ Game updates will be posted here', description: 'Members can read and react here, not type. Pick your games on the game picker when it is posted.', color: COLOR }], allowed_mentions: { parse: [] } });
    const m = await gamesMessage(env, gid);
    return { content: `✅ ${r.existed ? 'Your update channel is still' : 'Made'} <#${r.channel}>${r.category ? ' (in a new "Game updates" category)' : ''}: members can read and react there, but not type or make threads. Updates go there now.\nNext: pick games below, then \`/updates panel\` posts the game picker (it makes the roles too).\n` + m.content, components: m.components };
  });
  return DEFERRED;
}

// ---- /updates ping game:X make:True: a new role "X updates" for that game
function makeRoleCommand(env, i, ctx, o, gid, gm) {
  if (o.role) return reply('Give **either** `role` (a role you have) **or** `make:True` (a new one).');
  const perms = appPerms(i);
  const miss = missingOf(perms, ['MANAGE_ROLES']);
  if (miss.length) { const h = permsHelp(env, gid, miss, 'make a role'); return reply(h.content, { components: h.components }); }
  defer(ctx, env, i, async (dc) => {
    const io = makeIo(env, dc);
    const r = await makeRoles(io, gid, { games: [gm], perms });
    if (r.missing) return permsHelp(env, gid, r.missing, 'make the role');
    const id = r.roles[gm.id];
    if (!id) return { content: `❌ The role couldn't be made: ${r.failed[0] || r.error || 'Discord refused'}.` };
    await refreshPanel(io, gid);
    return { content: `✅ **${safe(gm.name)}** updates will mention <@&${id}>${r.reused.length ? ' (a role with that name was already there)' : ''}.` + (gm.enabled ? '' : ' (The game is off: turn it on with `/updates games`.)') + (r.made.length && r.mentionable ? MENTIONABLE_NOTE : '') };
  });
  return DEFERRED;
}

// ---- /updates ping game:All games: the game picker's All role (update posts mention it with every game's role)
async function allRoleCommand(env, i, ctx, o, gid) {
  await ensureGuild(env, gid, textChannelHere(i));
  if (o.make?.value) {
    if (o.role) return reply('Give **either** `role` **or** `make:True`.');
    const perms = appPerms(i), miss = missingOf(perms, ['MANAGE_ROLES']);
    if (miss.length) { const h = permsHelp(env, gid, miss, 'make a role'); return reply(h.content, { components: h.components }); }
    defer(ctx, env, i, async (dc) => {
      const io = makeIo(env, dc);
      const r = await makeRoles(io, gid, { all: true, perms });
      if (r.missing) return permsHelp(env, gid, r.missing, 'make the role');
      if (!r.roles[ALL]) return { content: `❌ The role couldn't be made: ${r.failed[0] || r.error || 'Discord refused'}.` };
      await refreshPanel(io, gid);
      return { content: `✅ The **All games** role is <@&${r.roles[ALL]}>: everyone who picks All games on the game picker gets it, and update posts mention it.` + (r.made.length && r.mentionable ? MENTIONABLE_NOTE : '') };
    });
    return DEFERRED;
  }
  const role = o.role ? i.data.resolved?.roles?.[o.role.value] : null;
  if (role && (role.id === gid || role.managed)) return reply('Pick a normal role (not @everyone, not a bot\'s role).');
  await savePanel(env, gid, { all_role_id: role ? role.id : null });
  ctx.waitUntil(refreshPanel(makeIo(env, makeDiscord(env)), gid).catch((e) => console.error('picker refresh', e?.message || e)));
  return reply(role ? `✅ The **All games** role is now <@&${role.id}>.` : '✅ No **All games** role any more (the game picker hides it).');
}

// ---- /updates panel: settings (lock, DM me, ping All, staff role), then post the game picker or update it in place
async function panelCommand(env, i, ctx, o, gid) {
  const patch = {};
  if (o.lock) patch.lock = o.lock.value === 'on';
  if (o.dm) patch.dm = o.dm.value === 'on';
  if (o.ping_all) patch.ping_all = o.ping_all.value === 'on';
  if (o.button) patch.button = o.button.value === 'on';
  if (o.staff) {
    const role = i.data.resolved?.roles?.[o.staff.value];
    if (!role || role.id === gid || role.managed) return reply("Pick a normal role for the staff (not @everyone, not a bot's role).");
    patch.staff_role_id = role.id;
  }
  const chosen = o.channel ? i.data.resolved?.channels?.[o.channel.value] : null;
  if (o.channel && (!chosen || !TEXT.has(chosen.type))) return reply('Pick a text or announcement channel.');
  const create = !!o.create?.value; // 06/12: the picker's own channel at the top
  if (create && o.channel) return reply('Give **either** `channel` (a channel you have) **or** `create:True` (its own new channel).');
  const perms = appPerms(i);
  if (create) { const miss = missingOf(perms, ['MANAGE_CHANNELS']); if (miss.length) { const h = permsHelp(env, gid, miss, 'make the picker channel'); return reply(h.content, { components: h.components }); } }
  await ensureGuild(env, gid, null);
  const saved = await savePanel(env, gid, patch);
  const summary = `**Lock:** ${onOff(saved.lock)} · **DM me:** ${onOff(saved.dm)} · **Ping All:** ${onOff(saved.ping_all)} · **Pick my games button:** ${onOff(saved.button)}${saved.staff_role_id ? ` · **Staff:** <@&${saved.staff_role_id}>` : ''}`;
  defer(ctx, env, i, async (dc) => {
    await forgetSomewhere(env, gid);
    const io = makeIo(env, dc);
    const r = create ? await pickerChannelFlow(io, gid, { perms }) : await postPanel(io, gid, { channel: chosen?.id || null, perms, pin: true });
    if (!r.ok) {
      const what = create && !r.picker ? 'make the picker channel' : 'post the game picker';
      if (r.missing) { const h = permsHelp(env, gid, r.missing, what); return { ...h, content: `Saved: ${summary}\n\n` + h.content }; }
      return { content: `Saved: ${summary}\n❌ ${create && !r.picker ? "The picker channel couldn't be made" : "The game picker couldn't be posted"}: ${r.error}.` };
    }
    const lines = [`✅ Game picker ${r.created ? 'posted in' : 'updated in'} <#${r.channel}>: ${r.cfg.games.length} game${r.cfg.games.length === 1 ? '' : 's'}${r.cfg.allRole ? ' + All games' : ''}${r.cfg.dm ? ' + DM me' : ''}.`, summary];
    if (r.picker) {
      const where = r.picker.category ? 'its category' : "the server's channel list";
      lines.push(r.picker.existed ? `🎮 Its own channel is still <#${r.picker.channel}> (members read and react, never type).`
        : `🎮 Made <#${r.picker.channel}>${r.picker.top ? ` at the top of ${where}` : ''}: members read and react, never type.${r.picker.top ? '' : ` ⚠️ It couldn't be moved to the top (${r.picker.topError}): drag it there.`}`);
    }
    if (saved.dm && r.cfg.serverDmsOff) lines.push('ℹ️ **DM me** is on, but **DMs from this server are off**, so the picker hides it. `/updates server dms:on` shows it again.');
    if (r.pin?.ok) lines.push(`📌 Pinned in <#${r.channel}>: members find it under **Pins**.`);
    else if (r.pin?.note) lines.push(`📌 Not pinned: ${r.pin.note}.`);
    if (r.cfg.shared) lines.push(`ℹ️ The picker shares <#${r.channel}> with update posts, so each new post pushes it up. \`/updates panel create:True\` moves it to its own channel at the top (nothing moves until you run it).`);
    if (r.madeChannel) lines.push(`Made <#${r.madeChannel}> for it (members read and react, never type).`);
    if (r.made?.made.length) lines.push(`Made ${r.made.made.length} role${r.made.made.length === 1 ? '' : 's'}: ${clip(r.made.made.join(', '), 600)}.` + (r.made.mentionable ? MENTIONABLE_NOTE : ''));
    if (r.made?.failed.length) lines.push(`⚠️ Some roles couldn't be made: ${clip(r.made.failed.join('; '), 400)}`);
    if (r.cfg.left.length) lines.push(`⚠️ Discord allows 20 reactions on a message, so ${clip(r.cfg.left.map((x) => x.short || x.name).join(', '), 400)} ${r.cfg.left.length === 1 ? "isn't" : "aren't"} on it. Hide some games from the picker on the website (\`/updates web\`).`);
    if (r.warn.length) lines.push(`⚠️ Without **${r.warn.join(', ')}** PatchPing can't tidy members' reactions (the lock, picking every game). Re-invite it from \`/updates help\` to add it.`);
    if (r.sync && r.sync.ok === false && r.sync.error) lines.push(`⚠️ Some of the picker's reactions couldn't be added: ${r.sync.error}.`);
    if (saved.lock) lines.push(`🔒 Members get ${LOCK_GRACE / MINUTE} minutes from their first reaction, then their picks are final. Staff change them with \`/updates picks\` or on the website.`);
    if (o.repair?.value) { const rp = await repairSomewhere(makeIo(env, dc), gid); lines.push(`🔧 **Repair:** ${repairText(rp)}`); }
    return { content: clip(lines.join('\n'), 1900) };
  });
  return DEFERRED;
}

// ---- /updates picks member:@x: their picks, and a menu to change them (admins and the staff role)
function picksMessage(cfg, row, uid) {
  const picks = new Set(parse(row?.picks, []));
  const names = picks.has(ALL) ? 'All games' : cfg.games.filter((x) => picks.has(x.id)).map((x) => x.short || x.name).join(', ') || 'nothing yet';
  const lockedNow = cfg.lock && row?.first_at != null && Date.now() - row.first_at >= LOCK_GRACE;
  const emoji = (s) => { const e = parseEmoji(s); return e ? (e.id ? { id: e.id, name: e.name, animated: e.animated } : { name: e.name }) : undefined; };
  const options = [...cfg.games.map((x) => ({ label: clip(x.short || x.name, 100), value: x.id, emoji: emoji(x.emoji), default: picks.has(x.id) }))];
  if (cfg.allRole) options.push({ label: 'All games', value: ALL, emoji: emoji(cfg.allEmoji), description: 'Every game (instead of picking them one by one)', default: picks.has(ALL) });
  return {
    content: `**<@${uid}>'s picks:** ${safe(names)}${row?.dm ? ' · DMs on' : ''}${lockedNow ? ' · 🔒 locked' : ''}${row?.by_staff ? ` · last changed by <@${row.by_staff}>` : ''}\nChange them below (their roles follow; their reactions that no longer match are removed: Discord never lets a bot react for someone). Picking every game puts them on All games.`,
    components: options.length ? [{ type: 1, components: [{ type: 3, custom_id: `p:${uid}`, min_values: 0, max_values: Math.min(25, options.length), placeholder: 'Their games', options: options.slice(0, 25) }] }] : [],
  };
}
async function picksCommand(env, i, o, gid) {
  const uid = o.member?.value;
  const u = i.data.resolved?.users?.[uid];
  if (!uid) return reply('Pick a member.');
  if (u?.bot) return reply("Bots don't pick games.");
  const cfg = await panelConfig(env, gid);
  if (!cfg.message) return reply('There is no game picker here yet: an admin posts it with `/updates panel`.');
  return reply('', picksMessage(cfg, await getPicks(env, gid, uid), uid));
}

// ---- /games (everyone): their own picks, with the same roles and rules as the picker's reactions (it IS the same
// data: reacting changes what /games shows, and /games removes their reactions that no longer match)
const LOCKED_TEXT = "🔒 **Your picks are locked by the server's staff.** Ask a moderator to change them. (Turning DMs on or off below still works: that's your inbox.)";
const MY_DM_ID = 'm:mydm'; // "My DM games": their DM games menu, from a server's settings answer
const emojiOf = (s) => { const e = parseEmoji(s); return e ? (e.id ? { id: e.id, name: e.name, animated: e.animated } : { name: e.name }) : undefined; };
// /mysettings (and /games, "Pick my games") in a server with a game picker: their games here, what All games means,
// "DM me my games" for this server, DMs from PatchPing on or off (every server), their DM games
function memberMessage(cfg, row, { locked = false, note = '', off = false } = {}) {
  const picks = new Set(parse(row?.picks, []));
  const names = picks.has(ALL) ? 'All games' : cfg.games.filter((x) => picks.has(x.id)).map((x) => x.short || x.name).join(', ') || 'none yet';
  const options = cfg.games.map((x) => ({ label: clip(x.short || x.name, 100), value: x.id, emoji: emojiOf(x.emoji), default: picks.has(x.id) }));
  if (cfg.allRole) options.push({ label: 'All games', value: ALL, emoji: emojiOf(cfg.allEmoji), description: 'Every update, every game', default: picks.has(ALL) });
  const rows = [{ type: 1, components: [{ type: 3, custom_id: 'm:pick', min_values: 0, max_values: options.length, placeholder: locked ? 'Locked by the staff' : 'Pick your games (add or remove)', disabled: locked, options }] }];
  const quiet = !!row?.pings_off; // round 2: "Ping me here" off
  const buttons = [];
  if (cfg.dm) buttons.push({ type: 2, custom_id: 'm:dm', style: row?.dm ? 3 : 2, label: `DM me my games: ${row?.dm ? 'on' : 'off'}${row?.dm && off ? ' (paused)' : ''}`, emoji: emojiOf(cfg.dmEmoji) });
  buttons.push(dmSwitch(off), { type: 2, custom_id: MY_DM_ID, style: 2, label: 'My DM games', emoji: { name: '📬' } });
  buttons.push({ type: 2, custom_id: 'm:ping', style: quiet ? 2 : 3, label: `Ping me here: ${quiet ? 'off' : 'on'}`, emoji: { name: quiet ? '🔕' : '🔔' } }); // round 2
  rows.push({ type: 1, components: buttons });
  const how = locked ? LOCKED_TEXT : `Pick in the menu to add or remove games: you get each game's role, and its updates ping you here.${cfg.allRole ? ' Picking every game puts you on **All games**.' : ''}${cfg.lock ? ` 🔒 Your picks are final ${LOCK_GRACE / MINUTE} minutes after your first pick.` : ''}`;
  const all = cfg.allRole ? `\n${emojiShowSafe(cfg.allEmoji)} **All games** = one role for every game on this server's picker: every update here pings you.` : '';
  const pings = quiet ? "\n🔕 **Ping me here: off**: you don't hold this server's game roles, so its posts don't ping you. Your picks are kept: turn it on to get the roles back."
    : `\n🔔 **Ping me here: on**: your game roles ping you here.${cfg.pingsOff ? " (The staff turned pings off in this server for now, so posts ping nobody.)" : ''} Press **Ping me here** to stop all pings here and keep your picks.`;
  const dms = `\n**DMs from PatchPing:** ${off ? '🔕 off, from every server (nothing is sent to you)' : '🔔 on'}${cfg.dm ? ` · **This server's games in your DMs:** ${row?.dm ? 'on' : 'off'}` : cfg.serverDmsOff ? " · **DMs from this server:** off (the staff's choice)" : ''}`;
  return { content: clip(`${note ? note + '\n' : ''}**Your games here** (only you see this): ${safe(names)}${row?.dm ? ' · 📩 in your DMs too' : ''}\n${how}${all}${pings}${dms}`, 1900), components: rows };
}
const emojiShowSafe = (s) => { const e = parseEmoji(s); return !e ? '⭐' : e.id ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : e.name; };
// a server without game roles: only their DM settings
function noPickerMessage(manager, off) {
  const text = manager ? "No game has a role here yet, so there's nothing to pick. Post the game picker with `/updates panel` (it makes the roles)."
    : "This server hasn't set up game roles yet, so there's nothing to pick here. Ask an admin (they run `/updates panel`). You can still get updates in your DMs: press **My DM games**.";
  return { content: `${text}\n**DMs from PatchPing:** ${off ? '🔕 off, from every server' : '🔔 on'}`, components: [{ type: 1, components: [dmSwitch(off), { type: 2, custom_id: MY_DM_ID, style: 2, label: 'My DM games', emoji: { name: '📬' } }] }] };
}
// what /mysettings shows here and now: { content, components } (a server: their picks there; DMs: their DM games)
// dmGames: the answer being redrawn is their DM games ("My DM games"), so it stays that
const NOT_HERE_NOTE = "PatchPing isn't in this server, so there are no game roles to pick here. These are your DM settings.";
async function settingsView(env, i, origin, note = '', { dmGames = false } = {}) {
  const gid = i.guild_id || null, uid = userOf(i), off = await dmsOff(env, uid);
  if (gid && !installedHere(i)) return dmView(env, uid, null, siteOf(env, origin), { off, note: [note, NOT_HERE_NOTE].filter(Boolean).join('\n') });
  if (!gid || dmGames) return dmView(env, uid, gid, siteOf(env, origin), { off, note });
  const cfg = await panelConfig(env, gid);
  if (!cfg.games.length) { const m = noPickerMessage(canManage(i), off); return { ...m, content: (note ? note + '\n' : '') + m.content }; }
  const row = await getPicks(env, gid, uid);
  const staff = canManage(i) || (!!cfg.staffRole && (i.member?.roles || []).includes(cfg.staffRole));
  return memberMessage(cfg, row, { locked: isLocked(cfg, row) && !staff, note, off });
}
// also /mysettings and the picker's "Pick my games" button (m:open): the same private answer, as a new private
// message (the picker itself never changes)
async function gamesCommand(env, i, origin, ctx) {
  const gid = i.guild_id || null, uid = userOf(i);
  // /mysettings dms:on|off: all DMs from PatchPing on or off, as a command too (for when there's no room for the button)
  const dms = i.type === 2 ? (i.data?.options || []).find((x) => x.name === 'dms')?.value : null;
  let note = '';
  if (dms === 'on' || dms === 'off') {
    await setDmsOff(env, uid, dms === 'off');
    note = dms === 'off' ? "🔕 **Done: PatchPing won't DM you any more**, from any server. `/mysettings dms:on` turns them back on." : '🔔 **DMs from PatchPing are on again.**';
  }
  // round 2: /mysettings pings:on|off = "Ping me here" (this server)
  const pings = i.type === 2 ? (i.data?.options || []).find((x) => x.name === 'pings')?.value : null;
  if (pings === 'on' || pings === 'off') {
    if (!gid || !installedHere(i)) note = [note, '**Ping me here** is about one server: use `/mysettings pings:' + pings + '` in that server.'].filter(Boolean).join('\n');
    else {
      const cfg = await panelConfig(env, gid);
      if (cfg.games.length || cfg.allRole) {
        if (!(await pingGap(env, gid, uid))) return reply(PING_WAIT);
        const name = i.member?.nick || i.member?.user?.global_name || i.member?.user?.username || null;
        defer(ctx, env, i, async (dc) => { const m = await pingsAnswer(env, makeIo(env, dc), cfg, i, pings === 'off', name); return note ? { ...m, content: clip(note + '\n' + m.content, 1900) } : m; });
        return DEFERRED;
      }
      note = [note, "This server has no game roles yet, so it can't ping you (nothing to switch)."].filter(Boolean).join('\n');
    }
  }
  if (!gid) {
    if (i.type === 3) return reply('This button is out of date. Run `/mysettings` again.');
    await ensureDmUser(env, uid);
    return reply('', await dmView(env, uid, null, siteOf(env, origin), { note })); // in DMs: their DM games
  }
  return reply('', await settingsView(env, i, origin, note)); // (a server without PatchPing in it: their DM settings)
}
async function memberComponent(env, i, ctx) {
  const gid = i.guild_id || null, uid = userOf(i);
  if (!gid) return reply('This menu is out of date. Run `/mysettings` again.');
  const cfg = await panelConfig(env, gid);
  if (!cfg.games.length) return reply("This server has no game roles any more. Ask an admin.");
  const row = await getPicks(env, gid, uid);
  const staff = canManage(i) || (!!cfg.staffRole && (i.member?.roles || []).includes(cfg.staffRole));
  const name = i.member?.nick || i.member?.user?.global_name || i.member?.user?.username || null;
  if (i.data.custom_id === 'm:pick') {
    if (isLocked(cfg, row) && !staff) return updateMsg('', memberMessage(cfg, row, { locked: true, off: await dmsOff(env, uid) }));
    const values = Array.isArray(i.data.values) ? i.data.values.map(String) : [];
    defer(ctx, env, i, async (dc) => {
      const io = makeIo(env, dc);
      const r = await setPicksSomewhere(io, gid, uid, values, { name });
      const now = await getPicks(env, gid, uid);
      const swapped = r.picks?.includes(ALL) && !values.includes(ALL);
      const note = `✅ Saved.${swapped ? ' You picked every game, so you are on **All games** instead (one role, every update).' : ''}${r.failed?.length ? " ⚠️ Some roles couldn't be changed: tell an admin (PatchPing needs Manage Roles, and its role above the game roles)." : ''}`;
      return memberMessage(cfg, now, { note, locked: isLocked(cfg, now) && !staff, off: await dmsOff(env, uid) });
    });
    return { type: 6 };
  }
  if (i.data.custom_id === 'm:ping') { // round 2: "Ping me here" on or off (not bound by the lock: it's their own pings)
    const off = !row?.pings_off;
    if (!(await pingGap(env, gid, uid))) return reply(PING_WAIT);
    defer(ctx, env, i, async (dc) => pingsAnswer(env, makeIo(env, dc), cfg, i, off, name));
    return { type: 6 };
  }
  // m:dm: "DM me my games" on or off (not bound by the lock: it's their own DMs)
  const on = !row?.dm;
  defer(ctx, env, i, async (dc) => {
    const io = makeIo(env, dc);
    const r = await setDmFor(io, cfg, uid, on, { name });
    if (!on && cfg.message && cfg.channel) { io.q.removeUser(cfg.channel, cfg.message, cfg.dmEmoji, uid); await io.q.idle(); } // their 📩 reaction follows
    const now = await getPicks(env, gid, uid);
    const note = r.off ? '🔕 **Your DMs from PatchPing are off** (every server), so this stays off. Press **Turn DMs back on** first, then this button.'
      : r.serverOff ? "🔕 **DMs from this server are off** (the staff's choice), so this stays off. Your own DM games (**My DM games**) still come."
      : !r.ok ? (r.closed ? '❌ **Your DMs are closed to PatchPing**, so DMs stay off. Allow direct messages from this server (its Privacy Settings), then press the button again.' : `❌ The DM couldn't be sent: ${r.why}. DMs stay off.`)
        : on ? '✅ DMs on: PatchPing just sent you a short DM, and the games you pick will come to your DMs too.' : '✅ DMs off for these games.';
    return memberMessage(cfg, now, { note, locked: isLocked(cfg, now) && !staff, off: await dmsOff(env, uid) });
  });
  return { type: 6 };
}

// one "Ping me here" change per member and server every few seconds: a quick second press would race the first one's
// role call (the roles are read from Discord each time, so a change after the wait always ends right)
export const PING_GAP = 5000;
const PING_WAIT = '⏳ One moment: your last **Ping me here** change is still being made. Try again in a few seconds.';
const pingGap = (env, gid, uid) => cooldown(env, `pingme:${gid}:${uid}`, PING_GAP);
// round 2: "Ping me here" switched (the button, or /mysettings pings:on|off) → their settings answer, with what happened.
// Their roles change in one call (src/panel.js setPingsFor); what Discord didn't take yet is healed later.
async function pingsAnswer(env, io, cfg, i, off, name = null) {
  const uid = userOf(i);
  const r = await setPingsFor(io, cfg, uid, off, { roles: Array.isArray(i.member?.roles) ? i.member.roles : null, name });
  const now = await getPicks(env, cfg.gid, uid);
  const staff = canManage(i) || (!!cfg.staffRole && (i.member?.roles || []).includes(cfg.staffRole));
  const blocked = r.failed.some((f) => f.why === 'perms' || f.why === 'gone');
  const note = blocked ? `⚠️ Saved, but Discord didn't let PatchPing ${off ? 'take your game roles away' : 'give your game roles back'}: tell an admin (PatchPing needs **Manage Roles**, and its role above the game roles).`
    : r.heal ? '⏳ Saved. Discord asked PatchPing to slow down, so your roles follow within a few minutes (PatchPing keeps trying).'
      : off ? "🔕 **Ping me here: off.** This server's game roles were taken away, so its update posts won't ping you. Your picks are kept."
        : '🔔 **Ping me here: on.** Your game roles are back, so update posts for your games ping you here again.';
  return memberMessage(cfg, now, { note, locked: isLocked(cfg, now) && !staff, off: await dmsOff(env, uid) });
}

// ---- 08/12: the buttons under every DM (src/dm.js), and the DM switch in /mysettings. They work in DMs (no
// server, i.user) and in servers (i.member). Pressed on a private settings answer: that answer is updated in place;
// pressed on a DM (an update, a test, the "DM me" hello): a new private answer with an Undo button.
async function dmButton(env, i, origin) {
  const uid = userOf(i), cid = i.data?.custom_id || '';
  if (!uid) return reply('Something went wrong. Please try again.');
  const inPlace = (Number(i.message?.flags || 0) & EPHEMERAL) !== 0;
  // the pressed answer is their DM games ("My DM games", /updates dm): redrawn as that, not as their server picks
  const dmGames = (i.message?.components || []).some((r) => (r.components || []).some((c) => /^d:(cat|own):\d$/.test(c.custom_id || '') || c.custom_id === 'dmtest' || c.custom_id === UNMUTES_ID));
  const settingsBtn = { type: 2, style: 2, custom_id: SETTINGS_ID, label: 'Change my games', emoji: { name: '⚙️' } };
  const answer = async (note, buttons) => (inPlace ? updateMsg('', await settingsView(env, i, origin, note, { dmGames })) : reply(note, { components: [{ type: 1, components: [...buttons, settingsBtn] }] }));
  if (cid === UNMUTES_ID) { // "Unmute a game" (the select in their DM games): only games they really muted
    const values = (Array.isArray(i.data.values) ? i.data.values.map(String) : []).slice(0, 25);
    const back = [];
    for (const sid of values) if (await unmuteGame(env, uid, sid)) back.push(sid);
    const names = (await Promise.all(back.map(async (sid) => gameName(sid, (await getSource(env, sid))?.name)))).join(', ');
    return updateMsg('', await settingsView(env, i, origin, back.length ? `🔔 Back in your DMs: **${safe(names)}**.` : 'Nothing to unmute.', { dmGames: true }));
  }
  if (cid === STOP_ID) {
    await setDmsOff(env, uid, true);
    return answer("🔕 **Done: PatchPing won't DM you any more**, from any server. Your games are kept, so you can turn DMs back on any time (the button below, or `/mysettings`).", [onButton().components[0]]);
  }
  if (cid === ON_ID) {
    await setDmsOff(env, uid, false);
    const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM dm_subs WHERE user_id = ?1').bind(uid).first())?.n || 0;
    return answer(`🔔 **DMs from PatchPing are on again.**${n ? '' : " You don't get any game in your DMs yet: press **Change my games**."}`, [{ type: 2, style: 4, custom_id: STOP_ID, label: 'Stop these DMs', emoji: { name: '🔕' } }]);
  }
  if (cid === SETTINGS_ID) {
    const view = await settingsView(env, i, origin, '', { dmGames });
    return inPlace ? updateMsg('', view) : reply('', view);
  }
  const m = /^dm:(mute|unmute):([\w:.-]{1,80})$/.exec(cid);
  if (!m) return reply('This button is out of date. Use `/mysettings`.');
  const sid = m[2];
  const src = BY_ID.has(sid) ? BY_ID.get(sid) : await getSource(env, sid);
  if (!src) return reply("That game isn't known any more. Use `/mysettings` to see your games.");
  const name = safe(gameName(sid, src.name));
  if (m[1] === 'mute') {
    await muteGame(env, uid, sid);
    return answer(`🔇 **${name} muted**: no more ${name} DMs. Your other games still come.`, [{ type: 2, style: 3, custom_id: unmuteId(sid), label: 'Undo', emoji: { name: '↩️' } }, { type: 2, style: 4, custom_id: STOP_ID, label: 'Stop all DMs', emoji: { name: '🔕' } }]);
  }
  if (!(await unmuteGame(env, uid, sid))) return reply(`**${name}** isn't muted. Use \`/mysettings\` to see your DM games.`); // an old Undo, pressed twice
  return answer(`🔔 **${name}** DMs are back on.`, [{ type: 2, style: 2, custom_id: muteId(sid), label: clip(`Mute ${gameName(sid, src.name)}`, 80), emoji: { name: '🔇' } }]);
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
  // round 2: "Pings in this server: off" holds for tests too
  const quiet = testPing && !!(await env.DB.prepare('SELECT pings_off FROM guilds WHERE id = ?1').bind(gid).first())?.pings_off;
  if (quiet) { note = () => '**Pings in this server are off**, so nobody was mentioned. Turn them on with `/updates server pings:on` (or the dashboard\'s Server switches).'; role = null; }
  else if (testPing && !role) note = (n) => `**No ping role is set for ${n}**, so nobody was mentioned. Pick one with \`/updates ping\` (or on the website).`;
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

// ---- /updates latest (06/12): each game's latest update again, marked as old (src/latest.js). No ping unless
// ping:True; where:here = all in this channel instead of each game's update channel. One per server a minute.
async function latestCommand(env, i, ctx, o, gid, site) {
  const where = o.where?.value === 'here' ? 'here' : 'channels', ping = !!o.ping?.value;
  const here = where === 'here' ? textChannelHere(i) : null;
  if (where === 'here') {
    if (!here) return reply('Use `where:here` in a text or announcement channel.');
    const miss = missingOf(appPerms(i), ['VIEW_CHANNEL', 'SEND_MESSAGES', 'EMBED_LINKS']);
    if (miss.length) return reply(`I can't post in this channel: PatchPing is missing ${miss.map((n) => `**${PERM_NAMES[n] || n}**`).join(', ')} here. Give it to PatchPing in this channel's settings, or leave out \`where:here\` to use each game's update channel.`);
  }
  const plan = await planServer(env, gid, { game: o.game?.value || null, where, here, ping });
  if (plan.error) return reply(plan.error);
  if (!(await cooldown(env, 'latest:' + gid, LATEST.gap))) return reply(`One re-send a minute per server, please (it posts a message per game). Try again in a minute.`);
  defer(ctx, env, i, async (dc) => ({ content: summaryText(await resend(env, dc, plan.items, { site }), { ping, where, pingsOff: plan.pingsOff }) }));
  return DEFERRED;
}
// in DMs with PatchPing: the person's DM games, to their DMs
async function latestDm(env, i, ctx, o, uid, site) {
  if (await dmsOff(env, uid)) return reply(OFF_TEXT, { components: [onButton()] });
  const plan = await planDm(env, uid, { game: o.game?.value || null });
  if (plan.error) return reply(plan.error);
  if (!(await cooldown(env, 'latest:u:' + uid, LATEST.gap))) return reply('One re-send a minute, please. Try again in a minute.');
  defer(ctx, env, i, async (dc) => ({ content: summaryText(await resend(env, dc, plan.items, { dm: uid, site }), { dm: true }) }));
  return DEFERRED;
}

// ---- a test DM to the person who asks (/updates test where:dm, the "Send me a test DM" button, the personal page)
async function dmTestCommand(env, i, ctx, o, uid, gid, site) {
  let src = null;
  if (o.game?.value) {
    const gm = findGame(await userGames(env, uid, gid), o.game.value);
    if (!gm) return reply('Pick a game from the list (start typing its name).');
    src = await sourceFor(env, gm.id);
  }
  if (await dmsOff(env, uid)) return reply(OFF_TEXT, { components: [onButton()] });
  if (gid && (await serverDmsOff(env, gid))) return reply(SERVER_OFF_TEXT); // round 2: used in a server whose DMs are off
  if (!(await cooldown(env, 'dmtest:' + uid, TEST_GAP))) return reply('One test DM every 30 seconds, please.');
  defer(ctx, env, i, async (dc) => testDmAnswer(await sendTestDm(env, dc, uid, src, site, Date.now(), gid)));
  return DEFERRED;
}
const testDmAnswer = (r) => (r.ok ? { content: '✅ Test DM sent: check your DMs with PatchPing.' } : r.off ? { content: OFF_TEXT, components: [onButton()] } : { content: '❌ ' + r.error });
// a test DM (through src/dm.js like every DM: nothing is sent while their DMs are off; server = the server it was asked
// from, whose "DMs from this server" switch is checked too) → { ok, off?, serverOff?, error?, closed? }
export async function sendTestDm(env, dc, uid, src = null, site = '', now = Date.now(), server = null) {
  const s = await sendDm(env, dc, uid, { content: DM_TEST_TEXT, embeds: [src ? testEmbed(src, now, site, 'in your DMs') : GENERIC_DM_TEST(now)], allowed_mentions: { parse: [] } }, { server });
  if (s.off) return { ok: false, off: true, error: OFF_TEXT };
  if (s.serverOff) return { ok: false, serverOff: true, error: SERVER_OFF_TEXT.replace(/^🔕 /, '') };
  if (!s.ok) return { ok: false, error: dmWhy(s.res, env), closed: isClosed(s.res) };
  // it worked: remember the DM channel, and lift a DM pause
  await env.DB.prepare('INSERT INTO dm_users (user_id, dm_channel_id, created_at) VALUES (?1, ?2, ?3) ON CONFLICT (user_id) DO UPDATE SET dm_channel_id = ?2, blocked_at = NULL').bind(uid, s.channel, now).run();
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
  const p = await getPanel(env, gid);
  const picker = p?.message_id ? `<#${p.channel_id}> · lock ${onOff(p.lock)} · DM me ${onOff(p.dm)}${p.all_role_id ? ` · All role <@&${p.all_role_id}>` : ''}` : '_none: `/updates panel`_';
  let text = `**Update channel:** ${g?.channel_id ? `<#${g.channel_id}>` : '_none: `/updates setup`_'}\n**Game picker:** ${picker}\n${switchesText({ dms: !g?.dms_off, pings: !g?.pings_off })} (\`/updates server\`)\n**Games on (${games.length}):**\n${lines.join('\n') || '_none: `/updates games`_'}`;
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
  return reply('', await dmView(env, uid, gid, site));
}
// their DM games (menus "d:..."), DMs on or off, their page, a test DM → { content, components }
async function dmView(env, uid, gid, site, { off, note = '' } = {}) {
  if (off === undefined) off = await dmsOff(env, uid);
  // rows: every game menu (never dropped), then the buttons, then "Unmute a game" while there is room (5 rows at most)
  const menus = gameMenus(await userGames(env, uid, gid), 'd'), muted = await mutedList(env, uid);
  const withButtons = menus.length < 5, withUnmute = muted.length > 0 && menus.length < 4;
  const m = await dmMessage(env, uid, gid, { off, note, menus, muted, buttons: withButtons, unmute: withUnmute });
  const comps = [...m.components];
  if (withUnmute) comps.push({ type: 1, components: [{ type: 3, custom_id: UNMUTES_ID, min_values: 1, max_values: Math.min(25, muted.length), placeholder: 'Unmute a game (back to your DMs)', options: muted.slice(0, 25).map((x) => ({ label: clip(x.name, 100), value: x.id, emoji: { name: '🔇' } })) }] });
  if (!withButtons) return { content: m.content, components: comps };
  const buttons = [];
  if (env.LINK_SECRET) {
    const u = await env.DB.prepare('SELECT link_gen FROM dm_users WHERE user_id = ?1').bind(uid).first();
    buttons.push({ type: 2, style: 5, label: 'Open my page', url: `${site}/me#t=${await makeLink(env.LINK_SECRET, { kind: 'u', id: uid, by: uid, gen: u?.link_gen || 0 })}` });
  }
  if (!off) buttons.push({ type: 2, style: 2, label: 'Send me a test DM', custom_id: 'dmtest', emoji: { name: '\u{1f9ea}' } });
  buttons.push(dmSwitch(off));
  comps.splice(menus.length, 0, { type: 1, components: buttons }); // the buttons right under the menus
  return { content: m.content, components: comps };
}

// ---- the select menus and buttons (in a server, handleInteraction already checked Manage Server)
async function component(env, i, ctx, origin) {
  const cid = i.data?.custom_id || '', uid = userOf(i), gid = i.guild_id || null;
  if (cid === 'dmtest') {
    if (await dmsOff(env, uid)) return reply(OFF_TEXT, { components: [onButton()] });
    if (!(await cooldown(env, 'dmtest:' + uid, TEST_GAP))) return reply('One test DM every 30 seconds, please.');
    defer(ctx, env, i, async (dc) => testDmAnswer(await sendTestDm(env, dc, uid, null, siteOf(env, origin))));
    return DEFERRED;
  }
  const pk = /^p:(\d{15,25})$/.exec(cid);
  if (pk) { // /updates picks: staff set a member's picks
    if (!gid) return reply('This menu is out of date. Run the command again.');
    const values = Array.isArray(i.data.values) ? i.data.values.map(String) : [];
    defer(ctx, env, i, async (dc) => {
      const io = makeIo(env, dc);
      const r = await setPicksSomewhere(io, gid, pk[1], values, { by: uid });
      const cfg = await panelConfig(env, gid);
      const msg = picksMessage(cfg, await getPicks(env, gid, pk[1]), pk[1]);
      const bad = r.failed?.length ? `\n⚠️ ${r.failed.length} role change${r.failed.length === 1 ? '' : 's'} failed: PatchPing needs **Manage Roles** and its role above the game roles.` : '';
      return { ...msg, content: '✅ Saved. ' + msg.content + bad };
    });
    return { type: 6 };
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
    // a posted game picker follows (a game switched on gets its role there)
    ctx.waitUntil(refreshPanel(makeIo(env, makeDiscord(env)), gid, { roles: true, perms: appPerms(i) }).catch((e) => console.error('picker refresh', e?.message || e)));
    return updateMsg('', await gamesMessage(env, gid));
  }
  await ensureDmUser(env, uid);
  const part = partOf(await userGames(env, uid, gid), group, Number(n));
  // only the games they changed (round 2: a game a server's picker added stays that server's until they pick it here)
  await setDmMany(env, uid, Object.fromEntries(part.filter((g) => picked.has(g.id) !== !!g.enabled).map((g) => [g.id, picked.has(g.id)])));
  const view = await dmView(env, uid, gid, siteOf(env, origin));
  const old = i.message?.components?.flatMap((r) => r.components || []).find((c) => c.style === 5 && /\/me#t=/.test(c.url || ''));
  if (old) for (const r of view.components) for (const c of r.components) if (c.style === 5 && /\/me#t=/.test(c.url || '')) c.url = old.url; // the page link stays the same
  return updateMsg('', view);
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
    const mine = sub === 'dm' || (sub === 'test' && o.where?.value === 'dm') || (sub === 'latest' && !gid);
    const games = mine ? await userGames(env, uid, gid) : gid ? await serverGames(env, gid) : [];
    const list = games.filter((g) => !q || g.name.toLowerCase().includes(q) || g.id.includes(q) || (g.short || '').toLowerCase().includes(q))
      .sort((a, b) => (b.enabled - a.enabled) || a.name.localeCompare(b.name))
      .map((g) => ({ name: clip(`${g.name}${g.enabled ? (mine ? ' · on in your DMs' : ' · on') : ''}`, 100), value: g.id }));
    if (sub === 'ping' && gid && (!q || 'all games'.includes(q))) list.unshift({ name: 'All games (the game picker\'s All role)', value: ALL });
    return choices(list);
  }
  return choices([]);
}

// ---- round 2: /updates server dms:on|off pings:on|off (empty = show). Staff only (handleInteraction checked).
async function serverCommand(env, i, ctx, o, gid) {
  await ensureGuild(env, gid, textChannelHere(i));
  const patch = {};
  if (o.dms) patch.dms = o.dms.value === 'on';
  if (o.pings) patch.pings = o.pings.value === 'on';
  const before = await serverSwitches(env, gid);
  const sw = Object.keys(patch).length ? await setServerSwitches(env, gid, patch) : before;
  // the game picker shows or hides "DM me" when the DM switch changed
  if (sw.dms !== before.dms) ctx.waitUntil(refreshPanel(makeIo(env, makeDiscord(env)), gid).catch((e) => console.error('picker refresh', e?.message || e)));
  const head = Object.keys(patch).length ? '✅ Saved. ' : '';
  return reply(`${head}${switchesText(sw)}\n${switchesHelp(sw)}`);
}

// ---- round 2: the leave confirm buttons ("lv:yes:<server>", "lv:no"). Only the server's staff (Manage Server or
// Administrator, checked again on the press) or the bot's owner; only for the server the button was made in.
async function leaveButton(env, i, ctx) {
  const cid = i.data?.custom_id || '', gid = i.guild_id || null, uid = userOf(i);
  if (cid === LEAVE_NO) return updateMsg('Cancelled: PatchPing stays in this server.', { components: [] });
  const m = new RegExp(`^${LEAVE_ID}:(\\d{15,25})$`).exec(cid);
  if (!m || !gid || m[1] !== gid) return reply('This button is out of date. Run `/updates leave` again.');
  if (!canManage(i) && !isOwner(env, uid)) return reply(NOT_ADMIN);
  defer(ctx, env, i, async (dc) => {
    const r = await leaveServer(env, dc, gid, { by: uid });
    const done = r.clean ? cleanText(r.clean) : '';
    if (!r.ok) return { content: clip(`❌ PatchPing couldn't leave this server: ${r.error}. ${done ? done + ' ' : 'Nothing changed. '}${r.more ? 'Press **Leave this server** again (or run `/updates leave`).' : 'Try again, or remove it in **Server Settings → Integrations**.'}`, 1900) };
    return { content: clip(`👋 **PatchPing left this server.** ${done ? safe(done) + '\n' : ''}Its settings are kept ${KEEP_DAYS} days (until <t:${Math.floor(r.until / 1000)}:D>): add it back before then and they come back (\`/updates setup\` and \`/updates panel\` make new channels and roles).`, 1900) };
  });
  return { type: 6 };
}
