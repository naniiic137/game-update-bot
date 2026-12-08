// The server dashboard (/manage#t=<link from /updates web or "Your servers">): a compact grid of game tiles (real
// icon, name, switch); a tap opens the game's sheet (channel, ping role, test, test ping, last update); the game
// picker (public/js/picker.js).
import { $, h, api, initHeader, takeToken, gameIcon, gameArt, avatar, switchEl, segmented, openSheet, toast, ago, showError, expiryPill } from './common.js';
import { gameTile } from './cards.js';
import { pickerSection } from './picker.js';

initHeader();
const token = takeToken('gub-manage');
const root = $('#app');
const AGAIN = 'For a new one, run /updates web in your server (or open it from Your servers).';
let data = null, filter = 'all', query = '', addMode = 'steam';
const call = (path, opts = {}) => api('/api/manage' + path, { token, ...opts });
const tiles = new Map();

async function load() {
  if (!token) { showError(root, { status: 401, message: 'Open this page with the link from /updates web, or from Your servers after signing in.' }, AGAIN); return; }
  try { data = await call(''); } catch (e) { showError(root, e, AGAIN); return; }
  render();
  document.body.dataset.ready = '1';
}

const chName = (id) => { const c = data.channels.find((x) => x.id === id); return c ? (c.type === 5 ? '📢 ' : '#') + c.name : id ? '#deleted-channel' : null; };
const roleName = (id) => { const r = data.roles.find((x) => x.id === id); return r ? '@' + r.name : id ? '@deleted-role' : null; };
function subLine(g) {
  if (g.problem) return ['⚠ Source unreachable lately', true];
  if (!g.enabled) return ['Off', false];
  const ch = chName(g.channel || data.channel) || 'no channel yet';
  return [ch + (g.role ? ' · ' + roleName(g.role) : ''), false];
}
function channelSelect(value, { withDefault = false, label }) {
  const s = h('select', { 'aria-label': label });
  if (withDefault) s.append(h('option', { value: '' }, `Server channel${data.channel ? ' (' + chName(data.channel) + ')' : ''}`));
  else if (!value) s.append(h('option', { value: '', disabled: true, selected: true }, 'Pick a channel'));
  for (const c of data.channels) s.append(h('option', { value: c.id, selected: c.id === value }, (c.type === 5 ? '📢 ' : '# ') + c.name));
  if (value && !data.channels.some((c) => c.id === value)) s.append(h('option', { value, selected: true }, '(deleted channel)'));
  return s;
}
function roleSelect(value, label) {
  const s = h('select', { 'aria-label': label }, h('option', { value: '' }, 'No ping'));
  for (const r of data.roles) s.append(h('option', { value: r.id, selected: r.id === value }, '@' + r.name + (r.mentionable ? '' : ' (not mentionable)')));
  return s;
}
function stats() {
  const on = data.games.filter((g) => g.enabled);
  return [h('span.stat', {}, `${on.length} game${on.length === 1 ? '' : 's'} on`), h('span.stat', {}, data.channel ? 'Updates in ' + chName(data.channel) : 'No update channel yet'),
    h('span.stat', {}, `${on.filter((g) => g.role).length} with a ping`)];
}

async function sendTest(btn, body) {
  btn.disabled = true;
  try {
    const r = await call('/test', { method: 'POST', body });
    toast(body.ping ? (r.note || 'Test ping sent') : `Test sent to ${chName(r.channel) || 'the channel'}`);
  } catch (e) { toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}

// "Re-send latest" (06/12): each game's last update again, marked as old (POST /api/manage/latest, like /updates latest)
let resendPing = false;
const names = (list) => list.join(', ');
function latestText(r) {
  const parts = [];
  const when = (x) => (x.at ? ` (${x.how === 'before' ? 'already out ' : 'dropped '}${ago(x.at)})` : '');
  parts.push(r.sent.length ? `Re-sent ${r.sent.length} update${r.sent.length === 1 ? '' : 's'}, marked as old: ${r.sent.map((x) => x.name + when(x)).join(', ')}${r.ping ? '' : ' · no ping'}.` : 'Nothing was re-sent.');
  if (r.none.length) parts.push(`No update seen yet for ${names(r.none)}.`);
  if (r.unread.length) parts.push(`Couldn't read ${names(r.unread)} right now.`);
  if (r.noChannel.length) parts.push(`No update channel for ${names(r.noChannel)}.`);
  if (r.failed.length) parts.push(`Couldn't post ${r.failed.map((f) => `${f.name} in ${chName(f.channel) || 'its channel'}`).join(', ')}: ${r.failed[0].error}.`);
  if (r.later.length) parts.push(`Not sent this time: ${names(r.later)}. Try again in a minute.`);
  return parts.join(' ');
}
async function resendLatest(btn, id = null) {
  btn.disabled = true;
  try {
    const r = await call('/latest', { method: 'POST', body: { ...(id ? { id } : {}), ping: resendPing } });
    toast(latestText(r), !r.sent.length || r.failed.length > 0);
  } catch (e) { toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}

function render() {
  const statsEl = h('div.stats', {}, ...stats());
  const head = h('div.app-head', {}, avatar(data.guild.icon, data.guild.name), h('div', {}, h('h1', {}, data.guild.name), h('div.sub', {}, 'Game updates for this server'), statsEl), expiryPill(data.expires, AGAIN));
  const refresh = () => { statsEl.replaceChildren(...stats()); for (const g of data.games) tiles.get(g.id)?.setSub(...subLine(g)); };
  const warn = !data.channel ? h('div.notice.warn', {}, 'Pick the channel where updates are posted first.') : null;

  // ---- the update channel
  const mainSel = channelSelect(data.channel, { label: 'Update channel' });
  mainSel.addEventListener('change', async () => {
    try { await call('/settings', { method: 'POST', body: { channel: mainSel.value } }); data.channel = mainSel.value; toast('Update channel saved'); warn?.remove(); refresh(); } catch (e) { toast(e.message, true); mainSel.value = data.channel || ''; }
  });
  const testBtn = h('button.btn.btn-ghost', { type: 'button' }, 'Send a test');
  testBtn.addEventListener('click', () => sendTest(testBtn, {}));
  const resendAll = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Re-send all latest');
  resendAll.addEventListener('click', () => resendLatest(resendAll));
  const pingSw = switchEl(resendPing, 'Ping the game roles when re-sending', async (on) => { resendPing = on; });
  const resendRow = h('div.opt-row', { style: 'margin-top:10px;flex-wrap:wrap' },
    h('div', { style: 'min-width:0;flex:1 1 220px' }, h('div.opt-name', {}, 'Re-send the latest updates'), h('p.hint', {}, "Each game's last update again, in its channel, marked as old. Once a minute.")),
    h('div.toolbar', {}, h('span.small.muted', {}, 'Ping'), pingSw, resendAll));
  const channelPanel = h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Update channel'), h('span.muted', {}, 'Where updates go unless a game has its own channel')),
    h('div.panel-body', {}, h('div.toolbar', {}, h('div', { style: 'flex:1 1 220px;min-width:0' }, mainSel), testBtn), resendRow));

  // ---- round 2: the server switches (= /updates server): DMs from this server, pings in this server
  const sw = data.server || { dms: true, pings: true };
  const swRow = (key, name, onText, offText) => {
    const hint = h('p.hint', {}, sw[key] ? onText : offText);
    const el = switchEl(sw[key], name, async (on) => {
      const r = await call('/server', { method: 'POST', body: { [key]: on } });
      sw[key] = r.server[key]; data.server = r.server; hint.textContent = sw[key] ? onText : offText;
      toast(`${name}: ${sw[key] ? 'on' : 'off'}`);
    });
    return h('div.opt-row', { 'data-switch': key }, h('div', { style: 'min-width:0;flex:1' }, h('div.opt-name', {}, name), hint), el);
  };
  const serverPanel = h('div.panel', { id: 'server-switches' }, h('div.panel-head', {}, h('h2', {}, 'Server switches'), h('span.muted', {}, 'For the whole server (= /updates server)')),
    h('div.panel-body.stack-tight', {},
      swRow('dms', 'DMs from this server', "On: members who press DM me on the game picker get their games in DMs.", "Off: PatchPing sends no DM that comes from this server, and the game picker hides DM me. Games members turned on in their own DM games still come."),
      swRow('pings', 'Pings in this server', "On: update posts mention each game's ping role (and the All games role).", 'Off: update posts still go to the channels, but mention nobody.')));

  // ---- the game picker (members react to get a game's role)
  const picker = data.picker ? pickerSection({ data, call, chName, roleName, changed: () => {
    // "Make channel" makes it the update channel, and new channels or roles show in the menus
    if (data.picker?.updateChannel) data.channel = data.picker.updateChannel;
    mainSel.replaceChildren(...channelSelect(data.channel, { label: 'Update channel' }).children); mainSel.value = data.channel || '';
    if (data.channel) warn?.remove();
    refresh();
  } }) : null;

  // ---- the games: a grid of tiles
  const search = h('input', { type: 'search', placeholder: 'Search games', 'aria-label': 'Search games', value: query });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); drawGames(); });
  const count = h('span.muted.small');
  const grid = h('div');
  const bar = h('div.games-bar', {}, h('h2', {}, 'Games'), count, h('div.toolbar', {}, search, segmented('Show', [['all', 'All'], ['on', 'On only']], filter, (k) => { filter = k; drawGames(); })));
  function drawGames() {
    count.textContent = `${data.games.filter((g) => g.enabled).length} on`;
    const show = data.games.filter((g) => (filter === 'all' || g.enabled) && (!query || g.name.toLowerCase().includes(query) || (g.short || '').toLowerCase().includes(query)));
    const parts = [];
    for (const [k, title] of [['cat', 'Built-in and popular'], ['own', 'Added by this server']]) {
      const part = show.filter((g) => g.group === k);
      if (part.length) parts.push(h('div.group-title', {}, title), h('div.tiles', {}, ...part.map(tileFor)));
    }
    grid.replaceChildren(...(parts.length ? parts : [h('div.note', {}, filter === 'on' ? 'No game is on yet. Switch some on in "All".' : 'No game by that name. Add it below.')]));
  }
  function setEnabled(g, on) { g.enabled = on; tiles.get(g.id)?.setOn(on); refresh(); count.textContent = `${data.games.filter((x) => x.enabled).length} on`; }
  function tileFor(g) {
    const t = gameTile(g, { on: g.enabled, sub: subLine(g)[0], warn: subLine(g)[1], label: `${g.name} updates`,
      onToggle: async (on) => { await call('/game', { method: 'POST', body: { id: g.id, enabled: on } }); setEnabled(g, on); toast(on ? `${g.name} is on` : `${g.name} is off`); },
      onOpen: () => openGame(g) });
    tiles.set(g.id, t);
    return t;
  }
  function openGame(g) {
    openSheet((d) => {
      const sw = switchEl(g.enabled, `${g.name} updates`, async (on) => { await call('/game', { method: 'POST', body: { id: g.id, enabled: on } }); setEnabled(g, on); toast(on ? `${g.name} is on` : `${g.name} is off`); }, 'switch.big');
      const ch = channelSelect(g.channel, { withDefault: true, label: `Channel for ${g.name}` });
      ch.addEventListener('change', async () => { try { await call('/game', { method: 'POST', body: { id: g.id, channel: ch.value || null } }); g.channel = ch.value || null; refresh(); toast('Channel saved'); } catch (e) { toast(e.message, true); ch.value = g.channel || ''; } });
      const ro = roleSelect(g.role, `Ping role for ${g.name}`);
      const pingBtn = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Test ping');
      const newRole = h('button.btn.btn-ghost.btn-small', { type: 'button', title: 'Make a role for this game and use it' }, '+ New role');
      newRole.addEventListener('click', async () => {
        newRole.disabled = true;
        try {
          const r = await call('/role/make', { method: 'POST', body: { id: g.id } });
          data.roles = r.roles; if (r.picker) data.picker = r.picker; g.role = r.role;
          ro.replaceChildren(...roleSelect(g.role, `Ping role for ${g.name}`).children); ro.value = g.role || '';
          refresh(); paintPing(); toast(r.made.length ? 'Role made: ' + roleName(g.role) : 'Using ' + roleName(g.role));
        } catch (e) { toast(e.message, true); } finally { newRole.disabled = false; }
      });
      const pingHint = h('p.hint', {});
      const paintPing = () => { pingBtn.disabled = !g.role; pingHint.textContent = g.role ? `Test ping really mentions ${roleName(g.role)} in ${chName(g.channel || data.channel) || 'the channel'}.` : 'Pick a ping role to test it.'; };
      ro.addEventListener('change', async () => { try { await call('/game', { method: 'POST', body: { id: g.id, role: ro.value || null } }); g.role = ro.value || null; refresh(); paintPing(); toast(ro.value ? 'Ping saved' : 'No ping'); } catch (e) { toast(e.message, true); ro.value = g.role || ''; } });
      const test = h('button.btn.btn-primary.btn-small', { type: 'button' }, 'Send test');
      test.addEventListener('click', () => sendTest(test, { id: g.id }));
      pingBtn.addEventListener('click', () => sendTest(pingBtn, { id: g.id, ping: true }));
      paintPing();
      const again = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Re-send latest'); // a game that is off: the answer says so
      again.addEventListener('click', () => resendLatest(again, g.id));
      const againHint = h('p.hint', {}, `Posts its last update again in ${chName(g.channel || data.channel) || 'its channel'}, marked as old, ${resendPing ? 'with its ping' : 'without a ping (the Ping switch by Re-send all latest adds it)'}.`);
      const last = g.last ? h('div.kv', {}, h('span.lbl', {}, 'Last update'), g.last.url ? h('a', { href: g.last.url, target: '_blank', rel: 'noopener noreferrer' }, g.last.title) : g.last.title, ' · ', ago(g.last.at))
        : h('div.kv', {}, h('span.lbl', {}, 'Last update'), 'None seen yet. A game you switch on starts quietly: the next update is the first one posted.');
      const body = h('div.sheet-body', {},
        h('div.grid2', {}, h('div.field', {}, h('span.lbl', {}, 'Channel'), ch), h('div.field', {}, h('span.lbl', {}, 'Ping role'), ro)),
        h('div', {}, h('div.btn-row', {}, test, pingBtn, newRole), pingHint),
        h('div', {}, h('div.btn-row', {}, again), againHint),
        last,
        g.problem ? h('div.kv.warn', {}, h('span.lbl', {}, 'Problem'), 'The source could not be read lately: ' + g.problem) : null,
        h('p.hint', {}, g.about));
      if (g.group === 'own') {
        const rm = h('button.btn.btn-danger.btn-small', { type: 'button' }, 'Remove from this server');
        rm.addEventListener('click', async () => {
          if (!confirm(`Remove ${g.name} from this server?`)) return;
          try { await call('/remove', { method: 'POST', body: { id: g.id } }); data.games = data.games.filter((x) => x.id !== g.id); d.close(); drawGames(); refresh(); toast(`${g.name} removed`); } catch (e) { toast(e.message, true); }
        });
        body.append(h('div', {}, rm));
      }
      return [gameArt(g), h('div.sheet-head', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('h2', {}, g.name), h('div.src', {}, g.source || '')), sw), body];
    }, `${g.name} settings`);
  }
  drawGames();

  // ---- add a game
  const addBody = h('div.panel-body');
  const addPanel = h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Add a game'), h('div', { style: 'margin-left:auto' }, segmented('What to add', [['steam', 'Steam game'], ['feed', 'RSS / Atom feed']], addMode, (k) => { addMode = k; drawAdd(); }))), addBody);
  async function added(r) {
    toast(r.catalog ? `${r.source.name} is on (it was in the catalogue)` : `${r.source.name} added and switched on`);
    data = await call(''); tiles.clear(); render();
  }
  function drawAdd() {
    if (addMode === 'steam') {
      const q = h('input', { type: 'search', placeholder: 'Search Steam, e.g. Valheim', 'aria-label': 'Search Steam games' });
      const only = h('select', { 'aria-label': 'Which posts' }, h('option', { value: 'patch' }, 'Patch notes and updates'), h('option', { value: 'all' }, 'All official news'));
      const go = h('button.btn.btn-primary', { type: 'button' }, 'Search');
      const results = h('ul.results');
      const run = async () => {
        if (q.value.trim().length < 2) return;
        go.disabled = true;
        try {
          const r = await call('/search?q=' + encodeURIComponent(q.value.trim()));
          results.replaceChildren(...(r.results.length ? r.results.map((x) => {
            const b = h('button.btn.btn-ghost.btn-small', { type: 'button', disabled: x.on }, x.on ? 'On' : 'Add');
            b.addEventListener('click', async () => { b.disabled = true; try { await added(await call('/add', { method: 'POST', body: { steam: String(x.appid), only: only.value } })); } catch (e) { toast(e.message, true); b.disabled = false; } });
            return h('li.result', {}, gameArt({ id: 'steam:' + x.appid, name: x.name, art: x.art }), h('div.r-body', {}, h('div.n', {}, x.name, h('small', {}, `Steam app ${x.appid}${x.catalog ? ' · in the catalogue' : ''}`)), b));
          }) : [h('li.note', {}, 'Nothing found. Try the app id or the store link.')]));
        } catch (e) { toast(e.message, true); } finally { go.disabled = false; }
      };
      go.addEventListener('click', run);
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
      addBody.replaceChildren(h('div.toolbar', {}, q, go), h('div.field', { style: 'margin-top:10px' }, h('span.lbl', {}, 'Announce'), only), results);
    } else {
      const url = h('input', { type: 'url', placeholder: 'https://example.com/feed.xml', 'aria-label': 'Feed link', inputmode: 'url' });
      const name = h('input', { type: 'text', placeholder: 'Name (optional)', 'aria-label': 'Name', maxlength: 80 });
      const word = h('input', { type: 'text', placeholder: 'Only titles with… (optional)', 'aria-label': 'Only titles with this word', maxlength: 40 });
      const go = h('button.btn.btn-primary', { type: 'button' }, 'Add the feed');
      go.addEventListener('click', async () => {
        go.disabled = true;
        try { await added(await call('/add', { method: 'POST', body: { feed: url.value.trim(), name: name.value.trim() || undefined, filter: word.value.trim() || undefined } })); } catch (e) { toast(e.message, true); } finally { go.disabled = false; }
      });
      addBody.replaceChildren(h('div.feed-form', {}, h('div.field', {}, h('span.lbl', {}, 'RSS or Atom link'), url), h('div.row2', {}, name, word), h('div', {}, go)),
        h('p.hint', { style: 'margin-top:10px' }, 'What is in the feed now is saved, not posted: only new posts are announced.'));
    }
  }
  drawAdd();

  // ---- latest updates, problems
  const byId = new Map(data.games.map((g) => [g.id, g]));
  const ups = h('ul.list', {}, ...(data.updates.length ? data.updates.map((u) => { const g = byId.get(u.id) || { id: u.id, name: u.game }; return h('li', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('span.g', {}, u.game), ' · ', u.url ? h('a.t', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, u.title) : h('span.t', {}, u.title), h('span.when', {}, ago(u.at)))); })
    : [h('li.plain.muted', {}, 'No update yet for the games that are on. They show up here as they come.')]));
  const named = (s) => String(s).replace(/<#(\d+)>/g, (m, id) => chName(id) || '#deleted-channel');
  const probs = h('ul.list', {}, ...(data.failures.length ? data.failures.map((f) => h('li.plain.bad', {}, named(f.error), h('span.when', {}, (f.game ? f.game + ' · ' : '') + ago(f.at))))
    : [h('li.plain.muted', {}, 'Nothing went wrong lately.')]));
  const side = h('div.stack', {}, h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Latest updates')), ups),
    h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Problems')), probs),
    h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Good to know')), h('div.panel-body.small.muted', {},
      h('p', {}, 'Changes save right away. Tap a game for its channel, its ping role and the tests.'),
      h('p', { style: 'margin:0' }, 'Only staff (Manage Server or Administrator) can use /updates here. Members change their own games, pings and DMs with /mysettings.'))));

  root.replaceChildren(head, warn || '', channelPanel, serverPanel, picker || '', bar, grid, h('div.cols-2', {}, addPanel, side));
}

load();
