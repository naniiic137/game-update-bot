// The personal page (/me#t=<link from /updates dm, or "My DM updates" after signing in): which games come to your
// DMs, as a compact grid of tiles, with "Test my DMs".
import { $, h, api, initHeader, takeToken, gameIcon, gameArt, avatar, switchEl, segmented, openSheet, toast, ago, showError, expiryPill } from './common.js';
import { gameTile } from './cards.js';

initHeader();
const token = takeToken('gub-me');
const root = $('#app');
const AGAIN = 'For a new one, use /updates dm in your DMs with PatchPing (or sign in on the home page).';
let data = null, filter = 'all', query = '';
const call = (path, opts = {}) => api('/api/me' + path, { token, ...opts });

async function load() {
  if (!token) { showError(root, { status: 401, message: 'Open this page with the link from /updates dm, or with "My DM updates" after signing in.' }, AGAIN); return; }
  try { data = await call(''); } catch (e) { showError(root, e, AGAIN); return; }
  render();
  document.body.dataset.ready = '1';
}

async function testDm(btn, id) {
  btn.disabled = true;
  try { await call('/test', { method: 'POST', body: id ? { id } : {} }); toast('Test DM sent: check your DMs with PatchPing'); notice?.remove(); }
  catch (e) { toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}
let notice = null;

function render() {
  const who = data.user.name || 'you';
  const onCount = () => data.games.filter((g) => g.enabled).length;
  const stat = h('span.stat', {}, `${onCount()} game${onCount() === 1 ? '' : 's'} in your DMs`);
  const testBtn = h('button.btn.btn-primary', { type: 'button' }, 'Test my DMs');
  testBtn.addEventListener('click', () => testDm(testBtn));
  const head = h('div.app-head', {}, avatar(data.user.avatar, who), h('div', {}, h('h1', {}, 'My DM updates'), h('div.sub', {}, `For ${who}: these games come straight to your DMs`), h('div.stats', {}, stat)),
    h('div', { style: 'flex:0 1 auto;display:grid;gap:8px;justify-items:start' }, testBtn, expiryPill(data.expires, AGAIN)));

  notice = null;
  if (data.dmsOff) { // 08/12: they pressed "Stop these DMs"
    const on = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Turn DMs back on');
    on.addEventListener('click', async () => { try { await call('/dms', { method: 'POST', body: { on: true } }); notice.remove(); toast('DMs are on again'); } catch (e) { toast(e.message, true); } });
    notice = h('div.notice.bad', {}, h('span', { style: 'flex:1 1 260px' }, 'Your DMs from PatchPing are off (you pressed Stop these DMs): nothing is sent to you, from any server. Your games below are kept.'), on);
  } else if (data.blocked) {
    const again = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Try DMs again');
    again.addEventListener('click', async () => { try { await call('/unblock', { method: 'POST', body: {} }); notice.remove(); toast('DMs are on again'); } catch (e) { toast(e.message, true); } });
    notice = h('div.notice.bad', {}, h('span', { style: 'flex:1 1 260px' }, 'Discord refused our last DM, so your DMs are paused. Open your DMs to PatchPing (share a server with it, or add it to your apps), press Test my DMs, then:'), again);
  }

  const search = h('input', { type: 'search', placeholder: 'Search games', 'aria-label': 'Search games' });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); draw(); });
  const count = h('span.muted.small');
  const grid = h('div.tiles');
  const bar = h('div.games-bar', {}, h('h2', {}, 'Games'), count, h('div.toolbar', {}, search, segmented('Show', [['all', 'All'], ['on', 'On only']], filter, (k) => { filter = k; draw(); })));
  const tiles = new Map();
  const sub = (g) => (g.enabled ? (g.last ? 'Last: ' + ago(g.last.at) : 'In your DMs') : 'Off');
  const setOn = async (g, on) => {
    await call('/game', { method: 'POST', body: { id: g.id, enabled: on } });
    g.enabled = on; tiles.get(g.id)?.setOn(on); tiles.get(g.id)?.setSub(sub(g));
    count.textContent = `${onCount()} on`; stat.textContent = `${onCount()} game${onCount() === 1 ? '' : 's'} in your DMs`;
    toast(on ? `${g.name} will come to your DMs` : `No more ${g.name} DMs`);
  };
  function draw() {
    count.textContent = `${onCount()} on`;
    const show = data.games.filter((g) => (filter === 'all' || g.enabled) && (!query || g.name.toLowerCase().includes(query)));
    grid.replaceChildren(...(show.length ? show.map((g) => {
      const t = gameTile(g, { on: g.enabled, sub: sub(g), label: `${g.name} in my DMs`, onToggle: (on) => setOn(g, on), onOpen: () => openGame(g) });
      tiles.set(g.id, t);
      return t;
    }) : [h('div.note.empty', {}, filter === 'on' ? 'Nothing on yet. Switch some games on in "All".' : 'No game by that name.')]));
  }
  function openGame(g) {
    openSheet(() => {
      const sw = switchEl(g.enabled, `${g.name} in my DMs`, (on) => setOn(g, on), 'switch.big');
      const t = h('button.btn.btn-ghost.btn-small', { type: 'button' }, `Send me a test ${g.short || g.name} DM`);
      t.addEventListener('click', () => testDm(t, g.id));
      const last = g.last ? h('div.kv', {}, h('span.lbl', {}, 'Last update'), g.last.url ? h('a', { href: g.last.url, target: '_blank', rel: 'noopener noreferrer' }, g.last.title) : g.last.title, ' · ', ago(g.last.at))
        : h('div.kv', {}, h('span.lbl', {}, 'Last update'), 'Updates show up here once this game is on.');
      return [gameArt(g), h('div.sheet-head', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('h2', {}, g.name), h('div.src', {}, g.source || '')), sw),
        h('div.sheet-body', {}, h('div.btn-row', {}, t), last, h('p.hint', {}, g.about))];
    }, `${g.name} in my DMs`);
  }
  draw();

  const ups = h('ul.list', {}, ...(data.updates.length ? data.updates.map((u) => { const g = data.games.find((x) => x.id === u.id) || { id: u.id, name: u.game }; return h('li', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('span.g', {}, u.game), ' · ', u.url ? h('a.t', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, u.title) : h('span.t', {}, u.title), h('span.when', {}, ago(u.at)))); })
    : [h('li.plain.muted', {}, 'No update yet for your games.')]));
  const side = h('div.cols-2', {}, h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Latest updates')), ups),
    h('div.panel', {}, h('div.panel-head', {}, h('h2', {}, 'Good to know')), h('div.panel-body.small.muted', {},
      h('p', {}, 'Discord only delivers DMs from PatchPing while you share a server with it, or after you add it to your apps. Test my DMs checks it right now.'),
      h('p', { style: 'margin:0' }, "Want a game that isn't listed? Ask a server admin to add it with /updates add."))));
  root.replaceChildren(head, notice || '', bar, grid, side);
}

load();
