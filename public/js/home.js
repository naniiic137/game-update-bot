// The home page: invite links, the ways into the dashboard (Discord sign-in when it is on), a live-looking preview of
// the dashboard (sample data, nothing is saved), and the catalogue with the games' real artwork.
import { $, $$, h, api, initHeader, session, signInButton, openMyPage, gameIcon, gameArt, switchEl, segmented, toast } from './common.js';
import { gameCard } from './cards.js';

initHeader();
$$('[data-fake]').forEach((b) => b.addEventListener('click', () => toast(b.dataset.fake)));

// the preview: sample games with their real icons; a tap shows that game's settings like the real dashboard does
const SAMPLE = { fortnite: { on: true, channel: '# game-updates', role: '@Fortnite fans', last: 'Fortnite 43.20 · 2 h ago' }, valorant: { on: true, channel: '# game-updates', role: null, last: 'VALORANT 13.11 · 3 days ago' },
  cs2: { on: true, channel: '# cs2-news', role: '@CS crew', last: 'Counter-Strike 2 Update · yesterday' }, deadlock: { on: true, channel: '# game-updates', role: null, last: 'Gameplay Update · 4 days ago' },
  minecraft: { on: false, channel: '# game-updates', role: null, last: 'Minecraft 1.21.11 · 2 weeks ago' }, rust: { on: false, channel: '# game-updates', role: null, last: 'Rust monthly update · 6 days ago' } };
function preview(catalog) {
  const games = Object.keys(SAMPLE).map((id) => catalog.find((g) => g.id === id)).filter(Boolean);
  const tiles = $('#preview-tiles'), detail = $('#preview-detail');
  let picked = 'fortnite';
  const sub = (s) => (s.on ? `${s.channel}${s.role ? ' · ' + s.role : ''}` : 'Off');
  const show = (g) => {
    picked = g.id;
    $$('.tile', tiles).forEach((t) => t.classList.toggle('picked', t.dataset.game === g.id));
    const s = SAMPLE[g.id];
    detail.replaceChildren(gameArt(g), h('div.sheet-head', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('h2', {}, g.name), h('div.src', {}, g.source))),
      h('div.body', {},
        h('div.field', {}, h('span.lbl', {}, 'Channel'), h('select', { 'aria-label': 'Channel (preview)' }, h('option', {}, s.channel), h('option', {}, '# general'))),
        h('div.field', {}, h('span.lbl', {}, 'Ping role'), h('select', { 'aria-label': 'Ping role (preview)' }, h('option', {}, s.role || 'No ping'), h('option', {}, '@Gamers'))),
        h('div.btn-row', {}, h('button.btn.btn-ghost.btn-small', { type: 'button', on: { click: () => toast(`Test sent to ${s.channel} (preview)`) } }, 'Send test'),
          h('button.btn.btn-ghost.btn-small', { type: 'button', on: { click: () => toast(s.role ? `Test ping sent: it mentioned ${s.role} (preview)` : 'No ping role is set for this game (preview)') } }, 'Test ping')),
        h('div.kv', {}, h('span.lbl', {}, 'Last update'), s.last)));
  };
  tiles.replaceChildren(...games.map((g) => {
    const s = SAMPLE[g.id];
    const t = h('div.tile' + (s.on ? '.on' : ''), { 'data-game': g.id });
    const subEl = h('span.tile-sub', {}, sub(s));
    t.append(h('button.tile-main', { type: 'button', on: { click: () => show(g) } }, gameIcon(g), h('span.tile-name', {}, g.short || g.name), subEl),
      switchEl(s.on, `${g.name} (preview)`, async (on) => { s.on = on; t.classList.toggle('on', on); subEl.textContent = sub(s); toast(`${g.name} ${on ? 'on' : 'off'} (preview: nothing is saved)`); }));
    return t;
  }));
  show(games.find((g) => g.id === picked) || games[0]);
}

// round 2: "Commands and settings", For members / For staff, from the bot's own help (src/help.js via /api/public),
// so the website and /help in Discord always say the same thing
let helpSection = 'members';
try { if (location.hash === '#staff') helpSection = 'staff'; } catch { /* no hash */ }
function helpView(help) {
  const box = $('#help');
  const opts = (o) => { const k = Object.entries(o || {}); return k.length ? h('ul.opts', {}, ...k.map(([n, t]) => h('li', {}, h('code', {}, n), ' ', t))) : null; };
  const cmdRow = (c, who) => h('tr', {}, h('td', {}, h('code', {}, c.cmd), h('span.who-tag', {}, who(c))),
    h('td', {}, h('div', {}, c.what), h('div.ex', {}, 'Example: ', h('code', {}, c.example)), opts(c.options)));
  const setRow = (x) => h('tr', {}, h('td', {}, h('b', {}, x.name), h('span.who-tag', {}, x.where)), h('td', {}, x.what));
  const draw = () => {
    const staff = helpSection === 'staff';
    box.replaceChildren(
      h('h3.help-h', {}, staff ? 'Commands for staff' : 'Commands for members'),
      h('table.cmds', {}, h('tbody', {}, ...(staff ? help.staff.map((c) => cmdRow(c, () => 'Staff (Manage Server or Administrator)')) : help.members.map((c) => cmdRow(c, (x) => x.where === 'anywhere' ? 'Everyone, anywhere' : 'Everyone, ' + x.where))))),
      h('h3.help-h', {}, staff ? 'Settings for staff (per server)' : 'Your own switches'),
      h('table.cmds', {}, h('tbody', {}, ...(staff ? help.settings.staff : help.settings.members).map(setRow))));
  };
  $('#help-switch').replaceChildren(segmented('Show the commands for', [['members', 'For members'], ['staff', 'For staff']], helpSection, (k) => { helpSection = k; draw(); }));
  draw();
}

(async () => {
  let p = null;
  try { p = await api('/api/public'); } catch (e) { p = null; }
  if (p?.invite) { $('#invite').href = p.invite; $('#invite-pings').href = p.invitePings; $('#userinstall').href = p.userInstall; }
  const cards = $('#cards');
  if (!p) { cards.replaceChildren(h('span.muted.small', {}, "The game list couldn't be loaded.")); $('#help').replaceChildren(h('p.muted.small', {}, "The commands couldn't be loaded. Type /help in Discord.")); document.body.dataset.ready = '1'; return; }
  if (p.help) helpView(p.help);
  $('#strip').replaceChildren(...p.catalog.slice(0, 12).map((g) => h('img', { src: g.icon, alt: g.name, title: g.name, width: 34, height: 34, loading: 'lazy' })), h('span', {}, `+ ${p.catalog.length - 12} more, and any Steam game`));
  const featured = p.catalog.slice(0, 10); // two full rows on computers, five on phones
  cards.replaceChildren(...featured.map((g) => gameCard(g)));
  $('#more').textContent = `${p.catalog.length} games in the catalogue, plus any Steam game or feed you add.`;
  preview(p.catalog);

  const s = await session();
  if (s.enabled) {
    $('#way-signin').classList.remove('hidden');
    $('#way-cmd-title').textContent = 'Or from your server, in 2 steps';
    if (s.user) {
      $('#way-signin-btn').replaceChildren(h('a.btn.btn-primary', { href: '/servers' }, 'Open your servers'));
      $('#way-dm-btn').replaceChildren(h('button.btn.btn-ghost', { type: 'button', style: 'margin-top:10px', on: { click: openMyPage } }, 'Open my DM page'));
      const hm = $('#hero-manage'); hm.href = '/servers'; hm.textContent = 'Your servers';
    } else {
      $('#way-signin-btn').replaceChildren(signInButton('btn.btn-primary'));
      $('#way-dm-btn').replaceChildren(h('a.btn.btn-ghost', { href: '/auth/login?next=me', style: 'margin-top:10px' }, 'Sign in for my DM page'));
      const hm = $('#hero-manage'); hm.href = '/auth/login'; hm.textContent = 'Sign in to manage';
    }
  }
  document.body.dataset.ready = '1';
})();
