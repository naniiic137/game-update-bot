// The personal page (/me#t=<link from /updates dm, or "My DM updates" after signing in). Web round 3 (08/12): all of
// /mysettings on the website, in the same app shell as the dashboard: your games in each server (add or remove, the
// same roles and rules as the game picker), Ping me here per server, DM me my games per server, DMs from PatchPing on
// or off, your DM games, muted games (unmute), a test DM, sign out, and the servers you manage.
import { $, h, api, initHeader, session, signOut, takeToken, gameIcon, gameArt, avatar, switchEl, segmented, openSheet, toast, ago, showError, expiryPill,
  appShell, statusEl, saving, ctlRow, skeleton, navIcon } from './common.js';
import { gameTile } from './cards.js';

initHeader();
const token = takeToken('gub-me');
const root = $('#app');
const AGAIN = 'For a new one, use /updates dm in your DMs with PatchPing (or sign in on the home page).';
let data = null, help = {}, filter = 'all', query = '', shell = null, signedIn = null;
const call = (path, opts = {}) => api('/api/me' + path, { token, ...opts });
const H = (name, fallback = '') => help[name] || fallback;

async function load() {
  if (!token) { showError(root, { status: 401, message: 'Open this page with the link from /updates dm, or with "My DM updates" after signing in.' }, AGAIN); return; }
  const pub = api('/api/public').catch(() => null);
  try { data = await call(''); } catch (e) { showError(root, e, AGAIN); return; }
  const [p, s] = await Promise.all([pub, session()]);
  for (const x of [...(p?.help?.settings?.staff || []), ...(p?.help?.settings?.members || [])]) help[x.name] = x.what;
  signedIn = s?.user && s.user.id === data.user.id ? s : null;
  render();
  document.body.dataset.ready = '1';
}

const secHead = (title, text) => h('div.sec-head', {}, h('h2', {}, title), text ? h('p.muted', {}, text) : null);
const onCount = () => data.games.filter((g) => g.enabled).length;

async function testDm(btn, id, st) {
  btn.disabled = true;
  try { await saving(st, () => call('/test', { method: 'POST', body: id ? { id } : {} }), 'Test DM sent: check your DMs with PatchPing'); toast('Test DM sent'); }
  catch (e) { toast(e.message, true); } finally { setTimeout(() => { btn.disabled = false; }, 1500); }
}
function forget() { try { sessionStorage.removeItem('gub-me'); } catch (e) { /* gone */ } location.href = '/'; }

function head() {
  const who = data.user.name || 'you';
  const st = statusEl();
  const t = h('button.btn.btn-primary.btn-small', { type: 'button' }, navIcon('dms'), 'Test my DMs');
  t.addEventListener('click', () => testDm(t, null, st));
  const out = signedIn ? h('button.btn.btn-ghost.btn-small', { type: 'button', on: { click: signOut } }, 'Sign out') : h('button.btn.btn-ghost.btn-small', { type: 'button', title: 'Forget this page\'s link on this device', on: { click: forget } }, 'Sign out');
  return h('div.app-head', {}, avatar(data.user.avatar, who),
    h('div', {}, h('h1', {}, 'My settings'), h('div.sub', {}, `For ${who}: your games, pings and DMs from PatchPing`), h('div.stats', {}, h('span.stat', {}, data.dmsOff ? 'DMs: off' : 'DMs: on'), h('span.stat', {}, `${onCount()} DM game${onCount() === 1 ? '' : 's'}`))),
    h('div.btn-row', {}, t, out), st, expiryPill(data.expires, AGAIN));
}

// ---- Your servers: one card per server, loaded one by one (each asks Discord that you are a member there)
function serversSec() {
  const list = h('div.mserver-list', {}, skeleton(3));
  (async () => {
    let servers = [];
    try { servers = (await call('/servers')).servers; } catch (e) { list.replaceChildren(h('div.notice.bad', {}, e.message)); return; }
    if (!servers.length) {
      list.replaceChildren(h('div.empty-state', {}, navIcon('servers'), h('b', {}, 'No server yet'),
        h('span', {}, signedIn ? 'None of your servers has PatchPing with a game picker yet.' : 'Servers where you picked games show here. Sign in with Discord to see every server you share with PatchPing, or use /mysettings in a server.')));
      return;
    }
    list.replaceChildren(...servers.map((s) => serverCard(s)));
  })();
  return [secHead('Your servers', 'Pick your games in each server (you get each game\'s role, so its updates ping you), and choose how each server reaches you. Same as /mysettings there.'), list];
}
function serverCard(s) {
  const box = h('div.panel.mserver', { 'data-server': s.id }, h('div.panel-head', {}, avatar(s.icon, s.name || 'Server', 's-icon'), h('h2', {}, s.name || 'Server')), h('div.panel-body', {}, skeleton(2)));
  (async () => {
    try { paint(box, (await call('/server?g=' + s.id)).server); }
    catch (e) { box.querySelector('.panel-body').replaceChildren(h('p.hint', {}, e.message)); }
  })();
  return box;
}
function paint(box, sv) {
  const st = statusEl();
  const picks = new Set(sv.picks);
  const head = h('div.panel-head', {}, avatar(sv.icon, sv.name, 's-icon'), h('h2', {}, sv.name),
    sv.locked ? h('span.tag.warn', {}, '🔒 Locked by the staff') : sv.lock ? h('span.tag', {}, `Picks lock ${sv.lockMinutes} min after your first`) : null, sv.staff ? h('span.tag.ok', {}, 'Staff') : null);
  const apply = (r) => { if (r.server) paint(box, r.server); if (r.note) toast(r.note); if (r.swapped) toast('You picked every game, so you are on All games instead (one role, every update).'); };
  const save = async (next) => apply(await saving(st, () => call('/picks', { method: 'POST', body: { guild: sv.id, picks: [...next] } }), 'Saved: your roles follow'));
  const chip = (id, name, g) => {
    const on = picks.has(id);
    const b = h('button.pick-chip', { type: 'button', 'aria-pressed': String(on), disabled: sv.locked, title: on ? `Remove ${name}` : `Add ${name}` }, g ? gameIcon(g) : h('span.pc-e', { 'aria-hidden': 'true' }, sv.all?.emoji || '⭐'), h('span', {}, name), h('span.pc-tick', { 'aria-hidden': 'true' }, on ? '✓' : '+'));
    b.addEventListener('click', async () => {
      const next = new Set(picks);
      if (id === '*all') { if (on) next.clear(); else { next.clear(); next.add('*all'); } } else { next.delete('*all'); if (on) next.delete(id); else next.add(id); }
      box.querySelectorAll('.pick-chip').forEach((x) => { x.disabled = true; });
      try { await save(next); } catch (e) { toast(e.message, true); paint(box, sv); }
    });
    return b;
  };
  const chips = h('div.pick-chips', { role: 'group', 'aria-label': `Your games in ${sv.name}` }, ...sv.games.map((g) => chip(g.id, g.short || g.name, g)), sv.all ? chip('*all', 'All games', null) : null);
  const empty = !sv.games.length ? h('p.hint', {}, "This server hasn't set up game roles yet, so there's nothing to pick here. Ask an admin (they post the game picker).") : null;
  const pst = statusEl();
  const pingSw = switchEl(!sv.pingsOff, `Ping me here in ${sv.name}`, async (on) => { const r = await saving(pst, () => call('/pings', { method: 'POST', body: { guild: sv.id, on } }), on ? 'Ping me here: on' : 'Ping me here: off'); apply(r); });
  const dst = statusEl();
  const dmSw = sv.dmShown ? switchEl(sv.dm, `DM me my games from ${sv.name}`, async (on) => { const r = await saving(dst, () => call('/dmme', { method: 'POST', body: { guild: sv.id, on } }), on ? 'DM me: on' : 'DM me: off'); apply(r); }) : null;
  box.replaceChildren(head, h('div.panel-body', {},
    h('div.lbl', {}, 'Your games here'), chips, empty, st,
    sv.locked ? h('p.hint', {}, "Your picks are locked by the server's staff. Ask a moderator to change them. Ping me here and DMs still work.") : h('p.hint', {}, `Tap to add or remove.${sv.all ? ' All games = one role for every game.' : ''} Picking every game puts you on All games.`),
    h('div.stack-tight', { style: 'margin-top:12px' },
      ctlRow('Ping me here', (sv.serverPingsOff ? 'The staff turned pings off in this server for now. ' : '') + H('Ping me here', 'Off: you lose this server\'s game roles; your picks are kept.'), pingSw, pst, { 'data-ctl': 'pings' }),
      sv.dmShown ? ctlRow('DM me my games', H('DM me my games', 'The games you pick here also come to your DMs.'), dmSw, dst, { 'data-ctl': 'dmme' })
        : ctlRow('DM me my games', sv.serverDmsOff ? "DMs from this server are off (the staff's choice). Your own DM games still come." : "This server's game picker doesn't offer DMs.", null))));
}

// ---- DMs: the one switch for every DM, and the test
function dmsSec() {
  const st = statusEl();
  const sw = switchEl(!data.dmsOff, 'DMs from PatchPing', async (on) => {
    await saving(st, () => call('/dms', { method: 'POST', body: { on } }), on ? 'DMs are on' : 'DMs are off: nothing is sent to you, from any server');
    data.dmsOff = !on; shell.markDirty();
  });
  const tst = statusEl();
  const t = h('button.btn.btn-ghost', { type: 'button' }, 'Send me a test DM');
  t.addEventListener('click', () => testDm(t, null, tst));
  const notice = data.blocked && !data.dmsOff ? (() => {
    const again = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Try DMs again');
    const n = h('div.notice.bad', {}, h('span', { style: 'flex:1 1 240px;min-width:0' }, 'Discord refused our last DM, so your DMs are paused. Open your DMs to PatchPing (share a server with it, or add it to your apps), press Send me a test DM, then:'), again);
    again.addEventListener('click', async () => { try { await call('/unblock', { method: 'POST', body: {} }); n.remove(); toast('DMs are on again'); } catch (e) { toast(e.message, true); } });
    return n;
  })() : null;
  return [secHead('DMs', 'Every DM from PatchPing has a Stop these DMs button too.'), notice,
    h('div.panel', {}, h('div.panel-body.stack-tight', {},
      ctlRow('DMs from PatchPing', H('Stop these DMs', 'One switch for every DM from PatchPing, from every server.'), sw, st, { 'data-ctl': 'dms' }),
      ctlRow('Test my DMs', 'Discord only delivers DMs while you share a server with PatchPing, or after you add it to your apps. This checks it now.', t, tst)))];
}

// ---- DM games: tiles, like the dashboard
function gamesSec() {
  const search = h('input', { type: 'search', placeholder: 'Search games', 'aria-label': 'Search games', value: query });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); draw(); });
  const count = h('span.muted.small');
  const grid = h('div.tiles');
  const bar = h('div.games-bar', {}, count, h('div.toolbar', {}, search, segmented('Show', [['all', 'All'], ['on', 'On only']], filter, (k) => { filter = k; draw(); })));
  const tiles = new Map();
  const sub = (g) => (g.enabled ? (g.last ? 'Last: ' + ago(g.last.at) : 'In your DMs') : 'Off');
  const setOn = async (g, on) => {
    await call('/game', { method: 'POST', body: { id: g.id, enabled: on } });
    g.enabled = on; tiles.get(g.id)?.setOn(on); tiles.get(g.id)?.setSub(sub(g)); count.textContent = `${onCount()} on`;
    data.muted = (data.muted || []).filter((m) => !(on && m.id === g.id)); shell.markDirty();
    toast(on ? `${g.name} will come to your DMs` : `No more ${g.name} DMs`);
  };
  function draw() {
    count.textContent = `${onCount()} on`;
    const show = data.games.filter((g) => (filter === 'all' || g.enabled) && (!query || g.name.toLowerCase().includes(query)));
    grid.replaceChildren(...(show.length ? show.map((g) => {
      const t = gameTile(g, { on: g.enabled, sub: sub(g), label: `${g.name} in my DMs`, onToggle: (on) => setOn(g, on), onOpen: () => openGame(g) });
      tiles.set(g.id, t);
      return t;
    }) : [h('div.empty-state.empty', {}, navIcon('games'), h('b', {}, filter === 'on' ? 'Nothing on yet' : 'No game by that name'), h('span', {}, filter === 'on' ? 'Switch some games on in "All".' : 'Ask a server admin to add it with /updates add.'))]));
  }
  function openGame(g) {
    openSheet(() => {
      const sw = switchEl(g.enabled, `${g.name} in my DMs`, (on) => setOn(g, on), 'switch.big');
      const st = statusEl();
      const t = h('button.btn.btn-ghost.btn-small', { type: 'button' }, `Send me a test ${g.short || g.name} DM`);
      t.addEventListener('click', () => testDm(t, g.id, st));
      const last = g.last ? h('div.kv', {}, h('span.lbl', {}, 'Last update'), g.last.url ? h('a', { href: g.last.url, target: '_blank', rel: 'noopener noreferrer' }, g.last.title) : g.last.title, ' · ', ago(g.last.at))
        : h('div.kv', {}, h('span.lbl', {}, 'Last update'), 'Updates show up here once this game is on.');
      return [gameArt(g), h('div.sheet-head', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('h2', {}, g.name), h('div.src', {}, g.source || '')), sw),
        h('div.sheet-body', {}, h('div.btn-row', {}, t), st, last, h('p.hint', {}, g.about))];
    }, `${g.name} in my DMs`);
  }
  draw();
  return [secHead('My DM games', 'These games come straight to your DMs, whatever server you are in.'), data.dmsOff ? h('div.notice.warn', {}, 'Your DMs from PatchPing are off (DMs section), so nothing is sent. Your games are kept.') : null, bar, grid];
}

// ---- Muted games (the Mute button under an update DM)
function mutedSec() {
  const muted = data.muted || [];
  const byId = new Map(data.games.map((g) => [g.id, g]));
  const list = h('ul.list.muted-list', {}, ...muted.map((m) => {
    const st = statusEl();
    const b = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Unmute');
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { const r = await saving(st, () => call('/unmute', { method: 'POST', body: { id: m.id } }), 'Unmuted'); data.muted = r.muted; const g = byId.get(m.id); if (g) g.enabled = true; shell.markDirty(); setTimeout(() => shell.redraw(), 900); toast(`${m.name} comes to your DMs again`); }
      catch (e) { b.disabled = false; }
    });
    return h('li.mute-row', {}, gameIcon(byId.get(m.id) || { id: m.id, name: m.name }), h('div', { style: 'min-width:0' }, h('b', {}, m.name), st), b);
  }));
  return [secHead('Muted games', H('Mute a game', 'A game you muted with the button under its update DM.')),
    muted.length ? h('div.panel', {}, list) : h('div.empty-state', {}, navIcon('mute'), h('b', {}, 'Nothing muted'), h('span', {}, 'The Mute button under an update DM stops just that game; it shows here to undo.'))];
}

// ---- Servers you manage (signed in)
function manageSec() {
  const box = h('div', {}, skeleton(2));
  session().then((s) => {
    if (!s.enabled) { box.replaceChildren(h('p.hint', {}, 'To manage a server: /updates web in that server (you need Manage Server).')); return; }
    if (!s.user) { box.replaceChildren(h('div.empty-state', {}, navIcon('servers'), h('b', {}, 'Sign in to see them'), h('span', {}, 'Sign in with Discord on the home page, or use /updates web in your server.'))); return; }
    const mine = s.servers.filter((g) => g.bot);
    box.replaceChildren(mine.length ? h('div.servers', {}, ...mine.map((g) => {
      const b = h('button.btn.btn-primary.btn-small', { type: 'button' }, 'Open dashboard');
      b.addEventListener('click', async () => { b.disabled = true; try { location.href = (await api('/api/session/open', { method: 'POST', body: { guild: g.id } })).url; } catch (e) { toast(e.message, true); b.disabled = false; } });
      return h('div.server', {}, avatar(g.icon, g.name, 's-icon'), h('div', { style: 'min-width:0' }, h('b', {}, g.name), h('span.tag.ok', {}, 'PatchPing is here')), h('div.btn-row', {}, b));
    })) : h('div.empty-state', {}, navIcon('servers'), h('b', {}, 'No server to manage'), h('span', {}, 'Servers where you have Manage Server and PatchPing is in show here.')));
  });
  return [secHead('Servers I manage', 'Open a server\'s dashboard (Manage Server or Administrator).'), box];
}

function latestSec() {
  const ups = h('ul.list', {}, ...(data.updates.length ? data.updates.map((u) => { const g = data.games.find((x) => x.id === u.id) || { id: u.id, name: u.game }; return h('li', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('span.g', {}, u.game), ' · ', u.url ? h('a.t', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, u.title) : h('span.t', {}, u.title), h('span.when', {}, ago(u.at)))); })
    : [h('li.plain', {}, h('div.empty-state', {}, navIcon('latest'), h('b', {}, 'No update yet'), h('span', {}, 'Updates of your DM games show here.')))]));
  return [secHead('Latest updates', 'The last updates of your DM games.'), h('div.panel', {}, ups)];
}

function render() {
  shell = appShell([
    ['servers', 'Your servers', 'servers', serversSec],
    ['dms', 'DMs', 'bell', dmsSec],
    ['games', 'My DM games', 'dms', gamesSec],
    ['muted', 'Muted games', 'mute', mutedSec],
    ['manage', 'Servers I manage', 'overview', manageSec],
    ['latest', 'Latest updates', 'latest', latestSec],
  ], { head: head(), start: 'servers' });
  root.replaceChildren(shell.root);
  shell.start();
}

load();
