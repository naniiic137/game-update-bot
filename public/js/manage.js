// The server dashboard (/manage#t=<link from /updates web or "Your servers">). Web round 3 (08/12, the owner: "add
// the controls to the website, it's still bland, lacking features and buttons"): an app shell with a side menu (a tab
// bar on phones) and one section at a time: Overview, Games, Channel & pings, Game picker, DMs, Latest updates, Test,
// Members, Danger zone. Everything /updates does in Discord can be done here. Each control says what it is (the words
// of src/help.js, from /api/public), saves at once and says "Saved ✓" or what went wrong, and is greyed out with the
// reason when PatchPing lacks a Discord permission for it.
import { $, h, api, initHeader, session, takeToken, gameIcon, gameArt, avatar, switchEl, segmented, openSheet, toast, ago, showError, expiryPill,
  appShell, statusEl, saving, ctlRow, confirmBox, navIcon } from './common.js';
import { gameTile } from './cards.js';
import { pickerSection } from './picker.js';

initHeader();
let token = takeToken('gub-manage');
const root = $('#app');
const AGAIN = 'For a new one, run /updates web in your server (or open it from Your servers).';
let data = null, help = {}, filter = 'all', query = '', addMode = 'steam', shell = null;
const call = (path, opts = {}) => api('/api/manage' + path, { token, ...opts });
const tiles = new Map();

async function load() {
  if (!token) { showError(root, { status: 401, message: 'Open this page with the link from /updates web, or from Your servers after signing in.' }, AGAIN); return; }
  const pub = api('/api/public').catch(() => null);
  try { data = await call(''); } catch (e) { showError(root, e, AGAIN); return; }
  const p = await pub;
  for (const x of [...(p?.help?.settings?.staff || []), ...(p?.help?.settings?.members || [])]) help[x.name] = x.what;
  render();
  document.body.dataset.ready = '1';
}
const H = (name, fallback) => help[name] || fallback; // the one-line help, from src/help.js

// ---- names, permissions
const chName = (id) => { const c = data.channels.find((x) => x.id === id); return c ? (c.type === 5 ? '📢 ' : '#') + c.name : id ? '#deleted-channel' : null; };
const roleName = (id) => { const r = data.roles.find((x) => x.id === id); return r ? '@' + r.name : id ? '@deleted-role' : null; };
const NEEDS = { post: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'EMBED_LINKS'], channels: ['MANAGE_CHANNELS'], roles: ['MANAGE_ROLES'], picker: ['ADD_REACTIONS', 'READ_MESSAGE_HISTORY', 'MANAGE_ROLES'] };
const missing = (what) => (NEEDS[what] || []).filter((k) => data.bot?.perms?.[k] === false).map((k) => data.bot.names[k] || k);
// greyed out with the reason and a fix, when PatchPing lacks what the control needs
function gate(el, what) {
  const miss = missing(what);
  if (!miss.length) return null;
  el.disabled = true; el.setAttribute('aria-disabled', 'true');
  return h('p.perm-why', {}, `Needs ${miss.join(', ')}. Fix: Server Settings → Roles → PatchPing, switch ${miss.length === 1 ? 'it' : 'them'} on, or `,
    data.bot.reinvite ? h('a', { href: data.bot.reinvite, target: '_blank', rel: 'noopener noreferrer' }, 're-invite PatchPing') : 're-invite PatchPing', ' (your settings stay).');
}
function channelSelect(value, { withDefault = false, label, empty = 'Pick a channel' }) {
  const s = h('select', { 'aria-label': label });
  if (withDefault) s.append(h('option', { value: '' }, `Update channel${data.channel ? ' (' + chName(data.channel) + ')' : ''}`));
  else if (!value) s.append(h('option', { value: '', disabled: true, selected: true }, empty));
  for (const c of data.channels) s.append(h('option', { value: c.id, selected: c.id === value }, (c.type === 5 ? '📢 ' : '# ') + c.name));
  if (value && !data.channels.some((c) => c.id === value)) s.append(h('option', { value, selected: true }, '(deleted channel)'));
  return s;
}
function roleSelect(value, label) {
  const s = h('select', { 'aria-label': label }, h('option', { value: '' }, 'No ping'));
  for (const r of data.roles) s.append(h('option', { value: r.id, selected: r.id === value }, '@' + r.name + (r.mentionable ? '' : ' (not mentionable)')));
  return s;
}
function gameSelect(label, { all = 'Every game that is on', only = null } = {}) {
  const s = h('select', { 'aria-label': label }, all ? h('option', { value: '' }, all) : null);
  for (const g of data.games.filter((x) => x.enabled && (!only || only(x)))) s.append(h('option', { value: g.id }, g.name));
  return s;
}
const card = (title, sub, ...body) => h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, title), sub ? h('span.muted', {}, sub) : null), h('div.panel-body', {}, ...body));
const secHead = (title, text) => h('div.sec-head', {}, h('h2', {}, title), text ? h('p.muted', {}, text) : null);
const changed = (...ids) => shell?.markDirty(ids.length ? ids : null);
const onCount = () => data.games.filter((g) => g.enabled).length;

// ---- the head: server, PatchPing, the server switcher (signed in, several servers)
function head() {
  const bot = h('span.bot-chip', { title: 'PatchPing in this server' }, avatar(data.bot?.avatar, data.bot?.name || 'PatchPing', 'bot-ava'), h('span', {}, data.bot?.name || 'PatchPing'),
    h('span.dot' + (data.picker?.listener === false ? '.warn' : '.ok'), { 'aria-hidden': 'true' }));
  const sw = h('div.switcher');
  session().then((s) => {
    const mine = (s.servers || []).filter((g) => g.bot);
    if (mine.length < 2) return;
    const sel = h('select', { 'aria-label': 'Switch server' }, ...mine.map((g) => h('option', { value: g.id, selected: g.id === data.guild.id }, g.name)));
    sel.addEventListener('change', async () => {
      sel.disabled = true;
      try {
        const r = await api('/api/session/open', { method: 'POST', body: { guild: sel.value } });
        token = /#t=([A-Za-z0-9._-]+)/.exec(r.url)[1];
        try { sessionStorage.setItem('gub-manage', token); } catch (e) { /* this page only */ }
        data = await call(''); tiles.clear(); render(); toast('Switched to ' + data.guild.name);
      } catch (e) { toast(e.message, true); sel.value = data.guild.id; } finally { sel.disabled = false; }
    });
    sw.replaceChildren(h('label.lbl', {}, 'Server'), sel);
  });
  return h('div.app-head', {}, avatar(data.guild.icon, data.guild.name),
    h('div', {}, h('h1', {}, data.guild.name), h('div.sub', {}, 'Server dashboard'), h('div.stats', {}, bot, h('span.stat', {}, `${onCount()} game${onCount() === 1 ? '' : 's'} on`))),
    sw, expiryPill(data.expires, AGAIN));
}

// ---- Overview
function overview() {
  const p = data.picker || {}, s = data.stats || {};
  const tile = (label, value, sub, to, tone = '') => h('button.kcard' + (tone ? '.' + tone : ''), { type: 'button', on: { click: () => shell.show(to, true) } }, h('span.k-l', {}, label), h('span.k-v', {}, value), sub ? h('span.k-s', {}, sub) : null);
  const cards = h('div.kcards', {},
    tile('Update channel', data.channel ? chName(data.channel) : 'Not set', data.channel ? 'Where updates are posted' : 'Pick one to start', 'channel', data.channel ? '' : 'warn'),
    tile('Games on', String(onCount()), `of ${data.games.length}`, 'games'),
    tile('Last update posted', s.lastPost ? ago(s.lastPost) : 'None yet', s.posts ? `${s.posts} post${s.posts === 1 ? '' : 's'} so far` : 'New games start quietly', 'latest'),
    tile('Game picker', p.posted ? (p.pinned ? 'Posted, pinned' : 'Posted') : 'Not posted', p.listener === false ? 'Listener offline' : p.posted ? chName(p.channel) : 'Members pick their games', 'picker', p.posted ? '' : 'off'),
    tile('Members who picked', String(s.members || 0), `${s.onAll || 0} on All games`, 'members'),
    tile('Server pings', data.server.pings ? 'On' : 'Off', data.server.dms ? 'DMs from this server: on' : 'DMs from this server: off', 'channel', data.server.pings ? '' : 'warn'));
  // permissions
  const names = data.bot?.names || {};
  const perms = h('ul.perm-list', {}, ...Object.entries(data.bot?.perms || {}).map(([k, v]) => h('li.' + (v === false ? (k === 'MENTION_EVERYONE' ? 'opt' : 'no') : 'yes'), {}, navIcon(v === false ? 'x' : 'check'), h('span', {}, names[k] || k), k === 'MENTION_EVERYONE' && v === false ? h('small', {}, ' optional') : null)));
  const permNote = data.bot?.missing?.length ? h('div.notice.warn', {}, h('span', { style: 'flex:1 1 240px;min-width:0' }, `PatchPing is missing ${data.bot.missing.join(', ')}: some buttons are greyed out until it has ${data.bot.missing.length === 1 ? 'it' : 'them'}. Switch ${data.bot.missing.length === 1 ? 'it' : 'them'} on in Server Settings → Roles → PatchPing, or re-invite it (your settings stay).`),
    data.bot.reinvite ? h('a.btn.btn-ghost.btn-small', { href: data.bot.reinvite, target: '_blank', rel: 'noopener noreferrer' }, 'Re-invite PatchPing') : null) : h('p.hint', {}, 'PatchPing has every permission it needs here (a channel\'s own settings can still take one away there).');
  // quick switches
  const quick = h('div.stack-tight', {}, serverSwitch('pings', 'Pings in this server'), serverSwitch('dms', 'DMs from this server'), pickerSwitch('lock', 'Lock picks', 'Lock'));
  // quick actions
  const test = h('button.btn.btn-ghost', { type: 'button' }, navIcon('test'), 'Send a test post');
  const tst = statusEl();
  test.addEventListener('click', () => sendTest(test, {}, tst));
  const why = gate(test, 'post');
  const probs = h('ul.list', {}, ...(data.failures.length ? data.failures.slice(0, 6).map((f) => h('li.plain.bad', {}, String(f.error).replace(/<#(\d+)>/g, (m, id) => chName(id) || '#deleted-channel'), h('span.when', {}, (f.game ? f.game + ' · ' : '') + ago(f.at))))
    : [h('li.plain.muted', {}, 'Nothing went wrong lately.')]));
  return [secHead('Overview', 'How PatchPing is doing in this server, and the switches you use most.'), cards,
    h('div.cols-2', {}, card('Quick switches', 'Saved at once', quick), card('Quick actions', null, h('div.btn-row', {}, test, h('button.btn.btn-ghost', { type: 'button', on: { click: () => shell.show('latest', true) } }, navIcon('latest'), 'Re-send latest'), h('button.btn.btn-ghost', { type: 'button', on: { click: () => shell.show('picker', true) } }, navIcon('picker'), 'Game picker')), tst, why)),
    h('div.cols-2', {}, card('What PatchPing may do here', null, permNote, perms), h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Problems')), probs))];
}

// a server switch (= /updates server): the same everywhere it shows
function serverSwitch(key, name) {
  const st = statusEl();
  const el = switchEl(data.server[key], name, async (on) => {
    await saving(st, async () => {
      const r = await call('/server', { method: 'POST', body: { [key]: on } });
      data.server = r.server; if (data.picker && key === 'dms') data.picker.serverDmsOff = !r.server.dms;
      changed();
    }, `${name}: ${on ? 'on' : 'off'}`);
  });
  return ctlRow(name, H(name, ''), el, st, { 'data-switch': key });
}
// a game picker switch (= /updates panel lock / dm / ping_all)
function pickerSwitch(key, label, helpName) {
  const st = statusEl();
  const el = switchEl(!!data.picker?.[key], label, async (on) => {
    await saving(st, async () => { const r = await call('/panel/settings', { method: 'POST', body: { [key]: on } }); if (r.picker) data.picker = r.picker; changed(); }, `${label}: ${on ? 'on' : 'off'}`);
  });
  return ctlRow(label, H(helpName, ''), el, st, { 'data-picker-switch': key });
}

async function sendTest(btn, body, st) {
  btn.disabled = true;
  try {
    await saving(st, async () => call('/test', { method: 'POST', body }), (r) => (body.ping ? (r.note || 'Test ping sent') : `Test posted in ${chName(r.channel) || 'the channel'}`));
  } catch (e) { toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}

// ---- Games
function gamesSec() {
  const search = h('input', { type: 'search', placeholder: 'Search games', 'aria-label': 'Search games', value: query });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); drawGames(); });
  const count = h('span.muted.small');
  const grid = h('div');
  const subLine = (g) => {
    if (g.problem) return ['⚠ Source unreachable lately', true];
    if (!g.enabled) return ['Off', false];
    const f = data.stats?.followers?.[g.id];
    return [(chName(g.channel || data.channel) || 'no channel yet') + (g.role ? ' · ' + roleName(g.role) : '') + (f ? ` · ${f} picked` : ''), false];
  };
  const bar = h('div.games-bar', {}, count, h('div.toolbar', {}, search, segmented('Show', [['all', 'All'], ['on', 'On only']], filter, (k) => { filter = k; drawGames(); })));
  function drawGames() {
    count.textContent = `${onCount()} on`;
    const show = data.games.filter((g) => (filter === 'all' || g.enabled) && (!query || g.name.toLowerCase().includes(query) || (g.short || '').toLowerCase().includes(query)));
    const parts = [];
    for (const [k, title] of [['cat', 'Built-in and popular'], ['own', 'Added by this server']]) {
      const part = show.filter((g) => g.group === k);
      if (part.length) parts.push(h('div.group-title', {}, title), h('div.tiles', {}, ...part.map(tileFor)));
    }
    grid.replaceChildren(...(parts.length ? parts : [h('div.empty-state', {}, navIcon('games'), h('b', {}, filter === 'on' ? 'No game is on yet' : 'No game by that name'), h('span', {}, filter === 'on' ? 'Switch some on in "All".' : 'Add it below: any Steam game or RSS feed.'))]));
  }
  const setEnabled = (g, on) => { g.enabled = on; tiles.get(g.id)?.setOn(on); tiles.get(g.id)?.setSub(...subLine(g)); count.textContent = `${onCount()} on`; changed(); };
  const toggle = async (g, on) => { await call('/game', { method: 'POST', body: { id: g.id, enabled: on } }); setEnabled(g, on); toast(on ? `${g.name} is on` : `${g.name} is off`); };
  function tileFor(g) {
    const t = gameTile(g, { on: g.enabled, sub: subLine(g)[0], warn: subLine(g)[1], label: `${g.name} updates`, onToggle: (on) => toggle(g, on), onOpen: () => openGame(g) });
    tiles.set(g.id, t);
    return t;
  }
  function openGame(g) {
    openSheet((d) => {
      const sw = switchEl(g.enabled, `${g.name} updates`, (on) => toggle(g, on), 'switch.big');
      const st = statusEl();
      const ch = channelSelect(g.channel, { withDefault: true, label: `Channel for ${g.name}` });
      ch.addEventListener('change', async () => { try { await saving(st, () => call('/game', { method: 'POST', body: { id: g.id, channel: ch.value || null } }), 'Channel saved'); g.channel = ch.value || null; tiles.get(g.id)?.setSub(...subLine(g)); changed(); } catch (e) { ch.value = g.channel || ''; } });
      const ro = roleSelect(g.role, `Ping role for ${g.name}`);
      const pingBtn = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Test ping');
      const newRole = h('button.btn.btn-ghost.btn-small', { type: 'button', title: 'Make a role for this game and use it' }, '+ New role');
      const roleWhy = gate(newRole, 'roles');
      newRole.addEventListener('click', async () => {
        newRole.disabled = true;
        try {
          const r = await saving(st, () => call('/role/make', { method: 'POST', body: { id: g.id } }), (x) => (x.made.length ? 'Role made' : 'Using the role of that name'));
          data.roles = r.roles; if (r.picker) data.picker = r.picker; g.role = r.role;
          ro.replaceChildren(...roleSelect(g.role, `Ping role for ${g.name}`).children); ro.value = g.role || '';
          paintPing(); changed();
        } catch (e) { /* shown */ } finally { newRole.disabled = false; }
      });
      const pingHint = h('p.hint', {});
      const paintPing = () => { pingBtn.disabled = !g.role || !data.server.pings; pingHint.textContent = !data.server.pings ? 'Pings in this server are off (Channel & pings), so nobody is mentioned.' : g.role ? `Test ping really mentions ${roleName(g.role)} in ${chName(g.channel || data.channel) || 'the channel'}.` : 'Pick a ping role to test it.'; };
      ro.addEventListener('change', async () => { try { await saving(st, () => call('/game', { method: 'POST', body: { id: g.id, role: ro.value || null } }), ro.value ? 'Ping saved' : 'No ping'); g.role = ro.value || null; tiles.get(g.id)?.setSub(...subLine(g)); paintPing(); changed(); } catch (e) { ro.value = g.role || ''; } });
      const test = h('button.btn.btn-primary.btn-small', { type: 'button' }, 'Send test');
      test.addEventListener('click', () => sendTest(test, { id: g.id }, st));
      pingBtn.addEventListener('click', () => sendTest(pingBtn, { id: g.id, ping: true }, st));
      const postWhy = gate(test, 'post');
      paintPing();
      const again = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Re-send latest');
      again.addEventListener('click', () => resendLatest(again, { id: g.id, ping: false }, st));
      const last = g.last ? h('div.kv', {}, h('span.lbl', {}, 'Last update'), g.last.url ? h('a', { href: g.last.url, target: '_blank', rel: 'noopener noreferrer' }, g.last.title) : g.last.title, ' · ', ago(g.last.at))
        : h('div.kv', {}, h('span.lbl', {}, 'Last update'), 'None seen yet. A game you switch on starts quietly: the next update is the first one posted.');
      const f = data.stats?.followers?.[g.id] || 0;
      const body = h('div.sheet-body', {},
        h('div.grid2', {}, h('div.field', {}, h('span.lbl', {}, 'Channel'), ch), h('div.field', {}, h('span.lbl', {}, 'Ping role'), ro)),
        st,
        h('div', {}, h('div.btn-row', {}, test, pingBtn, newRole, again), pingHint, postWhy, roleWhy),
        last,
        h('div.kv', {}, h('span.lbl', {}, 'Members'), `${f} picked it on the game picker${data.stats?.onAll ? ` (+ ${data.stats.onAll} on All games)` : ''}.`),
        g.problem ? h('div.kv.warn', {}, h('span.lbl', {}, 'Problem'), 'The source could not be read lately: ' + g.problem) : null,
        h('p.hint', {}, g.about));
      if (g.group === 'own') {
        const rm = h('button.btn.btn-danger.btn-small', { type: 'button' }, 'Remove from this server');
        rm.addEventListener('click', () => {
          if (body.querySelector('.confirm')) return;
          body.append(confirmBox({ title: `Remove ${g.name}?`, text: 'Its updates stop here. You can add it again later.', yes: 'Remove', onYes: async () => {
            await call('/remove', { method: 'POST', body: { id: g.id } });
            data.games = data.games.filter((x) => x.id !== g.id); d.close(); drawGames(); changed(); toast(`${g.name} removed`);
          } }));
        });
        body.append(h('div', {}, rm));
      }
      return [gameArt(g), h('div.sheet-head', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('h2', {}, g.name), h('div.src', {}, g.source || '')), sw), body];
    }, `${g.name} settings`);
  }
  drawGames();

  // add a game
  const addBody = h('div.panel-body');
  const addPanel = h('div.panel', { style: 'margin-top:16px' }, h('div.panel-head', {}, h('h2', {}, 'Add a game'), h('span.muted', {}, `= /updates add · up to ${data.limits?.custom || 25} per server`), h('div', { style: 'margin-left:auto' }, segmented('What to add', [['steam', 'Steam game'], ['feed', 'RSS / Atom feed']], addMode, (k) => { addMode = k; drawAdd(); }))), addBody);
  async function added(r) {
    toast(r.catalog ? `${r.source.name} is on (it was in the catalogue)` : `${r.source.name} added and switched on`);
    data = await call(''); tiles.clear(); render(); shell.show('games');
  }
  function drawAdd() {
    if (addMode === 'steam') {
      const q = h('input', { type: 'search', placeholder: 'Search Steam, e.g. Valheim', 'aria-label': 'Search Steam games' });
      const only = h('select', { 'aria-label': 'Which posts' }, h('option', { value: 'patch' }, 'Patch notes and updates'), h('option', { value: 'all' }, 'All official news'));
      const btn = h('button.btn.btn-primary', { type: 'button' }, 'Search');
      const results = h('ul.results');
      const run = async () => {
        if (q.value.trim().length < 2) return;
        btn.disabled = true;
        try {
          const r = await call('/search?q=' + encodeURIComponent(q.value.trim()));
          results.replaceChildren(...(r.results.length ? r.results.map((x) => {
            const b = h('button.btn.btn-ghost.btn-small', { type: 'button', disabled: x.on }, x.on ? 'On' : 'Add');
            b.addEventListener('click', async () => { b.disabled = true; try { await added(await call('/add', { method: 'POST', body: { steam: String(x.appid), only: only.value } })); } catch (e) { toast(e.message, true); b.disabled = false; } });
            return h('li.result', {}, gameArt({ id: 'steam:' + x.appid, name: x.name, art: x.art }), h('div.r-body', {}, h('div.n', {}, x.name, h('small', {}, `Steam app ${x.appid}${x.catalog ? ' · in the catalogue' : ''}`)), b));
          }) : [h('li.note', {}, 'Nothing found. Try the app id or the store link.')]));
        } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
      };
      btn.addEventListener('click', run);
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
      addBody.replaceChildren(h('div.toolbar', {}, q, btn), h('div.field', { style: 'margin-top:10px' }, h('span.lbl', {}, 'Announce'), only), results);
    } else {
      const url = h('input', { type: 'url', placeholder: 'https://example.com/feed.xml', 'aria-label': 'Feed link', inputmode: 'url' });
      const name = h('input', { type: 'text', placeholder: 'Name (optional)', 'aria-label': 'Name', maxlength: 80 });
      const word = h('input', { type: 'text', placeholder: 'Only titles with… (optional)', 'aria-label': 'Only titles with this word', maxlength: 40 });
      const btn = h('button.btn.btn-primary', { type: 'button' }, 'Add the feed');
      const st = statusEl();
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await added(await saving(st, () => call('/add', { method: 'POST', body: { feed: url.value.trim(), name: name.value.trim() || undefined, filter: word.value.trim() || undefined } }), 'Added')); } catch (e) { /* shown */ } finally { btn.disabled = false; }
      });
      addBody.replaceChildren(h('div.feed-form', {}, h('div.field', {}, h('span.lbl', {}, 'RSS or Atom link'), url), h('div.row2', {}, name, word), h('div', {}, btn), st),
        h('p.hint', { style: 'margin-top:10px' }, 'What is in the feed now is saved, not posted: only new posts are announced.'));
    }
  }
  drawAdd();
  return [secHead('Games', 'Switch games on or off; tap one for its own channel, ping role, tests and last update.'), bar, grid, addPanel];
}

// ---- Channel & pings
function channelSec() {
  const st = statusEl();
  const sel = channelSelect(data.channel, { label: 'Update channel' });
  sel.addEventListener('change', async () => { try { await saving(st, () => call('/settings', { method: 'POST', body: { channel: sel.value } }), 'Update channel saved'); data.channel = sel.value; changed(); } catch (e) { sel.value = data.channel || ''; } });
  const mk = h('button.btn.btn-ghost.btn-small', { type: 'button' }, '+ Make a #game-updates channel');
  const mkWhy = gate(mk, 'channels');
  mk.addEventListener('click', async () => {
    mk.disabled = true;
    try {
      const r = await saving(st, () => call('/panel/make-channel', { method: 'POST', body: {} }), (x) => (x.existed ? 'Already made: ' : 'Made ') + 'the channel. Updates go there now.');
      data.channels = r.channels; if (r.picker) data.picker = r.picker; data.channel = r.channel; changed(); shell.redraw();
    } catch (e) { mk.disabled = false; }
  });
  const chanCard = card('Update channel', '= /updates setup', ctlRow('Update channel', 'Where update posts go, unless a game has its own channel (Games → tap a game).', sel, st), h('div.btn-row', { style: 'margin-top:10px' }, mk), h('p.hint', {}, 'The channel PatchPing makes is read-only for members: they read and react, never type.'), mkWhy);
  // pings
  const pingsCard = h('div.panel', { id: 'server-switches' }, h('div.panel-head', {}, h('h2', {}, 'Server switches'), h('span.muted', {}, '= /updates server')),
    h('div.panel-body.stack-tight', {}, serverSwitch('pings', 'Pings in this server'), serverSwitch('dms', 'DMs from this server'),
      h('p.hint', {}, 'PatchPing never pings @everyone or @here: only the ping roles below and the All games role.')));
  // the ping role of each game that is on
  const rows = data.games.filter((g) => g.enabled).map((g) => {
    const rst = statusEl();
    const ro = roleSelect(g.role, `Ping role for ${g.name}`);
    ro.addEventListener('change', async () => { try { await saving(rst, () => call('/game', { method: 'POST', body: { id: g.id, role: ro.value || null } }), ro.value ? 'Ping saved' : 'No ping'); g.role = ro.value || null; changed(); } catch (e) { ro.value = g.role || ''; } });
    const mkR = h('button.btn.btn-ghost.btn-small', { type: 'button', title: `Make a role "${g.short || g.name} updates" and use it` }, '+ New');
    gate(mkR, 'roles');
    mkR.addEventListener('click', async () => {
      mkR.disabled = true;
      try { const r = await saving(rst, () => call('/role/make', { method: 'POST', body: { id: g.id } }), (x) => (x.made.length ? 'Role made' : 'Using the role of that name')); data.roles = r.roles; if (r.picker) data.picker = r.picker; g.role = r.role; changed(); shell.redraw(); } catch (e) { mkR.disabled = false; }
    });
    return h('li.role-row', { 'data-game': g.id }, gameIcon(g), h('div.rr-name', {}, h('b', {}, g.short || g.name), rst), h('div.rr-ctl', {}, ro, mkR));
  });
  const ast = statusEl();
  const allRole = data.picker?.allRole;
  const mkAll = h('button.btn.btn-ghost.btn-small', { type: 'button' }, allRole ? 'Make a new All games role' : '+ Make the All games role');
  gate(mkAll, 'roles');
  mkAll.addEventListener('click', async () => { mkAll.disabled = true; try { const r = await saving(ast, () => call('/role/make', { method: 'POST', body: { id: '*all' } }), 'All games role ready'); data.roles = r.roles; if (r.picker) data.picker = r.picker; changed(); shell.redraw(); } catch (e) { mkAll.disabled = false; } });
  const mentionNote = data.bot?.perms?.MENTION_EVERYONE === false ? h('p.hint', {}, 'PatchPing can only ping roles that are "mentionable by everyone" (roles it makes are). For the others, give it "Mention @everyone, @here and All Roles" (the second invite).') : null;
  const rolesCard = card('Ping roles', '= /updates ping', rows.length ? h('ul.role-list', {}, ...rows) : h('div.empty-state', {}, navIcon('games'), h('b', {}, 'No game is on yet'), h('span', {}, 'Switch games on first, then pick who each one pings.')),
    ctlRow('All games role', `${allRole ? roleName(allRole) + ': ' : 'None yet: '}one role for every game, given by the game picker. ${H('Ping All', '')}`, mkAll, ast), mentionNote);
  return [secHead('Channel & pings', 'Where updates go, and who they ping.'), h('div.cols-2', {}, chanCard, pingsCard), h('div', { style: 'margin-top:16px' }, rolesCard)];
}

// ---- Game picker (public/js/picker.js), with the permission it needs
function pickerSec() {
  const miss = missing('picker');
  return [secHead('Game picker', 'A message where members react (or press Pick my games) to get a game\'s role. Members can also use /mysettings. Picking every game = All games, one role for everything.'),
    miss.length ? h('div.notice.warn', {}, `The game picker needs ${miss.join(', ')}. Switch ${miss.length === 1 ? 'it' : 'them'} on for PatchPing, or re-invite it.`) : null,
    pickerSection({ data, call, chName, roleName, changed: () => changed() })];
}

// ---- DMs
function dmsSec() {
  const s = data.stats || {};
  const st = statusEl();
  const t = h('button.btn.btn-ghost', { type: 'button', disabled: !data.me }, navIcon('dms'), 'Send me a test DM');
  t.addEventListener('click', async () => { t.disabled = true; try { await saving(st, () => call('/test-dm', { method: 'POST', body: {} }), 'Test DM sent: check your DMs with PatchPing'); } catch (e) { /* shown */ } finally { setTimeout(() => { t.disabled = false; }, 1500); } });
  const per = Object.entries(s.dmFollowers || {}).sort((a, b) => b[1] - a[1]);
  const byId = new Map(data.games.map((g) => [g.id, g]));
  return [secHead('DMs', 'Members can get their games in DMs too. Every DM has a Stop these DMs button, so each member stays in control.'),
    h('div.cols-2', {},
      card('Switches', 'Saved at once', h('div.stack-tight', {}, serverSwitch('dms', 'DMs from this server'), pickerSwitch('dm', '"DM me" reaction on the picker', 'DM me'))),
      card('Who gets DMs from here', 'Counts only',
        h('div.big-num', {}, String(s.dms || 0), h('span', {}, ` member${s.dms === 1 ? '' : 's'} turned "DM me" on`)),
        per.length ? h('ul.bars', {}, ...per.map(([id, n]) => bar(byId.get(id) || { id, name: id }, n, Math.max(...per.map((x) => x[1]))))) : h('p.hint', {}, 'No DM games from this server yet.'))),
    card('Test', null, ctlRow('Send me a test DM', data.me ? 'A test DM to you, clearly marked as a test (= /updates test where:dm). One every 30 seconds.' : 'This link has no person attached: use /updates test where:dm in Discord.', t, st))];
}
function bar(g, n, max) {
  return h('li.bar-row', {}, gameIcon(g), h('div.bar-main', {}, h('div.bar-top', {}, h('b', {}, g.short || g.name), h('span', {}, String(n))), h('div.bar', { role: 'img', 'aria-label': `${n}` }, h('i', { style: `width:${max ? Math.max(4, Math.round((n / max) * 100)) : 0}%` }))));
}

// ---- Latest updates (= /updates latest): the list, and re-sending them marked as old
let resendPing = false;
function latestText(r) {
  const parts = [];
  const when = (x) => (x.at ? ` (${x.how === 'before' ? 'already out ' : 'dropped '}${ago(x.at)})` : '');
  const L = (list) => list.join(', ');
  parts.push(r.sent.length ? `Re-sent ${r.sent.length} update${r.sent.length === 1 ? '' : 's'}, marked as old: ${r.sent.map((x) => x.name + when(x)).join(', ')}${r.ping ? '' : ' · no ping'}.` : 'Nothing was re-sent.');
  if (r.none.length) parts.push(`No update seen yet for ${L(r.none)}.`);
  if (r.unread.length) parts.push(`Couldn't read ${L(r.unread)} right now.`);
  if (r.noChannel.length) parts.push(`No update channel for ${L(r.noChannel)}.`);
  if (r.failed.length) parts.push(`Couldn't post ${r.failed.map((f) => `${f.name} in ${chName(f.channel) || 'its channel'}`).join(', ')}: ${r.failed[0].error}.`);
  if (r.later.length) parts.push(`Not sent this time: ${L(r.later)}. Try again in a minute.`);
  return parts.join(' ');
}
async function resendLatest(btn, body, st) {
  btn.disabled = true;
  try {
    st?.set('busy', 'Re-sending…');
    const r = await call('/latest', { method: 'POST', body });
    const text = latestText(r);
    st?.set(r.sent.length && !r.failed.length ? 'ok' : 'bad', text);
    toast(text, !r.sent.length || r.failed.length > 0);
  } catch (e) { st?.set('bad', e.message); toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}
function latestSec() {
  const byId = new Map(data.games.map((g) => [g.id, g]));
  const ups = h('ul.list', {}, ...(data.updates.length ? data.updates.map((u) => { const g = byId.get(u.id) || { id: u.id, name: u.game }; return h('li', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('span.g', {}, u.game), ' · ', u.url ? h('a.t', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, u.title) : h('span.t', {}, u.title), h('span.when', {}, ago(u.at)))); })
    : [h('li.plain', {}, h('div.empty-state', {}, navIcon('latest'), h('b', {}, 'No update yet'), h('span', {}, 'Updates of the games that are on show here as they come.')))]));
  const st = statusEl();
  const game = gameSelect('Which games');
  const where = h('select', { 'aria-label': 'Where to post' }, h('option', { value: '' }, "Each game's update channel"), ...data.channels.map((c) => h('option', { value: c.id }, 'All in ' + (c.type === 5 ? '📢 ' : '# ') + c.name)));
  const pingSw = switchEl(resendPing, 'Ping the game roles when re-sending', async (on) => { resendPing = on; });
  const btn = h('button.btn.btn-primary', { type: 'button' }, 'Re-send all latest');
  game.addEventListener('change', () => { btn.textContent = game.value ? 'Re-send latest' : 'Re-send all latest'; });
  btn.addEventListener('click', () => resendLatest(btn, { ...(game.value ? { id: game.value } : {}), ping: resendPing, ...(where.value ? { channel: where.value } : {}) }, st));
  const why = gate(btn, 'post');
  const form = card('Re-send the latest updates', '= /updates latest',
    h('p.hint', {}, 'Posts each game\'s last update again, looking like the real post plus a clear mark: 🔁 Re-sent, when it dropped, and "not a new update". Once a minute per server.'),
    h('div.grid2', {}, h('div.field', {}, h('span.lbl', {}, 'Games'), game), h('div.field', {}, h('span.lbl', {}, 'Where'), where)),
    ctlRow('Ping the roles', data.server.pings ? 'Off by default: an old update usually shouldn\'t ping anyone.' : 'Pings in this server are off, so nobody is pinged anyway.', pingSw),
    h('div.btn-row', { style: 'margin-top:12px' }, btn), st, why);
  return [secHead('Latest updates', 'What PatchPing posted lately, and re-sending it.'), h('div.cols-2', {}, form, h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Latest updates')), ups))];
}

// ---- Test (= /updates test): a post, a ping, a DM, each with a clear answer
function testSec() {
  const mk = (title, text, control, st, why) => h('div.panel.test-card', {}, h('div.panel-body', {}, h('h3', {}, title), h('p.hint', {}, text), control, st, why));
  const s1 = statusEl(), g1 = gameSelect('Game for the test post', { all: 'A plain test (no game)' });
  const b1 = h('button.btn.btn-primary', { type: 'button' }, 'Send a test post');
  b1.addEventListener('click', () => sendTest(b1, g1.value ? { id: g1.value } : {}, s1));
  const w1 = gate(b1, 'post');
  const s2 = statusEl(), g2 = gameSelect('Game for the test ping', { all: null, only: (g) => !!g.role });
  const b2 = h('button.btn.btn-primary', { type: 'button' }, 'Send a test ping');
  b2.addEventListener('click', () => sendTest(b2, { id: g2.value, ping: true }, s2));
  if (!g2.options.length) { b2.disabled = true; g2.append(h('option', { value: '' }, 'No game has a ping role yet')); }
  const w2 = gate(b2, 'post') || (!data.server.pings ? h('p.perm-why', {}, 'Pings in this server are off (Channel & pings), so the test mentions nobody.') : null);
  const s3 = statusEl();
  const b3 = h('button.btn.btn-primary', { type: 'button', disabled: !data.me }, 'Send me a test DM');
  b3.addEventListener('click', async () => { b3.disabled = true; try { await saving(s3, () => call('/test-dm', { method: 'POST', body: {} }), 'Test DM sent: check your DMs with PatchPing'); } catch (e) { /* shown */ } finally { setTimeout(() => { b3.disabled = false; }, 1500); } });
  return [secHead('Test', 'Check that PatchPing can post, ping and DM. Tests are clearly marked as tests. One every 30 seconds.'),
    h('div.test-grid', {},
      mk('Test post', `Posts a sample update in ${chName(data.channel) || 'the update channel'} (or the game's own channel).`, h('div.stack-tight', {}, g1, b1), s1, w1),
      mk('Test ping', "Really mentions that game's ping role, so you see who would be pinged.", h('div.stack-tight', {}, g2, b2), s2, w2),
      mk('Test DM', 'Sends you a test DM, so you know DMs from PatchPing reach you.', h('div.stack-tight', {}, b3), s3, null))];
}

// ---- Members: counts only (who exactly is under Game picker → Member picks)
function membersSec() {
  const s = data.stats || {};
  const byId = new Map(data.games.map((g) => [g.id, g]));
  const per = Object.entries(s.followers || {}).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...per.map((x) => x[1]));
  const num = (n, label) => h('div.kcard.static', {}, h('span.k-l', {}, label), h('span.k-v', {}, String(n)));
  return [secHead('Members', 'How many members follow each game here (counts only, never who). To change one member\'s picks: Game picker → Member picks.'),
    h('div.kcards', {}, num(s.members || 0, 'Members who picked'), num(s.onAll || 0, 'On All games'), num(s.dms || 0, 'With "DM me" on'), num(s.pingsOff || 0, 'Ping me here: off')),
    card('Followers per game', 'From the game picker and /mysettings', per.length ? h('ul.bars', {}, ...per.map(([id, n]) => bar(byId.get(id) || { id, name: id }, n, max)))
      : h('div.empty-state', {}, navIcon('members'), h('b', {}, 'Nobody picked a game yet'), h('span', {}, 'Post the game picker so members can pick (Game picker).')),
    s.onAll ? h('p.hint', {}, `${s.onAll} member${s.onAll === 1 ? ' is' : 's are'} on All games: every update pings them.`) : null)];
}

// ---- Danger zone: leave (after a list of what it deletes), reset
function dangerSec() {
  const zone = h('div.stack');
  const leave = h('button.btn.btn-danger', { type: 'button', 'data-leave': '' }, 'Leave server…');
  const leaveBox = h('div');
  leave.addEventListener('click', async () => {
    if (leaveBox.firstChild) return;
    leave.disabled = true;
    try {
      const pv = await call('/leave', { method: 'POST', body: { preview: true } });
      const list = [...pv.plan.channels.map((c) => `Channel #${c}`), ...(pv.plan.roles ? [`${pv.plan.roles} role${pv.plan.roles === 1 ? '' : 's'} PatchPing made`] : []), ...(pv.plan.picker ? ['The game picker message'] : [])];
      leaveBox.replaceChildren(confirmBox({ title: `Make PatchPing leave ${data.guild.name}?`, text: pv.text, list, yes: list.length ? 'Delete these and leave' : 'Leave this server',
        onNo: () => { leave.disabled = false; },
        onYes: async () => {
          const r = await call('/leave', { method: 'POST', body: { confirm: true } });
          root.replaceChildren(h('div.center-card', {}, h('div.card', {}, h('h1', { style: 'font-size:1.3rem' }, `PatchPing left ${data.guild.name}`),
            h('p.muted', {}, r.text || 'Nothing to delete.'), h('p.muted', {}, `Its settings are kept until ${new Date(r.until).toLocaleDateString()}: add it back before then and they come back (setup makes new channels and roles).`),
            h('div.btn-row', {}, h('a.btn.btn-ghost', { href: '/' }, 'Home page'), h('a.btn.btn-primary', { href: '/servers' }, 'Your servers')))));
        } }));
    } catch (e) { toast(e.message, true); leave.disabled = false; }
  });
  const reset = (scope, label, text) => {
    const b = h('button.btn.btn-danger', { type: 'button', 'data-reset': scope }, label + '…');
    const box = h('div');
    b.addEventListener('click', () => {
      if (box.firstChild) return;
      box.replaceChildren(confirmBox({ title: label + '?', text, yes: label, onNo: () => box.replaceChildren(),
        onYes: async () => { await call('/reset', { method: 'POST', body: { confirm: true, scope } }); data = await call(''); tiles.clear(); render(); shell.show('danger'); toast(label + ': done'); } }));
    });
    return [b, box];
  };
  const [r1, b1] = reset('switches', 'Reset the switches', 'Only the switches: DMs from this server and pings in this server back on; the game picker\'s lock off, DM me on, ping All on, no staff role. Everything else stays (games, channels, ping roles, reactions, members\' picks).');
  const [r2, b2] = reset('everything', 'Reset everything', 'The switches, and: every game off; each game\'s own channel, ping role and picker reaction cleared (hidden games show on the picker again); the update channel, the All games role and the picker\'s All / DM me reactions cleared. Members\' picks are kept, and nothing is deleted in Discord (roles and channels stay there).');
  zone.append(
    h('div.panel.danger', {}, h('div.panel-body', {}, h('h3', {}, 'Leave server'), h('p.hint', {}, H('Leave server', 'PatchPing leaves the server after a confirm.')), h('p.hint', {}, 'You will see exactly what it deletes before anything happens.'), leave, leaveBox)),
    h('div.panel.danger', {}, h('div.panel-body', {}, h('h3', {}, 'Reset settings'), h('p.hint', {}, 'Back to how a new server starts. Asks first.'), h('div.btn-row', {}, r1, r2), b1, b2)));
  return [secHead('Danger zone', 'Asks Discord again that the person this page\'s link was made for still manages this server before anything happens.'),
    h('div.notice.warn', {}, 'Anyone who has this page\'s link can use these buttons until it runs out (30 minutes after /updates web). Don\'t share it; /updates web revoke:True cancels every link for this server.'), zone];
}

function render() {
  const prev = shell?.current;
  shell = appShell([
    ['overview', 'Overview', 'overview', overview],
    ['games', 'Games', 'games', gamesSec],
    ['channel', 'Channel & pings', 'channel', channelSec],
    ['picker', 'Game picker', 'picker', pickerSec],
    ['dms', 'DMs', 'dms', dmsSec],
    ['latest', 'Latest updates', 'latest', latestSec],
    ['test', 'Test', 'test', testSec],
    ['members', 'Members', 'members', membersSec],
    ['danger', 'Danger zone', 'danger', dangerSec],
  ], { head: head(), start: prev || 'overview' });
  root.replaceChildren(shell.root);
  shell.start();
}

load();
