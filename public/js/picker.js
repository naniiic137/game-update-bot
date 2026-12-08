// The dashboard's "Game picker" section: a preview of the message members react on, its switches (lock, DM me, ping
// All), its channel and staff role, each game's emoji and whether it is on the picker, the "make it for me" buttons,
// and the members' picks (search, change). Every change saves right away and the posted picker follows.
import { h, toast, switchEl, openSheet, gameIcon } from './common.js';

const LOCK = (m) => `Members pick once: ${m} minutes after their first reaction their picks are final. Then only staff change them (here, or /updates picks).`;

// ctx: { data, call(path, opts), chName(id), roleName(id), changed() } → the section (it redraws itself)
export function pickerSection(ctx) {
  const root = h('div.panel.picker', { id: 'picker', role: 'region', 'aria-labelledby': 'picker-h' });
  let members = null, q = '';
  const P = () => ctx.data.picker;
  const save = async (path, body, okText) => {
    const r = await ctx.call(path, { method: 'POST', body });
    if (r.picker) ctx.data.picker = r.picker;
    if (r.roles) ctx.data.roles = r.roles;
    if (r.channels) ctx.data.channels = r.channels;
    if (r.games) for (const g of r.games) { const mine = ctx.data.games.find((x) => x.id === g.id); if (mine) Object.assign(mine, { role: g.role, emoji: g.emoji, onPanel: g.onPanel }); }
    if (okText) toast(typeof okText === 'function' ? okText(r) : okText);
    ctx.changed();
    draw();
    return r;
  };
  const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; } };

  function preview(p) {
    const shown = p.games.filter((g) => g.onPanel && g.fits && g.role);
    const line = (emoji, name, role, more = '') => h('div.pv-line', {}, h('span.pv-e', {}, emojiText(emoji)), h('b', {}, name), role ? h('span.ping', {}, ctx.roleName(role)) : null, more ? h('span.pv-more', {}, more) : null);
    const lines = shown.length ? shown.map((g) => line(g.emoji, g.short || g.name, g.role)) : [h('div.pv-empty', {}, p.games.length ? 'The games get their roles when you post it.' : 'Switch some games on first.')];
    if (p.allRole) lines.push(line(p.allEmoji, 'All games', p.allRole, 'every update'));
    if (p.dmShown ?? p.dm) lines.push(line(p.dmEmoji, 'DM me too', null, 'their games in DMs'));
    const rx = [...shown.map((g) => g.emoji), ...(p.allRole ? [p.allEmoji] : []), ...((p.dmShown ?? p.dm) ? [p.dmEmoji] : [])];
    return h('div.discord.pv', { 'aria-label': 'Preview of the game picker' },
      h('div.msg', {}, h('div.ava', {}, h('span', { 'aria-hidden': 'true' }, 'P')),
        h('div', { style: 'min-width:0;flex:1' }, h('div.who', {}, 'PatchPing', h('span', {}, 'BOT')),
          h('div.embed', { style: '--c:#5865f2' }, h('div', { style: 'min-width:0' }, h('b', {}, '🎮 Pick your games'),
            h('div.pv-sub', {}, (p.button ? 'React to get pinged when a game you play gets an update, or press Pick my games below.' : 'React to get pinged when a game you play gets an update.')), ...lines,
            h('div.pv-sub', {}, p.lock ? `🔒 You pick once (${p.lockMinutes} minutes), then ask the staff.` : 'Remove a reaction to stop that game.'))),
          h('div.rx-row', {}, ...rx.map((e) => h('span.rx', {}, emojiText(e), h('i', {}, '1')))),
          (p.button ? h('div.pv-btn-row', {}, h('span.pv-btn', {}, '🎮 Pick my games')) : null))));
  }
  // a note from PatchPing (Discord markdown) as plain text: **bold** dropped, <#id> = the channel's name
  const plain = (s) => String(s || '').replace(/\*\*/g, '').replace(/<#(\d+)>/g, (_, id) => ctx.chName(id) || 'the channel');
  const emojiText = (s) => { const m = /^(?:a:)?(\w+):(\d+)$/.exec(s || ''); return m ? `:${m[1]}:` : s || '?'; };

  function optRow(label, hint, on, key) {
    return h('div.opt-row', {}, h('div', { style: 'min-width:0' }, h('div.opt-name', {}, label), h('p.hint', {}, hint)),
      switchEl(on, label, async (next) => { await save('/panel/settings', { [key]: next }, `${label}: ${next ? 'on' : 'off'}`); }));
  }
  function select(label, value, list, empty, onPick) {
    const s = h('select', { 'aria-label': label }, h('option', { value: '' }, empty));
    for (const [id, text] of list) s.append(h('option', { value: id, selected: id === value }, text));
    s.addEventListener('change', async () => { try { await onPick(s.value || null); } catch (e) { toast(e.message, true); s.value = value || ''; } });
    return h('div.field', {}, h('span.lbl', {}, label), s);
  }
  function emojiInput(value, label, onSave) {
    const i = h('input.emoji-in', { type: 'text', value: value || '', 'aria-label': label, maxlength: 64, autocomplete: 'off', spellcheck: 'false' });
    const go = async () => { const v = i.value.trim(); if (v === (value || '')) return; try { await onSave(v || null); } catch (e) { toast(e.message, true); i.value = value || ''; } };
    i.addEventListener('change', go);
    i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); } });
    return i;
  }

  function gameRows(p) {
    const list = h('ul.pick-list', {});
    for (const g of p.games) {
      const roleLine = g.role ? h('span.small.muted', {}, ctx.roleName(g.role)) : h('span.small.warn-text', {}, 'No role yet');
      const mk = h('button.btn.btn-ghost.btn-small', { type: 'button', title: `Make a role "${g.short || g.name} updates"` }, '+ New role');
      mk.addEventListener('click', () => busy(mk, () => save('/role/make', { id: g.id }, (r) => `${r.reused?.length ? 'Using' : 'Made'} a role for ${g.name}`)));
      const note = !g.onPanel ? 'Hidden' : !g.fits ? "Doesn't fit (20 reactions)" : '';
      list.append(h('li.pick-row' + (g.onPanel ? '' : '.off'), { 'data-game': g.id },
        emojiInput(g.emoji, `Reaction for ${g.name}`, (v) => save('/panel/game', { id: g.id, emoji: v }, v ? 'Reaction saved' : 'Back to its default reaction')),
        gameIcon(g),
        h('div.pr-name', {}, h('b', {}, g.short || g.name), h('div', {}, roleLine, note ? h('span.tag.off', { style: 'margin-left:6px' }, note) : null)),
        g.role ? null : mk,
        switchEl(g.onPanel, `${g.name} on the picker`, async (on) => { await save('/panel/game', { id: g.id, onPanel: on }, on ? `${g.name} is on the picker` : `${g.name} is hidden from the picker`); })));
    }
    if (!p.games.length) list.append(h('li.note', {}, 'No game is on yet: switch some on below.'));
    return list;
  }

  function membersBlock(p) {
    const box = h('div.members');
    const input = h('input', { type: 'search', placeholder: 'Find a member by name or ID', 'aria-label': 'Find a member', value: q });
    const go = h('button.btn.btn-ghost', { type: 'button' }, 'Search');
    const out = h('ul.list.mlist');
    const name = (id) => { const g = p.games.find((x) => x.id === id); return id === '*all' ? 'All games' : g ? (g.short || g.name) : id; };
    const paint = () => {
      if (!members) { out.replaceChildren(h('li.plain.muted', {}, 'Members who used the picker show here.')); return; }
      out.replaceChildren(...(members.length ? members.map((m) => {
        const edit = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Change');
        edit.addEventListener('click', () => editMember(m));
        return h('li.mrow', {}, h('div', { style: 'min-width:0' }, h('b', {}, m.name || 'Member'), h('span.when', {}, m.id + (m.locked ? ' · 🔒 locked' : '') + (m.dm ? ' · DMs on' : '') + (m.by ? ' · changed by staff' : '')),
          h('div.chips', {}, ...(m.picks.length ? m.picks.map((x) => h('span.chip', {}, name(x))) : [h('span.chip.off', {}, 'nothing picked')]))), edit);
      }) : [h('li.plain.muted', {}, 'Nobody found. Paste their ID to find someone who never used the picker.')]));
    };
    const run = async () => { q = input.value.trim(); go.disabled = true; try { members = (await ctx.call('/picks?q=' + encodeURIComponent(q))).members; paint(); } catch (e) { toast(e.message, true); } finally { go.disabled = false; } };
    go.addEventListener('click', run);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
    function editMember(m) {
      openSheet((d) => {
        let picks = new Set(m.picks);
        const shown = p.games.filter((g) => g.onPanel && g.fits && g.role);
        const rows = [];
        const sw = (id, label) => switchEl(picks.has(id), label, async (on) => { if (id === '*all') picks = on ? new Set(['*all']) : new Set(); else { picks.delete('*all'); if (on) picks.add(id); else picks.delete(id); } repaint(); });
        const list = h('div.stack-tight');
        const repaint = () => { list.replaceChildren(...shown.map((g) => h('div.opt-row', {}, h('div.opt-name', {}, emojiText(g.emoji) + '  ' + (g.short || g.name)), sw(g.id, g.name))), ...(p.allRole ? [h('div.opt-row', {}, h('div.opt-name', {}, emojiText(p.allEmoji) + '  All games'), sw('*all', 'All games'))] : [])); };
        repaint();
        const ok = h('button.btn.btn-primary', { type: 'button' }, 'Save their picks');
        ok.addEventListener('click', () => busy(ok, async () => {
          const r = await ctx.call('/picks', { method: 'POST', body: { user: m.id, picks: [...picks] } });
          Object.assign(m, r.member); paint(); d.close();
          toast(r.note || 'Picks saved: their roles follow');
        }));
        return [h('div.sheet-body', { style: 'padding-top:46px' }, h('h2', { style: 'margin:0' }, m.name || m.id), h('p.hint', {}, 'Their roles follow at once. Their reactions that no longer match are removed (Discord never lets a bot react for someone). Picking every game puts them on All games.'), list, h('div.btn-row', {}, ok))];
      }, `Picks of ${m.name || m.id}`);
    }
    paint();
    box.append(h('div.toolbar', {}, input, go), out);
    return box;
  }

  function draw() {
    const p = P();
    const status = p.posted ? h('span.tag.ok', {}, 'Posted in ' + (ctx.chName(p.channel) || 'a channel')) : h('span.tag.off', {}, 'Not posted yet');
    const live = p.listener === null ? null : p.listener ? h('span.tag.ok', { title: 'The gateway listener is connected: reactions work' }, 'Listening') : h('span.tag.warn', { title: 'The gateway listener is not connected right now: reactions wait until it is back (within 5 minutes)' }, 'Listener offline');
    const post = h('button.btn.btn-primary', { type: 'button' }, p.posted ? 'Update the picker' : 'Post the picker');
    post.addEventListener('click', () => busy(post, () => save('/panel/post', {}, (r) => (r.created ? 'Picker posted' : 'Picker updated') + (r.made?.length ? ` · made ${r.made.length} role${r.made.length === 1 ? '' : 's'}` : '') + (r.left?.length ? ` · ${r.left.length} didn't fit` : ''))));
    const mkCh = h('button.btn.btn-ghost', { type: 'button', title: 'A #game-updates channel for the update posts (members read and react, never type)' }, 'Make channel');
    mkCh.addEventListener('click', () => busy(mkCh, () => save('/panel/make-channel', {}, (r) => (r.existed ? 'Already made: ' : 'Made ') + (ctx.chName(r.channel) || 'the channel') + ' (members read and react, never type)')));
    const mkRoles = h('button.btn.btn-ghost', { type: 'button' }, 'Make roles');
    mkRoles.addEventListener('click', () => busy(mkRoles, () => save('/panel/make-roles', {}, (r) => (r.made.length ? `Made ${r.made.length} role${r.made.length === 1 ? '' : 's'}` : 'Every game already has a role') + (r.mentionable && r.made.length ? ' (mentionable, so the bot can ping them)' : ''))));
    // 06/12: members' roles and reactions made to match their saved picks again (PatchPing also does it by itself)
    const repair = p.posted ? h('button.btn.btn-ghost', { type: 'button', title: "Makes every member's game roles and reactions match their saved picks (the picks shown below)" }, 'Repair picker roles') : null;
    const repaired = (r) => { const n = r.repair?.queued || 0, u = r.repair?.unsaved || 0; return `Repair started: ${n} member${n === 1 ? '' : 's'} with saved picks ${r.repair?.background ? 'being checked' : 'checked'}` + (u ? ` · ${u} reacted without saved picks (left as they are)` : ''); };
    repair?.addEventListener('click', () => busy(repair, () => save('/panel/repair', {}, repaired)));
    const missing = p.missing.length ? h('div.notice.warn', {}, h('span', {}, `PatchPing is missing ${p.missing.join(', ')} here, so the picker can't do everything. Switch them on in Server Settings → Roles → PatchPing, or re-invite it (your settings stay).`),
      p.reinvite ? h('a.btn.btn-ghost.btn-small', { href: p.reinvite, target: '_blank', rel: 'noopener noreferrer' }, 'Re-invite PatchPing') : null) : null;
    const channels = ctx.data.channels.map((c) => [c.id, (c.type === 5 ? '📢 ' : '# ') + c.name]);
    const roles = ctx.data.roles.map((r) => [r.id, '@' + r.name]);
    const settings = h('div.stack-tight', {},
      optRow('Lock picks', LOCK(p.lockMinutes), p.lock, 'lock'),
      optRow('"DM me" reaction', p.serverDmsOff ? 'Hidden for now: DMs from this server are off (Server switches above). This saves the choice for when they are on again.' : 'Members also get the games they pick in their DMs (only if their DMs are open; if not, the reaction is removed).', p.dm, 'dm'),
      optRow('"Pick my games" button', 'A button under the picker that opens a private menu of games. Off: members just react (they can still type /mysettings).', p.button, 'button'),
      optRow('Ping All games in updates', 'Update posts mention the All games role along with the game\'s role.', p.pingAll, 'pingAll'),
      h('div.grid2', {},
        select('Picker channel', p.channel, channels, `Update channel${p.updateChannel ? ' (' + ctx.chName(p.updateChannel) + ')' : ''}`, (v) => save('/panel/settings', { channel: v }, 'Picker channel saved')),
        select('Staff role', p.staffRole, roles, 'Manage Server only', (v) => save('/panel/settings', { staffRole: v }, v ? 'Staff role saved' : 'Staff: Manage Server only'))),
      h('div.grid2', {},
        h('div.field', {}, h('span.lbl', {}, 'All games reaction'), emojiInput(p.allEmoji, 'All games reaction', (v) => save('/panel/settings', { allEmoji: v }, 'Reaction saved'))),
        h('div.field', {}, h('span.lbl', {}, '"DM me" reaction'), emojiInput(p.dmEmoji, '"DM me" reaction', (v) => save('/panel/settings', { dmEmoji: v }, 'Reaction saved')))));
    // 06/12: the picker's own channel at the top, pinned, so new members find it without scrolling past update posts
    const own = !!p.pickerChannel && p.posted && p.channel === p.pickerChannel;
    const toOwn = (label, cls) => {
      const b = h(cls, { type: 'button', title: 'Makes a read-only "🎮・pick-your-games" channel at the top (members read, react and press Pick my games), moves the picker there and pins it' }, label);
      b.addEventListener('click', () => busy(b, () => save('/panel/picker-channel', {}, (r) => `${r.existed ? 'Picker is in' : 'Made'} ${ctx.chName(r.channel) || 'its channel'}`
        + (r.pin?.ok ? ' · pinned' : r.pin?.note ? ' · not pinned' : '') + (r.topError ? " · couldn't move it to the top: drag it there" : ''))));
      return b;
    };
    const pinTag = !p.posted ? null : p.pinned ? h('span.tag.ok', { title: 'Members find it under Pins in its channel' }, '📌 Pinned')
      : h('span.tag.warn', { title: plain(p.pinNote) || 'Not pinned yet: update the picker to pin it' }, 'Not pinned');
    const ownHint = own ? `${ctx.chName(p.channel)}: update posts never push it up.` : p.shared ? `It shares ${ctx.chName(p.channel)} with update posts now.`
      : "A read-only channel at the top of the update channel's category; the picker moves there and is pinned.";
    const ownRow = h('div.opt-row', {}, h('div', { style: 'min-width:0' }, h('div.opt-name', {}, 'Own channel at the top'), h('p.hint', {}, ownHint),
      !p.pinned && p.pinNote ? h('p.hint.warn-text', {}, 'Not pinned: ' + plain(p.pinNote) + '.') : null),
      own ? h('span.tag.ok', {}, 'On') : p.shared ? null : toOwn('Make a picker channel', 'button.btn.btn-ghost.btn-small'));
    const shared = p.shared ? h('div.notice.warn', {}, h('span', { style: 'flex:1 1 260px;min-width:0' }, `The picker shares ${ctx.chName(p.channel) || 'its channel'} with update posts, so every new post pushes it up and new members have to scroll for it.`),
      toOwn('Move the picker to its own channel at the top', 'button.btn.btn-primary.btn-small')) : null;
    settings.prepend(ownRow);
    const counts = h('div.stats', {}, h('span.stat', {}, `${p.members} member${p.members === 1 ? '' : 's'} picked`), h('span.stat', {}, `${p.onAll} on All games`), h('span.stat', {}, `${p.dms} with DMs`));
    root.replaceChildren(
      h('div.panel-head', {}, h('h2', { id: 'picker-h' }, 'Game picker'), status, pinTag, live, h('span.muted', { style: 'flex-basis:100%' }, 'A message where members react to get a game\'s role. Members can also use /games. Picking every game = All games.')),
      h('div.panel-body', {}, missing || '', shared || '',
        h('div.picker-grid', {}, h('div', { style: 'min-width:0' }, preview(p), counts), settings),
        h('div.btn-row', { style: 'margin-top:14px' }, post, mkCh, mkRoles, repair),
        h('div.group-title', { style: 'margin-top:18px' }, `Games on the picker (at most ${p.cap})`), gameRows(p),
        h('div.group-title', { style: 'margin-top:18px' }, 'Member picks'), membersBlock(p)));
  }
  draw();
  return root;
}
