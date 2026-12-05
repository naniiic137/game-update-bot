// The catalogue page: every game with its real artwork, where its updates come from, a search and a filter.
import { $, h, api, initHeader, segmented } from './common.js';
import { gameCard } from './cards.js';

initHeader();
let all = [], kind = 'all';
const KINDS = [['all', 'All'], ['steam', 'Steam'], ['other', 'Others']];
const draw = () => {
  const q = $('#q').value.trim().toLowerCase();
  const list = all.filter((g) => (!q || g.name.toLowerCase().includes(q) || (g.short || '').toLowerCase().includes(q)) && (kind === 'all' || (kind === 'steam') === (g.kind === 'steam')));
  $('#count').textContent = `${list.length} of ${all.length} games`;
  $('#grid').replaceChildren(...(list.length ? list.map((g) => gameCard(g, { about: true })) : [h('div.muted', { style: 'grid-column:1/-1' }, 'No game by that name. Add it with /updates add.')]));
};
(async () => {
  try { all = (await api('/api/public')).catalog; } catch (e) { $('#grid').replaceChildren(h('div.muted', {}, "The catalogue couldn't be loaded.")); document.body.dataset.ready = '1'; return; }
  $('#filter').replaceChildren(segmented('Show', KINDS, kind, (k) => { kind = k; draw(); }));
  draw();
  $('#q').addEventListener('input', draw);
  document.body.dataset.ready = '1';
})();
