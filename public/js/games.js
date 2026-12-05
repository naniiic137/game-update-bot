import { $, h, api, themeToggle, gameAvatar } from './common.js';

themeToggle();
let all = [];
const draw = () => {
  const q = $('#q').value.trim().toLowerCase();
  const list = all.filter((g) => !q || g.name.toLowerCase().includes(q) || (g.short || '').toLowerCase().includes(q));
  $('#grid').replaceChildren(...(list.length ? list.map((g) => h('div.card.game-card', {}, gameAvatar(g),
    h('div', { style: 'min-width:0' }, h('h3', {}, g.name, g.builtin ? h('span.tag.ok', {}, 'Built-in') : null), h('p', {}, g.about)))) : [h('div.muted', {}, 'No game by that name. Add it with /updates add.')]));
};
(async () => {
  try { all = (await api('/api/public')).catalog; } catch (e) { $('#grid').replaceChildren(h('div.muted', {}, "The catalogue couldn't be loaded.")); return; }
  draw();
  $('#q').addEventListener('input', draw);
  document.body.dataset.ready = '1';
})();
