// Shared by every page: the header (theme toggle, Discord sign-in), the API, the page links, small DOM helpers.
// No libraries. Text from the server is always set as text, never as HTML.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// h('div.cls', { attr }, ...children): text children are always text (never HTML)
export function h(tag, attrs = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'style') el.setAttribute('style', v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
const svg = (paths, vb = '0 0 24 24') => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', vb); s.setAttribute('aria-hidden', 'true'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); for (const d of paths) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); s.append(p); } return s; };
export const ICONS = {
  close: () => svg(['M18 6 6 18', 'M6 6l12 12']),
  servers: () => svg(['M4 5h16v5H4z', 'M4 14h16v5H4z', 'M8 7.5h.01', 'M8 16.5h.01']),
  dm: () => svg(['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z']),
  out: () => svg(['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9']),
};

// ---- light / dark
const SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
const isDark = () => { const t = document.documentElement.getAttribute('data-theme'); return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };
export function themeToggle() {
  const b = $('#theme');
  if (!b) return;
  const paint = () => { b.innerHTML = isDark() ? SUN : MOON; b.setAttribute('aria-label', isDark() ? 'Switch to light mode' : 'Switch to dark mode'); b.title = b.getAttribute('aria-label'); };
  b.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('theme', next); } catch (e) { /* not saved, still switched */ }
    paint();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', paint);
  paint();
}

// ---- the header: the theme toggle and the Discord account (only when sign-in is turned on for this bot)
const DISCORD_LOGO = 'M19.6 5.3A16.6 16.6 0 0 0 15.5 4l-.5 1a15.4 15.4 0 0 0-6 0l-.5-1a16.5 16.5 0 0 0-4.1 1.3C1.8 9.2 1.1 13 1.4 16.7A16.7 16.7 0 0 0 6.5 19.3l1-1.6a10.9 10.9 0 0 1-1.7-.8l.4-.3a11.9 11.9 0 0 0 11.6 0l.4.3c-.5.3-1.1.6-1.7.8l1 1.6a16.6 16.6 0 0 0 5.1-2.6c.4-4.3-.7-8-3-11.4zM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z';
export function discordLogo() { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', DISCORD_LOGO); p.setAttribute('fill', 'currentColor'); s.append(p); return s; }
export const signInButton = (cls = 'btn.btn-primary', next = '') => h('a.' + cls, { href: '/auth/login' + (next ? '?next=' + next : '') }, discordLogo(), h('span', {}, 'Sign in', h('span.long', {}, ' with Discord')));
let sessionP = null;
export const session = () => (sessionP ||= api('/api/session').catch(() => ({ enabled: false, user: null, servers: [] })));
export async function signOut() {
  try { await api('/api/session/logout', { method: 'POST', body: {} }); } catch (e) { /* gone anyway */ }
  location.href = '/';
}
// "My DM updates" after signing in: ask for a fresh personal link, then open the page
export async function openMyPage() {
  try { const r = await api('/api/session/me', { method: 'POST', body: {} }); location.href = r.url; } catch (e) { toast(e.message, true); }
}
export async function initHeader() {
  themeToggle();
  const slot = $('#account');
  if (!slot) return;
  const s = await session();
  if (!s.enabled) return;
  if (!s.user) { slot.replaceChildren(signInButton('btn.btn-primary.btn-small')); return; }
  const btn = h('button.acct-btn', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, avatar(s.user.avatar, s.user.name, 'ava'), h('span', {}, s.user.name));
  const menu = h('div.menu', { role: 'menu', hidden: true },
    h('a', { href: '/servers', role: 'menuitem' }, ICONS.servers(), 'Your servers'),
    h('button', { type: 'button', role: 'menuitem', on: { click: openMyPage } }, ICONS.dm(), 'My DM updates'),
    h('hr'),
    h('button', { type: 'button', role: 'menuitem', on: { click: signOut } }, ICONS.out(), 'Sign out'));
  const toggle = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(menu.hidden); });
  document.addEventListener('click', (e) => { if (!slot.contains(e.target)) toggle(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
  slot.replaceChildren(btn, menu);
}

// ---- the page links: #t=<token> in the address (never sent to a server), kept for this tab only
export function takeToken(key) {
  const m = /[#&]t=([A-Za-z0-9._-]+)/.exec(location.hash);
  let t = m ? m[1] : null;
  try {
    if (t) sessionStorage.setItem(key, t); else t = sessionStorage.getItem(key);
  } catch (e) { /* storage blocked: the token lives in this page only */ }
  if (m) history.replaceState(null, '', location.pathname + location.search); // out of the address bar and the history
  return t;
}

export class ApiError extends Error { constructor(status, body) { super(body?.error || `Error ${status}`); this.status = status; this.body = body; } }
export async function api(path, { token, method = 'GET', body } = {}) {
  const r = await fetch(path, { method, credentials: 'same-origin', headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok) throw new ApiError(r.status, j);
  return j;
}

// ---- pictures
export function initials(name) {
  const words = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
const hue = (s) => { let x = 0; for (const c of String(s)) x = (x * 31 + c.codePointAt(0)) >>> 0; return x % 360; };
export const colorOf = (g) => (g.color != null ? '#' + Number(g.color).toString(16).padStart(6, '0') : `hsl(${hue(g.id || g.name)} 55% 45%)`);
// the game's real icon (a copy on this site); a game added later: Steam's picture through the site; else its letters
export function gameIcon(g, cls = 'gi') {
  const letters = () => h('span.' + cls + '.gi-letters', { style: `--c:${colorOf(g)}`, 'aria-hidden': 'true' }, initials(g.short || g.name));
  const src = g.icon || (g.art && g.art.startsWith('/api/img/') ? g.art : null);
  if (!src) return letters();
  const img = h('img.' + cls, { src, alt: '', loading: 'lazy', decoding: 'async', width: 64, height: 64 });
  img.addEventListener('error', () => img.replaceWith(letters()), { once: true });
  return img;
}
// the game's artwork (a wide banner); without one, its colour with the icon in the middle
export function gameArt(g, cls = 'art') {
  const box = h('div.' + cls, { style: `--c:${colorOf(g)}` });
  const fallback = () => box.replaceChildren(h('div.art-ico', {}, gameIcon({ ...g, art: null })));
  if (!g.art) { fallback(); return box; }
  const img = h('img', { src: g.art, alt: '', loading: 'lazy', decoding: 'async', width: 460, height: 215 });
  img.addEventListener('error', fallback, { once: true });
  box.append(img);
  return box;
}
export function avatar(src, name, cls = 'server-ava') {
  const letters = () => h('div.' + cls, { 'aria-hidden': 'true' }, initials(name));
  if (!src) return letters();
  const img = h('img.' + cls, { src, alt: '', width: 64, height: 64 });
  img.addEventListener('error', () => img.replaceWith(letters()), { once: true });
  return img;
}

// ---- bits of UI
export function switchEl(on, label, onChange, cls = 'switch') {
  const b = h('button.' + cls, { type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label });
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (b.getAttribute('aria-busy') === 'true') return;
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next)); b.setAttribute('aria-busy', 'true');
    try { await onChange(next); } catch (err) { b.setAttribute('aria-checked', String(!next)); toast(err.message, true); } finally { b.removeAttribute('aria-busy'); }
  });
  return b;
}
export function segmented(label, options, value, onPick) {
  const seg = h('div.seg', { role: 'group', 'aria-label': label });
  for (const [k, text] of options) {
    const b = h('button', { type: 'button', 'aria-pressed': String(value === k) }, text);
    b.addEventListener('click', () => { $$('button', seg).forEach((x) => x.setAttribute('aria-pressed', String(x === b))); onPick(k); });
    seg.append(b);
  }
  return seg;
}
// a game's sheet: a native <dialog> (Esc and the backdrop close it); build(dialog) fills it
export function openSheet(build, label) {
  const d = h('dialog.sheet', { 'aria-label': label });
  const close = h('button.sheet-close', { type: 'button', 'aria-label': 'Close' }, ICONS.close());
  close.addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  d.addEventListener('close', () => d.remove());
  d.append(close, ...[].concat(build(d)));
  document.body.append(d);
  d.showModal();
  return d;
}
let toastTimer = null;
export function toast(text, bad = false) {
  let t = $('.toast');
  if (!t) { t = h('div.toast', { role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
  t.className = 'toast' + (bad ? ' bad' : ' good');
  t.replaceChildren(h('span.toast-ico', { 'aria-hidden': 'true' }, bad ? '!' : '✓'), h('span.toast-text', {}, text));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 4200);
}
export function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60); if (hr < 48) return `${hr} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
// "This page works for 28 more minutes": the page links are short on purpose
export function expiryPill(expires, again) {
  const el = h('span.expires', { role: 'status' });
  const paint = () => {
    const min = Math.max(0, Math.round((expires - Date.now()) / 60000));
    el.classList.toggle('late', min > 0 && min <= 5);
    el.classList.toggle('gone', min === 0);
    el.textContent = min > 0 ? `This page works for ${min} more minute${min === 1 ? '' : 's'}. ${again}` : `This page's link has expired. ${again}`;
  };
  paint();
  setInterval(paint, 30000);
  return el;
}
export function showError(root, e, again) {
  root.replaceChildren(h('div.center-card', {}, h('div.card', {},
    h('h1', { style: 'font-size:1.3rem' }, e.status === 401 || e.status === 403 ? 'This link no longer works' : e.status === 410 ? 'The bot left this server' : 'Something went wrong'),
    h('p.muted', {}, e.message || 'Please try again.'),
    again ? h('p.small.muted', {}, again) : null,
    h('div.btn-row', {}, h('a.btn.btn-ghost', { href: '/' }, 'Home page'), h('a.btn.btn-primary.hidden', { href: '/servers', 'data-if-signin': '' }, 'Your servers')))));
  session().then((s) => { if (s.enabled) $$('[data-if-signin]', root).forEach((x) => x.classList.remove('hidden')); });
}

// ---- web round 3 (08/12): the app shell, inline "Saved ✓" feedback, skeletons, confirms
const NAV_ICONS = {
  overview: ['M3 12l9-8 9 8', 'M5 10v10h14V10'], games: ['M6 11h4M8 9v4', 'M15 12h.01M18 10h.01', 'M17.3 5H6.7a4 4 0 0 0-4 3.6L2 15a3 3 0 0 0 5.4 2L9 15h6l1.6 2a3 3 0 0 0 5.4-2l-.7-6.4A4 4 0 0 0 17.3 5z'],
  channel: ['M4 9h16', 'M4 15h16', 'M10 3 8 21', 'M16 3l-2 18'], picker: ['M9 11l3 3L22 4', 'M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
  dms: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'], latest: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5', 'M12 7v5l3 2'],
  test: ['M9 3h6', 'M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3'], members: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8', 'M23 21v-2a4 4 0 0 0-3-3.9', 'M16 3.1a4 4 0 0 1 0 7.8'],
  danger: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'],
  servers: ['M4 5h16v5H4z', 'M4 14h16v5H4z', 'M8 7.5h.01', 'M8 16.5h.01'], mute: ['M11 5 6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6'],
  bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.7 21a2 2 0 0 1-3.4 0'],
  check: ['M20 6 9 17l-5-5'], x: ['M18 6 6 18', 'M6 6l12 12'],
};
export const navIcon = (k) => svg(NAV_ICONS[k] || NAV_ICONS.overview);

// a line under a control that says what happened: "Saving…", "Saved ✓", or the error in plain words
export function statusEl() {
  const el = h('span.status', { role: 'status', 'aria-live': 'polite' });
  let t = null;
  el.set = (state, text = '') => {
    clearTimeout(t);
    el.className = 'status' + (state ? ' ' + state : '');
    el.replaceChildren(...(state === 'ok' ? [navIcon('check')] : state === 'bad' ? [navIcon('x')] : []), text);
    if (state === 'ok') t = setTimeout(() => { el.className = 'status'; el.replaceChildren(); }, 5000);
  };
  return el;
}
// run fn with the status line: busy, then ✓ ok text, or the error in plain words. Errors are thrown on.
export async function saving(st, fn, okText = 'Saved') {
  st?.set('busy', 'Saving…');
  try { const r = await fn(); st?.set('ok', typeof okText === 'function' ? okText(r) : okText); return r; }
  catch (e) { st?.set('bad', e.message); throw e; }
}
// a row: label, one line of help, the status line, and the control on the right
export function ctlRow(label, help, control, st = null, attrs = {}) {
  return h('div.ctl', attrs, h('div.ctl-text', {}, h('div.ctl-name', {}, label), help ? h('p.hint', {}, help) : null, st), control ? h('div.ctl-ctl', {}, control) : null);
}
export function skeleton(lines = 3) {
  return h('div.skel', { 'aria-hidden': 'true' }, ...Array.from({ length: lines }, (_, n) => h('div.skel-line', { style: `width:${[92, 70, 84, 60, 76][n % 5]}%` })));
}
// a confirm right in the page (no browser popup): nothing happens until "yes" is pressed. onYes(box) → Promise
export function confirmBox({ title, text, list = [], yes = 'Yes', danger = true, onYes, onNo }) {
  const yb = h('button.btn.btn-small' + (danger ? '.btn-danger-solid' : '.btn-primary'), { type: 'button', 'data-confirm': '' }, yes);
  const nb = h('button.btn.btn-ghost.btn-small', { type: 'button', 'data-cancel': '' }, 'Cancel');
  const st = statusEl();
  const box = h('div.confirm', { role: 'alertdialog', 'aria-label': title || yes },
    title ? h('b', {}, title) : null, text ? h('p', {}, text) : null, list.length ? h('ul.confirm-list', {}, ...list.map((x) => h('li', {}, x))) : null, h('div.btn-row', {}, yb, nb), st);
  nb.addEventListener('click', () => { box.remove(); onNo?.(); });
  yb.addEventListener('click', async () => { yb.disabled = nb.disabled = true; try { await saving(st, () => onYes(box), 'Done'); } catch (e) { yb.disabled = nb.disabled = false; } });
  setTimeout(() => nb.focus({ preventScroll: true }), 0);
  return box;
}
// the dashboard shell: a side menu (a tab bar on phones) and one section at a time. sections: [[id, label, icon,
// build()]]; build() runs when the section is first shown, and again after markDirty(id).
export function appShell(sections, { start, head, onShow } = {}) {
  const nav = h('nav.side', { 'aria-label': 'Sections' });
  const main = h('div.dash-main');
  const panes = new Map(), dirty = new Set(sections.map(([id]) => id)), buttons = new Map();
  let current = null;
  for (const [id, label, icon] of sections) {
    const b = h('button.side-btn', { type: 'button', 'data-sec': id, 'aria-controls': 'sec-' + id }, navIcon(icon), h('span', {}, label));
    b.addEventListener('click', () => show(id, true));
    buttons.set(id, b); nav.append(b);
    panes.set(id, h('section.sec', { id: 'sec-' + id, 'aria-label': label, hidden: true, tabindex: '-1' }));
  }
  const draw = (id) => { const s = sections.find((x) => x[0] === id); panes.get(id).replaceChildren(...[].concat(s[3]()).filter(Boolean)); dirty.delete(id); };
  function show(id, focus = false) {
    if (!panes.has(id)) id = sections[0][0];
    if (dirty.has(id)) draw(id);
    for (const [k, p] of panes) p.hidden = k !== id;
    for (const [k, b] of buttons) b.setAttribute('aria-current', k === id ? 'page' : 'false');
    current = id;
    try { history.replaceState(null, '', location.pathname + location.search + '#' + id); } catch (e) { /* fine */ }
    const b = buttons.get(id);
    if (nav.scrollWidth > nav.clientWidth) nav.scrollLeft = Math.max(0, b.offsetLeft - 16);
    if (focus) { panes.get(id).focus({ preventScroll: true }); window.scrollTo({ top: 0 }); }
    onShow?.(id);
  }
  const root = h('div.dash', {}, nav, main);
  main.append(...[].concat(head || []), ...panes.values());
  const fromHash = (location.hash || '').slice(1);
  return {
    root, show, start: () => show(panes.has(fromHash) ? fromHash : start || sections[0][0]), get current() { return current; },
    // a change in one section: the others draw again when they are next shown (the one on screen stays as it is)
    markDirty(ids = null) { for (const [id] of sections) if ((!ids || ids.includes(id)) && id !== current) dirty.add(id); },
    redraw(id = current) { if (id) draw(id); },
  };
}
