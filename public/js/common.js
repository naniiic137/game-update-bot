// Shared by every page: the theme toggle, the API, the magic link, small DOM helpers. No libraries.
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

// ---- the magic link: #t=<token> in the address (never sent to a server), kept for this tab only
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
  const r = await fetch(path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, cache: 'no-store' });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok) throw new ApiError(r.status, j);
  return j;
}

// ---- bits of UI
export function initials(name) {
  const words = String(name || '?').replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
const hue = (s) => { let x = 0; for (const c of String(s)) x = (x * 31 + c.codePointAt(0)) >>> 0; return x % 360; };
export function gameAvatar(g) {
  const c = g.color != null ? '#' + Number(g.color).toString(16).padStart(6, '0') : `hsl(${hue(g.id || g.name)} 55% 45%)`;
  return h('span.ava-game', { style: `--c:${c}`, 'aria-hidden': 'true' }, initials(g.short || g.name));
}
export function switchEl(on, label, onChange) {
  const b = h('button.switch', { type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label });
  b.addEventListener('click', async () => {
    if (b.getAttribute('aria-busy') === 'true') return;
    const next = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(next)); b.setAttribute('aria-busy', 'true');
    try { await onChange(next); } catch (e) { b.setAttribute('aria-checked', String(!next)); toast(e.message, true); } finally { b.removeAttribute('aria-busy'); }
  });
  return b;
}
let toastTimer = null;
export function toast(text, bad = false) {
  let t = $('.toast');
  if (!t) { t = h('div.toast', { role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
  t.className = 'toast' + (bad ? ' bad' : '');
  t.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 3500);
}
export function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const hr = Math.round(m / 60); if (hr < 48) return `${hr} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
export function showError(root, e, again) {
  root.replaceChildren(h('div.center-card', {}, h('div.card', {},
    h('h1', { style: 'font-size:1.3rem' }, e.status === 401 || e.status === 403 ? 'This link no longer works' : e.status === 410 ? 'The bot left this server' : 'Something went wrong'),
    h('p.muted', {}, e.message || 'Please try again.'),
    again ? h('p.small.muted', {}, again) : null,
    h('a.btn.btn-ghost', { href: '/' }, 'Go to the home page'))));
}
