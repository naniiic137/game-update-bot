// "Your servers" (after "Sign in with Discord"): the servers the person manages; PatchPing's ones open their dashboard,
// the others get an "Add PatchPing" button. Without sign-in turned on, it explains the /updates web way.
import { $, h, api, initHeader, session, signInButton, signOut, openMyPage, avatar, toast, ICONS } from './common.js';

initHeader();
const root = $('#app');
const MSG = { failed: "Signing in didn't work. Please try again.", expired: 'That sign-in took too long or came from another tab. Please try again.', cancelled: 'Sign-in was cancelled.' };
const twoSteps = () => h('div.card', { style: 'text-align:left' }, h('h3', {}, 'From your server, in 2 steps'),
  h('ol', { class: 'muted', style: 'margin:0;padding-left:1.2em' }, h('li', {}, 'Type /updates web in your server (you need Manage Server).'), h('li', {}, 'Press Open the dashboard in the answer only you can see.')));

async function open(gid, btn) {
  btn.disabled = true;
  try { const r = await api('/api/session/open', { method: 'POST', body: { guild: gid } }); location.href = r.url; }
  catch (e) { toast(e.message, true); btn.disabled = false; }
}

// round 2: "Leave server": a confirm right in the tile (nothing happens until "Yes, leave" is pressed). PatchPing
// leaves the server; its settings are kept 30 days, so adding it back in that time restores them. 08/12: the confirm
// first lists what leaving deletes (the channels and roles PatchPing made there).
async function askLeave(g, tile, invite) {
  if (tile.querySelector('.leave-box')) return;
  const box = h('div.leave-box', { role: 'alert' }, h('p', {}, 'Checking what PatchPing made there…'));
  tile.append(box);
  // 08/12: first, exactly what leaving deletes (only what PatchPing made itself)
  let pv = null;
  try { pv = await api('/api/session/leave', { method: 'POST', body: { guild: g.id, preview: true } }); } catch (e) { box.replaceChildren(h('p', {}, e.message)); return; }
  const list = [...pv.plan.channels.map((c) => `Channel #${c}`), ...(pv.plan.roles ? [`${pv.plan.roles} role${pv.plan.roles === 1 ? '' : 's'} PatchPing made`] : []), ...(pv.plan.picker ? ['The game picker message'] : [])];
  const yes = h('button.btn.btn-danger.btn-small', { type: 'button', 'data-confirm-leave': g.id }, list.length ? 'Delete these and leave' : 'Yes, leave');
  const no = h('button.btn.btn-ghost.btn-small', { type: 'button' }, 'Cancel');
  box.replaceChildren(h('p', {}, `Make PatchPing leave ${g.name}? ${pv.text}`), list.length ? h('ul', { style: 'margin:0 0 8px;padding-left:1.2em' }, ...list.map((x) => h('li', {}, x))) : null, h('div.btn-row', {}, yes, no));
  no.addEventListener('click', () => box.remove());
  yes.addEventListener('click', async () => {
    yes.disabled = true; no.disabled = true;
    try {
      const r = await api('/api/session/leave', { method: 'POST', body: { guild: g.id, confirm: true } });
      g.bot = false;
      const until = new Date(r.until).toLocaleDateString();
      box.replaceChildren(h('p', { style: 'margin:0' }, `PatchPing left ${g.name}. ${r.text ? r.text + ' ' : ''}Settings kept until ${until}.`));
      tile.querySelector('.tag').className = 'tag left'; tile.querySelector('.tag').textContent = 'PatchPing left';
      tile.querySelector('.btn-row').replaceChildren(h('a.btn.btn-ghost.btn-small', { href: invite(g.id), rel: 'noopener' }, 'Add PatchPing back'));
      toast(`PatchPing left ${g.name}`);
    } catch (e) { toast(e.message, true); yes.disabled = false; no.disabled = false; }
  });
}

(async () => {
  const [s, pub] = await Promise.all([session(), api('/api/public').catch(() => null)]);
  const why = new URLSearchParams(location.search).get('signin');
  const notice = why && MSG[why] ? h('div.notice.bad', {}, MSG[why]) : null;
  if (why) history.replaceState(null, '', location.pathname);
  if (!s.enabled) {
    root.replaceChildren(h('div.center-card', {}, h('div.card', {}, h('h1', { style: 'font-size:1.4rem' }, 'Open your dashboard from Discord'),
      h('p.muted', {}, "Signing in with Discord isn't turned on for this bot yet. Your server's dashboard is one command away:")), twoSteps(),
      h('div.btn-row', {}, h('a.btn.btn-ghost', { href: '/' }, 'Home page'))));
  } else if (!s.user) {
    root.replaceChildren(h('div.center-card', {}, notice, h('div.card', {}, h('h1', { style: 'font-size:1.4rem' }, 'Sign in to manage your servers'),
      h('p.muted', {}, 'PatchPing asks Discord who you are and which servers you are in (nothing else), then lists the servers you manage.'),
      h('div.btn-row', {}, signInButton('btn.btn-primary'))), h('p.small.muted', { style: 'margin-top:16px' }, 'Or, without signing in:'), twoSteps()));
  } else {
    const head = h('div.app-head', {}, avatar(s.user.avatar, s.user.name), h('div', {}, h('h1', {}, 'Your servers'), h('div.sub', {}, `Signed in as ${s.user.name}. Servers where you have Manage Server or Administrator.`)),
      h('div.btn-row', {}, h('button.btn.btn-ghost.btn-small', { type: 'button', on: { click: openMyPage } }, ICONS.dm(), 'My DM updates'), h('button.btn.btn-ghost.btn-small', { type: 'button', on: { click: signOut } }, ICONS.out(), 'Sign out')));
    const invite = (gid) => (pub?.invite ? `${pub.invite}&guild_id=${gid}&disable_guild_select=true` : '/');
    const tiles = s.servers.map((g) => {
      const tile = h('div.server', { 'data-server': g.id });
      const actions = g.bot
        ? [h('button.btn.btn-primary.btn-small', { type: 'button', on: { click: (e) => open(g.id, e.currentTarget) } }, 'Open dashboard'),
          h('button.btn.btn-danger.btn-small', { type: 'button', 'data-leave': g.id, on: { click: () => askLeave(g, tile, invite) } }, 'Leave server')]
        : [h('a.btn.btn-ghost.btn-small', { href: invite(g.id), rel: 'noopener' }, 'Add PatchPing'), h('button.btn.btn-ghost.btn-small', { type: 'button', title: 'Already added it? Open its dashboard', on: { click: (e) => open(g.id, e.currentTarget) } }, 'Open')];
      tile.append(avatar(g.icon, g.name, 's-icon'), h('div', { style: 'min-width:0' }, h('b', {}, g.name), h('span.tag' + (g.bot ? '.ok' : '.off'), {}, g.bot ? 'PatchPing is here' : 'Not added yet')), h('div.btn-row', {}, ...actions));
      return tile;
    });
    root.replaceChildren(head, notice || '', tiles.length ? h('div.servers', {}, ...tiles)
      : h('div.note', {}, "You don't manage any server yet (Manage Server or Administrator is needed). You can still get updates in your DMs: press My DM updates."));
  }
  document.body.dataset.ready = '1';
})();
