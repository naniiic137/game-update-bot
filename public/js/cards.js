// The game pieces shared by the pages: a catalogue card (artwork, icon, name, source) and a dashboard tile
// (icon, name, a line under it, a switch; a tap opens the game's sheet).
import { h, gameIcon, gameArt, switchEl } from './common.js';

export function gameCard(g, { about = false } = {}) {
  return h('article.gcard', { 'data-game': g.id, title: g.about || null },
    gameArt(g),
    g.builtin ? h('span.badge', {}, 'Built-in') : null,
    h('div.gcard-body', {}, gameIcon(g), h('div', { style: 'min-width:0' }, h('h3', {}, g.name), h('p.src', {}, g.source || '')),
      about ? h('p.about', {}, g.about) : null));
}

// tile: { on, sub, warn, label, onToggle(on) → Promise, onOpen() }
export function gameTile(g, { on, sub = '', warn = false, label, onToggle, onOpen }) {
  const t = h('div.tile' + (on ? '.on' : ''), { 'data-game': g.id });
  const subEl = h('span.tile-sub' + (warn ? '.warn' : ''), {}, sub);
  const main = h('button.tile-main', { type: 'button', 'aria-haspopup': 'dialog', 'aria-label': `${g.name}: settings`, title: g.name }, gameIcon(g), h('span.tile-name', {}, g.name), subEl);
  main.addEventListener('click', onOpen);
  const sw = switchEl(on, label || `${g.name} updates`, async (next) => { await onToggle(next); t.classList.toggle('on', next); });
  t.append(main, sw);
  t.setSub = (text, isWarn = false) => { subEl.textContent = text; subEl.classList.toggle('warn', isWarn); };
  t.setOn = (next) => { sw.setAttribute('aria-checked', String(next)); t.classList.toggle('on', next); };
  return t;
}
