import { $, h, api, themeToggle, gameAvatar } from './common.js';

themeToggle();
(async () => {
  let p = null;
  try { p = await api('/api/public'); } catch (e) { p = null; }
  if (p?.invite) { $('#invite').href = p.invite; $('#invite-pings').href = p.invitePings; $('#userinstall').href = p.userInstall; }
  const chips = $('#chips');
  if (!p) { chips.replaceChildren(h('span.muted.small', {}, "The game list couldn't be loaded.")); return; }
  chips.replaceChildren(...p.catalog.map((g) => h('span.chip', { title: g.about }, gameAvatar(g), g.name)));
  document.body.dataset.ready = '1';
})();
