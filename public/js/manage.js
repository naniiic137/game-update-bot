// The server dashboard (/manage#t=<link from /updates web>).
import { $, $$, h, api, themeToggle, takeToken, gameAvatar, switchEl, toast, ago, showError, initials } from './common.js';

themeToggle();
const token = takeToken('gub-manage');
const root = $('#app');
const AGAIN = 'Run /updates web in your server for a new link.';
let data = null, filter = 'all', query = '', addMode = 'steam', expTimer = null;
const call = (path, opts = {}) => api('/api/manage' + path, { token, ...opts });

async function load() {
  if (!token) { showError(root, { status: 401, message: 'Open this page with the link from /updates web.' }, AGAIN); return; }
  try { data = await call(''); } catch (e) { showError(root, e, AGAIN); return; }
  render();
  document.body.dataset.ready = '1';
}

function channelSelect(value, { withDefault = false, label }) {
  const s = h('select', { 'aria-label': label });
  if (withDefault) s.append(h('option', { value: '' }, 'Server channel'));
  else if (!value) s.append(h('option', { value: '', disabled: true, selected: true }, 'Pick a channel'));
  for (const c of data.channels) s.append(h('option', { value: c.id, selected: c.id === value }, (c.type === 5 ? '📢 ' : '# ') + c.name));
  if (value && !data.channels.some((c) => c.id === value)) s.append(h('option', { value, selected: true }, '(deleted channel)'));
  return s;
}
function roleSelect(value) {
  const s = h('select', { 'aria-label': 'Role to mention' }, h('option', { value: '' }, 'No ping'));
  for (const r of data.roles) s.append(h('option', { value: r.id, selected: r.id === value }, '@' + r.name + (r.mentionable ? '' : ' (not mentionable)')));
  return s;
}

function render() {
  const minutes = () => Math.max(0, Math.round((data.expires - Date.now()) / 60000));
  const exp = h('span.expires', { title: 'The link works for a short time only. ' + AGAIN }, `Link works for ${minutes()} more min`);
  clearInterval(expTimer);
  expTimer = setInterval(() => { exp.textContent = minutes() > 0 ? `Link works for ${minutes()} more min` : 'Link expired: run /updates web again'; }, 30000);

  const head = h('div.app-head', {}, h('div.server-ava', { 'aria-hidden': 'true' }, initials(data.guild.name)), h('div', {}, h('h1', {}, data.guild.name), h('div.muted.small', {}, 'Game updates for this server')), exp);
  const warn = !data.channel ? h('div.notice.warn', {}, 'Pick the channel where updates are posted first.') : null;

  // ---- update channel
  const mainSel = channelSelect(data.channel, { label: 'Update channel' });
  mainSel.addEventListener('change', async () => {
    try { await call('/settings', { method: 'POST', body: { channel: mainSel.value } }); data.channel = mainSel.value; toast('Update channel saved'); warn?.remove(); } catch (e) { toast(e.message, true); mainSel.value = data.channel || ''; }
  });
  const testBtn = h('button.btn.btn-ghost', { type: 'button' }, 'Send a test');
  testBtn.addEventListener('click', () => sendTest(testBtn));
  const channelPanel = h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Update channel'), h('span.muted', {}, 'Where updates go unless a game has its own channel')),
    h('div.panel-body', {}, h('div.toolbar', {}, h('div', { style: 'flex:1 1 220px' }, mainSel), testBtn)));

  // ---- games
  const search = h('input', { type: 'search', placeholder: 'Search games', 'aria-label': 'Search games', value: query });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); drawGames(); });
  const seg = h('div.seg', { role: 'group', 'aria-label': 'Show' }, ...[['all', 'All'], ['on', 'On']].map(([k, label]) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(filter === k) }, label);
    b.addEventListener('click', () => { filter = k; $$('button', seg).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); drawGames(); });
    return b;
  }));
  const count = h('span.muted');
  const list = h('ul.game-list');
  const gamesPanel = h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Games'), count, h('div.toolbar', { style: 'margin-left:auto;flex:1 1 260px;justify-content:flex-end' }, search, seg)), list);
  function drawGames() {
    count.textContent = `${data.games.filter((g) => g.enabled).length} on`;
    const show = data.games.filter((g) => (filter === 'all' || g.enabled) && (!query || g.name.toLowerCase().includes(query) || (g.short || '').toLowerCase().includes(query)));
    const groups = [['cat', 'Built-in and popular'], ['own', 'Added by this server']];
    const items = [];
    for (const [k, title] of groups) {
      const part = show.filter((g) => g.group === k);
      if (!part.length) continue;
      items.push(h('li.group-title', {}, title), ...part.map(gameRow));
    }
    list.replaceChildren(...(items.length ? items : [h('li.empty', {}, filter === 'on' ? 'No game is on yet. Switch some on in "All".' : 'No game by that name. Add it below.')]));
  }
  function gameRow(g) {
    const row = h('li.game-row' + (g.enabled ? '' : '.off'), { 'data-game': g.id });
    const sw = switchEl(g.enabled, `${g.name} updates`, async (on) => {
      await call('/game', { method: 'POST', body: { id: g.id, enabled: on } });
      g.enabled = on; row.classList.toggle('off', !on); count.textContent = `${data.games.filter((x) => x.enabled).length} on`;
      toast(on ? `${g.name} is on` : `${g.name} is off`);
    });
    const ch = channelSelect(g.channel, { withDefault: true, label: `Channel for ${g.name}` });
    ch.addEventListener('change', async () => { try { await call('/game', { method: 'POST', body: { id: g.id, channel: ch.value || null } }); g.channel = ch.value || null; toast('Channel saved'); } catch (e) { toast(e.message, true); ch.value = g.channel || ''; } });
    const ro = roleSelect(g.role);
    ro.addEventListener('change', async () => { try { await call('/game', { method: 'POST', body: { id: g.id, role: ro.value || null } }); g.role = ro.value || null; toast(ro.value ? 'Ping saved' : 'No ping'); } catch (e) { toast(e.message, true); ro.value = g.role || ''; } });
    const test = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Test');
    test.addEventListener('click', () => sendTest(test, g.id));
    const opts = h('div.opts', {}, h('div.field', {}, h('span.lbl', {}, 'Channel'), ch), h('div.field', {}, h('span.lbl', {}, 'Ping'), ro), h('div.toolbar', {}, test));
    if (g.group === 'own') {
      const rm = h('button.btn.btn-danger.btn-small', { type: 'button' }, 'Remove');
      rm.addEventListener('click', async () => {
        if (!confirm(`Remove ${g.name} from this server?`)) return;
        try { await call('/remove', { method: 'POST', body: { id: g.id } }); data.games = data.games.filter((x) => x.id !== g.id); drawGames(); toast(`${g.name} removed`); } catch (e) { toast(e.message, true); }
      });
      opts.lastChild.append(rm);
    }
    row.append(gameAvatar(g), h('div', { style: 'min-width:0' }, h('div.name', {}, g.name), h('div.about', {}, g.about)), sw, opts);
    if (g.problem) row.append(h('div.warn-line', {}, '⚠ The source could not be read lately: ' + g.problem));
    return row;
  }
  drawGames();

  // ---- add a game
  const addBody = h('div.panel-body');
  const modeSeg = h('div.seg', { role: 'group', 'aria-label': 'What to add' }, ...[['steam', 'Steam game'], ['feed', 'RSS / Atom feed']].map(([k, label]) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(addMode === k) }, label);
    b.addEventListener('click', () => { addMode = k; $$('button', modeSeg).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); drawAdd(); });
    return b;
  }));
  const addPanel = h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Add a game'), h('div', { style: 'margin-left:auto' }, modeSeg)), addBody);
  async function added(r) {
    toast(r.catalog ? `${r.source.name} is on (it was in the catalogue)` : `${r.source.name} added and switched on`);
    data = await call(''); render();
  }
  function drawAdd() {
    if (addMode === 'steam') {
      const q = h('input', { type: 'search', placeholder: 'Search Steam, e.g. Valheim', 'aria-label': 'Search Steam games' });
      const only = h('select', { 'aria-label': 'Which posts' }, h('option', { value: 'patch' }, 'Patch notes and updates'), h('option', { value: 'all' }, 'All official news'));
      const go = h('button.btn.btn-primary', { type: 'button' }, 'Search');
      const results = h('ul.results');
      const search = async () => {
        if (q.value.trim().length < 2) return;
        go.disabled = true;
        try {
          const r = await call('/search?q=' + encodeURIComponent(q.value.trim()));
          results.replaceChildren(...(r.results.length ? r.results.map((x) => {
            const b = h('button.btn.btn-ghost.btn-small', { type: 'button', disabled: x.on }, x.on ? 'On' : 'Add');
            b.addEventListener('click', async () => { b.disabled = true; try { await added(await call('/add', { method: 'POST', body: { steam: String(x.appid), only: only.value } })); } catch (e) { toast(e.message, true); b.disabled = false; } });
            return h('li', {}, h('div.n', {}, x.name, h('small', {}, `Steam app ${x.appid}${x.catalog ? ' · in the catalogue' : ''}`)), b);
          }) : [h('li', {}, h('div.n.muted', {}, 'Nothing found. Try the app id or the store link.'))]));
        } catch (e) { toast(e.message, true); } finally { go.disabled = false; }
      };
      go.addEventListener('click', search);
      q.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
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
        h('p.small.muted', { style: 'margin:10px 0 0' }, 'What is in the feed now is saved, not posted: only new posts are announced.'));
    }
  }
  drawAdd();

  // ---- side: latest updates, problems
  const ups = h('ul.list', {}, ...(data.updates.length ? data.updates.map((u) => h('li', {}, h('span.g', {}, u.game), ' · ', u.url ? h('a', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, u.title) : u.title, h('span.when', {}, ago(u.at))))
    : [h('li.muted', {}, 'No update yet for the games that are on. They show up here as they come.')]));
  const named = (s) => String(s).replace(/<#(\d+)>/g, (m, id) => { const c = data.channels.find((x) => x.id === id); return c ? '#' + c.name : '#deleted-channel'; });
  const probs = h('ul.list', {}, ...(data.failures.length ? data.failures.map((f) => h('li.bad', {}, named(f.error), h('span.when', {}, (f.game ? f.game + ' · ' : '') + ago(f.at))))
    : [h('li.muted', {}, 'Nothing went wrong lately.')]));
  const side = h('div', {}, addPanel, h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Latest updates')), ups),
    h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Problems')), probs),
    h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Good to know')), h('div.panel-body.small.muted', {},
      h('p', {}, 'Changes save right away. A game you switch on starts quietly: the next update is the first one posted.'),
      h('p', { style: 'margin:0' }, 'Members can follow games in their own DMs with /updates dm.'))));

  root.replaceChildren(head, h('div.layout', {}, h('div', {}, warn, channelPanel, h('div', { style: 'height:18px' }), gamesPanel), side));
}

async function sendTest(btn, id) {
  btn.disabled = true;
  try { const r = await call('/test', { method: 'POST', body: id ? { id } : {} }); const c = data.channels.find((x) => x.id === r.channel); toast(`Test sent${c ? ' to #' + c.name : ''}`); } catch (e) { toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}

load();
