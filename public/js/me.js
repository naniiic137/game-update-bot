// The personal page (/me#t=<link from /updates dm>): which games come to your DMs.
import { $, $$, h, api, themeToggle, takeToken, gameAvatar, switchEl, toast, ago, showError, initials } from './common.js';

themeToggle();
const token = takeToken('gub-me');
const root = $('#app');
const AGAIN = 'Run /updates dm for a new link.';
let data = null, filter = 'all', query = '';
const call = (path, opts = {}) => api('/api/me' + path, { token, ...opts });

async function load() {
  if (!token) { showError(root, { status: 401, message: 'Open this page with the link from /updates dm.' }, AGAIN); return; }
  try { data = await call(''); } catch (e) { showError(root, e, AGAIN); return; }
  render();
  document.body.dataset.ready = '1';
}

function render() {
  const who = data.user.name || 'you';
  const minutes = () => Math.max(0, Math.round((data.expires - Date.now()) / 60000));
  const exp = h('span.expires', {}, `Link works for ${minutes()} more min`);
  setInterval(() => { exp.textContent = minutes() > 0 ? `Link works for ${minutes()} more min` : 'Link expired: run /updates dm again'; }, 30000);
  const head = h('div.app-head', {}, h('div.server-ava', { 'aria-hidden': 'true' }, initials(who)), h('div', {}, h('h1', {}, 'My DM updates'), h('div.muted.small', {}, `For ${who}: these games come straight to your DMs`)), exp);

  let notice = null;
  if (data.blocked) {
    const again = h('button.btn.btn-ghost.btn-small', { type: 'button', style: 'margin-left:8px' }, 'Try DMs again');
    again.addEventListener('click', async () => { try { await call('/unblock', { method: 'POST', body: {} }); notice.remove(); toast('DMs are on again'); } catch (e) { toast(e.message, true); } });
    notice = h('div.notice.bad', {}, 'Discord refused our last DM, so DMs are paused. Open your DMs to the bot (share a server with it, or add it to your apps), then ', again);
  }

  const search = h('input', { type: 'search', placeholder: 'Search games', 'aria-label': 'Search games' });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); draw(); });
  const seg = h('div.seg', { role: 'group', 'aria-label': 'Show' }, ...[['all', 'All'], ['on', 'On']].map(([k, label]) => {
    const b = h('button', { type: 'button', 'aria-pressed': String(filter === k) }, label);
    b.addEventListener('click', () => { filter = k; $$('button', seg).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
    return b;
  }));
  const count = h('span.muted');
  const list = h('ul.game-list');
  function draw() {
    count.textContent = `${data.games.filter((g) => g.enabled).length} on`;
    const show = data.games.filter((g) => (filter === 'all' || g.enabled) && (!query || g.name.toLowerCase().includes(query)));
    list.replaceChildren(...(show.length ? show.map((g) => {
      const row = h('li.game-row', { 'data-game': g.id });
      row.append(gameAvatar(g), h('div', { style: 'min-width:0' }, h('div.name', {}, g.name), h('div.about', {}, g.about)),
        switchEl(g.enabled, `${g.name} in my DMs`, async (on) => { await call('/game', { method: 'POST', body: { id: g.id, enabled: on } }); g.enabled = on; count.textContent = `${data.games.filter((x) => x.enabled).length} on`; toast(on ? `${g.name} will come to your DMs` : `No more ${g.name} DMs`); }));
      return row;
    }) : [h('li.empty', {}, filter === 'on' ? 'Nothing on yet.' : 'No game by that name.')]));
  }
  draw();
  const panel = h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Games'), count, h('div.toolbar', { style: 'margin-left:auto;flex:1 1 260px;justify-content:flex-end' }, search, seg)), list);
  const ups = h('ul.list', {}, ...(data.updates.length ? data.updates.map((u) => h('li', {}, h('span.g', {}, u.game), ' · ', u.url ? h('a', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, u.title) : u.title, h('span.when', {}, ago(u.at))))
    : [h('li.muted', {}, 'No update yet for your games.')]));
  const side = h('div', {}, h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Latest updates')), ups),
    h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Good to know')), h('div.panel-body.small.muted', {},
      h('p', {}, 'Discord only delivers DMs from the bot while you share a server with it, or after you add it to your apps.'),
      h('p', { style: 'margin:0' }, 'Want a game that isn\'t listed? Ask a server manager to add it with /updates add, then pick it with /updates dm in that server.'))));
  root.replaceChildren(head, h('div.layout', {}, h('div', {}, notice, panel), side));
}

load();
