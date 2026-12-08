// A headless check of the website against the local copy (scripts/dev.mjs: pretend Discord, recorded game data):
// every page at 1280 px and 390 px, light and dark. Checks: the page loads its data, no script error, no sideways
// scrolling, every picture loads (none broken), the colours really change with the theme, on the catalogue every
// game shows its real icon and artwork, and on the dashboard a switch really saves and a game's sheet opens.
// Saves a screenshot of each into the folder given (default: <temp>/gub-shots).
// Web round 3 (08/12): the dashboard and the personal page are visited section by section (each one: no sideways
// scroll, nothing off the edge, no tiny tap targets, a screenshot), and their new controls are pressed (a test post,
// a quick switch, the leave confirm (cancelled), a member picking a game, DMs off and on).
// Uses an installed Chrome through its DevTools protocol (no npm package). Everything stops after 10 minutes at most.
//   node scripts/check-site.mjs [screenshots folder]      (ports: CHECK_PORT, default 9251; CHECK_DEBUG_PORT, default 9801)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startDev } from './dev.mjs';

// always an absolute folder: Chrome shows an error window when its --user-data-dir is relative
const OUT = resolve(process.argv[2] || join(tmpdir(), 'gub-shots'));
const PORT = Number(process.env.CHECK_PORT) || 9251, DEBUG_PORT = Number(process.env.CHECK_DEBUG_PORT) || 9801;
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIMIT = setTimeout(() => { console.error('check-site: time limit (10 min) reached'); cleanup().finally(() => process.exit(2)); }, 10 * 60000);

let chrome = null, dev = null;
const profile = join(OUT, '.chrome-profile');
async function cleanup() {
  try { chrome?.kill(); } catch { /* gone */ }
  try { await dev?.close(); } catch { /* closed */ }
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* in use */ }
}

if (!CHROME) { console.error('check-site: no Chrome found (set CHROME_PATH)'); process.exit(1); }
mkdirSync(OUT, { recursive: true });
dev = await startDev({ port: PORT });
chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-gpu', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });

// ---- a tiny DevTools client
let ws = null, seq = 0;
const pending = new Map(), events = [];
async function connect() {
  for (let n = 0; n < 50; n++) {
    try { const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json(); const page = list.find((t) => t.type === 'page'); if (page) return page.webSocketDebuggerUrl; } catch { /* starting */ }
    await sleep(200);
  }
  throw new Error('Chrome did not start');
}
const send = (method, params = {}) => new Promise((ok, no) => {
  const id = ++seq; pending.set(id, { ok, no });
  ws.send(JSON.stringify({ id, method, params }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); no(new Error('timeout: ' + method)); } }, 20000);
});
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate failed'); return r.result.value; };
const waitReady = async () => { for (let n = 0; n < 80; n++) { await sleep(150); if (await evaluate('document.readyState === "complete" && document.body && document.body.dataset.ready === "1"').catch(() => false)) return true; } return false; };
// every picture on the page, loaded now (lazy ones too): → the ones that failed and stayed broken
const BROKEN = `(async () => {
  const imgs = [...document.images]; imgs.forEach((i) => { i.loading = 'eager'; });
  await Promise.all(imgs.map((i) => i.complete ? 0 : new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); setTimeout(r, 5000); })));
  await new Promise((r) => setTimeout(r, 150));
  return { total: document.images.length, broken: [...document.images].filter((i) => i.isConnected && !i.naturalWidth).map((i) => i.getAttribute('src')) };
})()`;
async function shot(name, full = true, width = 1280) {
  const m = await evaluate('({ h: document.documentElement.scrollHeight })');
  const s = await send('Page.captureScreenshot', full ? { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(m.h, 7000), scale: 1 } } : { format: 'png' });
  const file = join(OUT, name + '.png');
  writeFileSync(file, Buffer.from(s.data, 'base64'));
  shots.push(file);
}

const problems = [], shots = [];
try {
  ws = new WebSocket(await connect());
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && pending.has(j.id)) { const p = pending.get(j.id); pending.delete(j.id); j.error ? p.no(new Error(j.error.message)) : p.ok(j.result); } else if (j.method) events.push(j); };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');

  const pages = [['home', '/'], ['games', '/games'], ['manage', dev.links.manage.replace(dev.url, '')], ['me', dev.links.me.replace(dev.url, '')], ['servers', '/servers']];
  const bgs = {};
  let images = 0, sections = 0;
  for (const [name, path] of pages) {
    if (name === 'servers') { // signed in as the owner from here on
      const [k, v] = dev.links.session.split('=');
      await send('Network.setCookie', { name: k, value: v, url: dev.url, httpOnly: true, sameSite: 'Lax' });
    }
    for (const width of [1280, 390]) {
      for (const scheme of ['light', 'dark']) {
        const tag = `${name}-${width}-${scheme}`;
        await send('Page.navigate', { url: 'about:blank' }); // a real new load each time (a #fragment-only change would not reload)
        await sleep(100);
        events.length = 0;
        await send('Emulation.setDeviceMetricsOverride', { width, height: width > 500 ? 900 : 844, deviceScaleFactor: 1, mobile: width < 500 });
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        await send('Page.navigate', { url: dev.url + path });
        if (!(await waitReady())) problems.push(`${tag}: the page never finished loading its data`);
        // web round 3: the dashboard and the personal page show one section at a time: visit each one (its own
        // screenshot; no sideways scroll; text off the edge; no error), which also draws them all for the counts below
        const secs = await evaluate("[...document.querySelectorAll('.side [data-sec]')].map((b) => b.dataset.sec)");
        for (const sec of secs) {
          const s = await evaluate(`(async () => {
            document.querySelector('.side [data-sec="${sec}"]').click();
            for (let n = 0; n < 40; n++) { await new Promise((r) => setTimeout(r, 75)); const p = document.getElementById('sec-${sec}'); if (p && !p.hidden && !p.querySelector('.skel')) break; }
            const p = document.getElementById('sec-${sec}');
            const vis = [...p.querySelectorAll('h1, h2, h3, p, .btn, .ctl, .kcard, .tile')].filter((e) => e.offsetParent);
            return { shown: !p.hidden, items: p.children.length, sw: document.documentElement.scrollWidth, w: innerWidth,
              gutter: Math.min(...vis.map((e) => e.getBoundingClientRect().left)), right: Math.max(...vis.map((e) => e.getBoundingClientRect().right)),
              small: [...p.querySelectorAll('button, select, a.btn, [role=switch]')].filter((e) => e.offsetParent && !e.closest('.side') && e.getBoundingClientRect().height < 26).map((e) => e.textContent.trim() || e.getAttribute('aria-label')).slice(0, 3) };
          })()`);
          if (!s.shown || !s.items) problems.push(`${tag} ${sec}: the section did not show`);
          if (s.sw > s.w) problems.push(`${tag} ${sec}: scrolls sideways (${s.sw} > ${s.w})`);
          if (s.gutter < 12 || s.right > s.w - 8) problems.push(`${tag} ${sec}: something touches the edge (left ${s.gutter}, right ${s.right} of ${s.w})`);
          if (s.small.length) problems.push(`${tag} ${sec}: controls under 28 px tall: ${s.small.join(', ')}`);
          sections++;
          await shot(`${tag}-${sec}`, true, width);
        }
        if (secs.length) await evaluate(`document.querySelector('.side [data-sec="${secs[0]}"]').click()`);
        const img = await evaluate(BROKEN);
        images += img.total;
        for (const b of img.broken) problems.push(`${tag}: a picture did not load: ${b}`);
        const m = await evaluate(`({ sw: document.documentElement.scrollWidth, w: innerWidth, bg: getComputedStyle(document.body).backgroundColor, title: document.title, switches: document.querySelectorAll('[role=switch]').length, checkboxes: document.querySelectorAll('input[type=checkbox]').length, url: location.href,
          cardIcons: document.querySelectorAll('.gcard img.gi').length, picker: !!document.querySelector('#picker .pv .embed'), pickRows: document.querySelectorAll('#picker .pick-row').length, pickerSwitches: document.querySelectorAll('#picker [role=switch]').length, cardArt: document.querySelectorAll('.gcard .art img').length, cards: document.querySelectorAll('.gcard').length, servers: document.querySelectorAll('.server').length,
          gutter: Math.min(...[...document.querySelectorAll('main h1, main h2, main p, main .btn')].filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().left)) })`);
        if (m.sw > m.w) problems.push(`${tag}: scrolls sideways (${m.sw} > ${m.w})`);
        if (m.gutter < 12) problems.push(`${tag}: text touches the edge of the screen (${m.gutter}px from it)`);
        if (/#t=/.test(m.url)) problems.push(`${tag}: the link token stays in the address bar`);
        (bgs[`${name}-${width}`] ||= {})[scheme] = m.bg;
        if ((name === 'manage' || name === 'me') && m.switches < 20) problems.push(`${tag}: only ${m.switches} switches`);
        if (name === 'manage' && !(m.picker && m.pickRows >= 4 && m.pickerSwitches >= 7)) problems.push(`${tag}: the game picker section: preview ${m.picker}, ${m.pickRows} game rows, ${m.pickerSwitches} switches`);
        if (name === 'games' && !(m.cards === 25 && m.cardIcons === 25 && m.cardArt === 25)) problems.push(`${tag}: ${m.cards} games, ${m.cardIcons} icons, ${m.cardArt} artworks (want 25 each)`);
        if (name === 'servers' && m.servers < 2) problems.push(`${tag}: only ${m.servers} servers listed`);
        if (m.checkboxes) problems.push(`${tag}: plain checkboxes on the page`);
        const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error' && !/status of 404/.test(e.params.entry.text || '')));
        for (const e of errs) problems.push(`${tag}: ${e.params.exceptionDetails?.exception?.description || e.params.entry?.text || e.params.args?.map((a) => a.value).join(' ')}`.slice(0, 300));
        await shot(tag, true, width);
      }
    }
  }
  for (const [k, v] of Object.entries(bgs)) if (v.light === v.dark) problems.push(`${k}: light and dark look the same (${v.light})`);

  // ---- the dashboard: a switch really saves, a tap opens the game's sheet (and the theme toggle works)
  for (const [width, scheme, game] of [[390, 'light', 'minecraft'], [1280, 'dark', 'fortnite']]) {
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(100);
    await send('Emulation.setDeviceMetricsOverride', { width, height: width > 500 ? 900 : 844, deviceScaleFactor: 1, mobile: width < 500 });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await send('Page.navigate', { url: dev.links.manage });
    await waitReady();
    if (game === 'minecraft') {
      const flip = await evaluate(`(async () => {
        document.querySelector('[data-sec=games]').click();
        const tile = document.querySelector('.tile[data-game="minecraft"]'); const sw = tile.querySelector('[role=switch]');
        const before = sw.getAttribute('aria-checked'); sw.click();
        for (let n = 0; n < 40 && sw.getAttribute('aria-busy'); n++) await new Promise((r) => setTimeout(r, 50));
        const t = sessionStorage.getItem('gub-manage');
        const saved = (await (await fetch('/api/manage', { headers: { authorization: 'Bearer ' + t } })).json()).games.find((g) => g.id === 'minecraft').enabled;
        return { before, after: sw.getAttribute('aria-checked'), saved, on: tile.classList.contains('on') };
      })()`);
      if (!(flip.before === 'false' && flip.after === 'true' && flip.saved === true && flip.on)) problems.push('dashboard switch: ' + JSON.stringify(flip));
      console.log(`dashboard switch: ${flip.before} -> ${flip.after}, saved ${flip.saved}`);
      // the game picker's Lock switch really saves (and the section redraws with it on)
      const lock = await evaluate(`(async () => {
        document.querySelector('[data-sec=picker]').click();
        const sw = document.querySelector('#picker .opt-row [role=switch]'); const before = sw.getAttribute('aria-checked'); sw.click();
        for (let n = 0; n < 60; n++) { await new Promise((r) => setTimeout(r, 50)); const now = document.querySelector('#picker .opt-row [role=switch]'); if (now !== sw && now.getAttribute('aria-checked') === 'true') break; }
        const t = sessionStorage.getItem('gub-manage');
        const saved = (await (await fetch('/api/manage', { headers: { authorization: 'Bearer ' + t } })).json()).picker.lock;
        return { before, after: document.querySelector('#picker .opt-row [role=switch]').getAttribute('aria-checked'), saved, preview: /You pick once/.test(document.querySelector('#picker .pv').textContent) };
      })()`);
      if (!(lock.before === 'false' && lock.after === 'true' && lock.saved === true && lock.preview)) problems.push('picker lock switch: ' + JSON.stringify(lock));
      console.log(`picker lock: ${lock.before} -> ${lock.after}, saved ${lock.saved}, preview ${lock.preview}`);
      // "Re-send all latest" (06/12): posts each game's last update again and says what it did
      const again = await evaluate(`(async () => {
        document.querySelector('.toast')?.remove(); // the lock's own toast
        document.querySelector('[data-sec=latest]').click();
        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Re-send all latest'); b.click();
        for (let n = 0; n < 60 && !document.querySelector('.toast'); n++) await new Promise((r) => setTimeout(r, 50));
        const t = document.querySelector('.toast');
        return { text: t?.querySelector('.toast-text')?.textContent || null, bad: !!t?.classList.contains('bad'), status: document.querySelector('#sec-latest .status')?.className };
      })()`);
      if (!again.text || again.bad || !/^Re-sent \d+ updates?, marked as old: /.test(again.text) || !/ok/.test(again.status)) problems.push('re-send all latest: ' + JSON.stringify(again));
      console.log(`re-send all latest: ${again.text}`);
      await sleep(200);
      await shot('manage-390-light-latest-resent', false);
      // web round 3: the Test section posts a test and says so under the button; Overview's quick switch saves
      const tst = await evaluate(`(async () => {
        document.querySelector('[data-sec=test]').click();
        const b = [...document.querySelectorAll('#sec-test button')].find((x) => x.textContent.trim() === 'Send a test post'); b.click();
        const st = b.closest('.panel-body').querySelector('.status');
        for (let n = 0; n < 60 && !/ok|bad/.test(st.className); n++) await new Promise((r) => setTimeout(r, 50));
        return { cls: st.className, text: st.textContent };
      })()`);
      if (!/ok/.test(tst.cls) || !/^Test posted in #/.test(tst.text)) problems.push('test post: ' + JSON.stringify(tst));
      console.log(`test post: ${tst.text}`);
      await sleep(150); await shot('manage-390-light-test-sent', false);
      const quick = await evaluate(`(async () => {
        document.querySelector('[data-sec=overview]').click();
        const row = document.querySelector('#sec-overview [data-switch="dms"]'); const sw = row.querySelector('[role=switch]'); sw.click();
        const st = row.querySelector('.status');
        for (let n = 0; n < 60 && !/ok|bad/.test(st.className); n++) await new Promise((r) => setTimeout(r, 50));
        const t = sessionStorage.getItem('gub-manage');
        const saved = (await (await fetch('/api/manage', { headers: { authorization: 'Bearer ' + t } })).json()).server.dms;
        document.querySelector('[data-sec=dms]').click(); // the DMs section shows it off too (drawn again)
        const there = document.querySelector('#sec-dms [data-switch="dms"] [role=switch]').getAttribute('aria-checked');
        document.querySelector('[data-sec=overview]').click(); sw.click();
        for (let n = 0; n < 40 && sw.getAttribute('aria-busy'); n++) await new Promise((r) => setTimeout(r, 50));
        return { cls: st.className, saved, there };
      })()`);
      if (!/ok/.test(quick.cls) || quick.saved !== false || quick.there !== 'false') problems.push('overview quick switch: ' + JSON.stringify(quick));
      // the Danger zone: Leave shows exactly what it would delete, Cancel leaves everything as it is
      const dz = await evaluate(`(async () => {
        document.querySelector('[data-sec=danger]').click();
        document.querySelector('#sec-danger [data-leave]').click();
        for (let n = 0; n < 60 && !document.querySelector('#sec-danger .confirm'); n++) await new Promise((r) => setTimeout(r, 50));
        const c = document.querySelector('#sec-danger .confirm');
        return c ? { text: c.textContent, items: c.querySelectorAll('.confirm-list li').length, yes: c.querySelector('[data-confirm]')?.textContent, sw: document.documentElement.scrollWidth, w: innerWidth } : null;
      })()`);
      if (!dz || !/deletes/.test(dz.text) || !/kept 30 days/.test(dz.text) || dz.items < 1 || dz.yes !== 'Delete these and leave' || dz.sw > dz.w) problems.push('danger zone leave confirm: ' + JSON.stringify(dz));
      console.log(`danger zone: ${dz?.items} things listed before leaving`);
      await sleep(150); await shot('manage-390-light-leave-confirm', false);
      await evaluate("document.querySelector('#sec-danger [data-cancel]')?.click()");
      if (dev.world.discord.left.length) problems.push('the dashboard left a server without being asked');
    }
    const sheet = await evaluate(`(async () => {
      document.querySelector('[data-sec=games]').click();
      document.querySelector('.tile[data-game="${game}"] .tile-main').click();
      await new Promise((r) => setTimeout(r, 400));
      const d = document.querySelector('dialog.sheet[open]');
      return d ? { selects: d.querySelectorAll('select').length, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()).filter(Boolean), art: !!d.querySelector('.art img'), sw: document.documentElement.scrollWidth, w: innerWidth } : null;
    })()`);
    if (!sheet || sheet.selects !== 2 || !sheet.buttons.includes('Send test') || !sheet.buttons.includes('Test ping') || !sheet.buttons.includes('Re-send latest') || !sheet.art || sheet.sw > sheet.w) problems.push(`sheet ${width}: ` + JSON.stringify(sheet));
    await sleep(250);
    await shot(`manage-${width}-${scheme}-sheet`, false);
  }
  // ---- round 2: the home page's Commands and settings (For members / For staff), the dashboard's Server switches,
  // and "Leave server" on Your servers (its confirm shows; Cancel; nothing is left)
  for (const width of [390, 1280]) {
    const set = async (path) => {
      await send('Page.navigate', { url: 'about:blank' }); await sleep(100);
      await send('Emulation.setDeviceMetricsOverride', { width, height: width > 500 ? 900 : 844, deviceScaleFactor: 1, mobile: width < 500 });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await send('Page.navigate', { url: path }); await waitReady();
    };
    await set(dev.url + '/#commands');
    const help = await evaluate(`(async () => {
      const rows = () => document.querySelectorAll('#help table.cmds tr').length;
      const members = rows(), firstM = document.querySelector('#help code')?.textContent;
      [...document.querySelectorAll('#help-switch button')].find((b) => b.textContent === 'For staff').click();
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector('#commands').scrollIntoView();
      return { members, firstM, staff: rows(), firstS: document.querySelector('#help code')?.textContent, sw: document.documentElement.scrollWidth, w: innerWidth };
    })()`);
    if (!(help.members >= 8 && help.staff >= 18 && help.firstM === '/mysettings' && String(help.firstS).startsWith('/updates ') && help.sw <= help.w)) problems.push(`help ${width}: ` + JSON.stringify(help));
    console.log(`help ${width}: members ${help.members} rows, staff ${help.staff} rows`);
    await sleep(150); await shot(`home-${width}-help-staff`, false);

    await set(dev.links.manage);
    const sw = await evaluate(`(async () => {
      document.querySelector('[data-sec=channel]').click();
      const box = document.querySelector('#server-switches'); if (!box) return null;
      box.scrollIntoView();
      const pings = box.querySelector('[data-switch="pings"] [role=switch]'); const before = pings.getAttribute('aria-checked'); pings.click();
      for (let n = 0; n < 40 && pings.getAttribute('aria-busy'); n++) await new Promise((r) => setTimeout(r, 50));
      const t = sessionStorage.getItem('gub-manage');
      const saved = (await (await fetch('/api/manage', { headers: { authorization: 'Bearer ' + t } })).json()).server;
      pings.click(); for (let n = 0; n < 40 && pings.getAttribute('aria-busy'); n++) await new Promise((r) => setTimeout(r, 50)); // back on
      return { switches: box.querySelectorAll('[role=switch]').length, before, saved, sw: document.documentElement.scrollWidth, w: innerWidth };
    })()`);
    if (!sw || sw.switches !== 2 || sw.before !== 'true' || sw.saved?.pings !== false || sw.sw > sw.w) problems.push(`server switches ${width}: ` + JSON.stringify(sw));
    console.log(`server switches ${width}: ${JSON.stringify(sw)}`);
    await sleep(150); await shot(`manage-${width}-server-switches`, false);

    await set(dev.url + '/servers');
    const lv = await evaluate(`(async () => {
      const b = document.querySelector('[data-leave]'); if (!b) return null;
      b.click();
      for (let n = 0; n < 60 && !document.querySelector('[data-confirm-leave]'); n++) await new Promise((r) => setTimeout(r, 50));
      const box = document.querySelector('.leave-box'); box?.scrollIntoView({ block: 'center' });
      return { box: !!box, text: box?.textContent || '', items: box?.querySelectorAll('li').length || 0, yes: !!document.querySelector('[data-confirm-leave]'), sw: document.documentElement.scrollWidth, w: innerWidth };
    })()`);
    if (!lv || !lv.box || !lv.yes || !/kept 30 days/.test(lv.text) || !/deletes/.test(lv.text) || lv.items < 1 || lv.sw > lv.w) problems.push(`leave confirm ${width}: ` + JSON.stringify(lv));
    await sleep(150); await shot(`servers-${width}-leave-confirm`, false);
    await evaluate("[...document.querySelectorAll('.leave-box button')].find((b) => b.textContent === 'Cancel')?.click()");
  }

  // ---- web round 3: the personal page: pick a game in a server (roles follow), Ping me here, DMs on/off
  for (const [width, scheme] of [[390, 'dark'], [1280, 'light']]) {
    await send('Page.navigate', { url: 'about:blank' }); await sleep(100);
    await send('Emulation.setDeviceMetricsOverride', { width, height: width > 500 ? 900 : 844, deviceScaleFactor: 1, mobile: width < 500 });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await send('Page.navigate', { url: dev.links.me }); await waitReady();
    const mine = await evaluate(`(async () => {
      document.querySelector('[data-sec=servers]').click();
      let card = null;
      for (let n = 0; n < 80; n++) { card = document.querySelector('.mserver .pick-chips'); if (card) break; await new Promise((r) => setTimeout(r, 50)); }
      if (!card) return null;
      const box = card.closest('.mserver'), gid = box.dataset.server;
      const chip = [...card.querySelectorAll('.pick-chip')].find((c) => c.getAttribute('aria-pressed') === 'false' && /VALORANT/.test(c.textContent));
      const was = chip?.getAttribute('aria-pressed');
      await new Promise((r) => setTimeout(r, 2100)); // the 2 s wait between a member's changes (the run before undid one)
      chip.click();
      for (let n = 0; n < 80; n++) { await new Promise((r) => setTimeout(r, 50)); const c = [...document.querySelectorAll('.mserver .pick-chip')].find((x) => /VALORANT/.test(x.textContent)); if (c && c.getAttribute('aria-pressed') === 'true') break; }
      const t = sessionStorage.getItem('gub-me');
      const picks = (await (await fetch('/api/me/server?g=' + gid, { headers: { authorization: 'Bearer ' + t } })).json()).server.picks;
      // undo, so the second run starts the same (a short wait between changes is part of the rules)
      await new Promise((r) => setTimeout(r, 2100));
      [...document.querySelectorAll('.mserver .pick-chip')].find((x) => /VALORANT/.test(x.textContent)).click();
      for (let n = 0; n < 80; n++) { await new Promise((r) => setTimeout(r, 50)); const c = [...document.querySelectorAll('.mserver .pick-chip')].find((x) => /VALORANT/.test(x.textContent)); if (c && c.getAttribute('aria-pressed') === 'false' && !c.disabled) break; }
      const ping = document.querySelector('.mserver [data-ctl="pings"] [role=switch]');
      return { chips: card.querySelectorAll('.pick-chip').length, was, picks, ping: !!ping, sw: document.documentElement.scrollWidth, w: innerWidth };
    })()`);
    if (!mine || mine.chips < 4 || mine.was !== 'false' || !mine.picks.includes('valorant') || !mine.ping || mine.sw > mine.w) problems.push(`personal page servers ${width}: ` + JSON.stringify(mine));
    console.log(`personal page ${width}: ${mine?.chips} games to pick, picked ${JSON.stringify(mine?.picks)}`);
    await sleep(200); await shot(`me-${width}-${scheme}-servers-picked`, false);
    const dms = await evaluate(`(async () => {
      document.querySelector('[data-sec=dms]').click();
      const row = document.querySelector('#sec-dms [data-ctl="dms"]'), sw = row.querySelector('[role=switch]'), st = row.querySelector('.status');
      sw.click(); for (let n = 0; n < 60 && !/ok|bad/.test(st.className); n++) await new Promise((r) => setTimeout(r, 50));
      const first = st.textContent;
      await new Promise((r) => setTimeout(r, 100));
      sw.click(); for (let n = 0; n < 60 && sw.getAttribute('aria-busy'); n++) await new Promise((r) => setTimeout(r, 50));
      return { first, now: sw.getAttribute('aria-checked') };
    })()`);
    if (!/DMs are off/.test(dms.first) || dms.now !== 'true') problems.push(`personal page DMs ${width}: ` + JSON.stringify(dms));
  }

  // the theme toggle
  const before = await evaluate('getComputedStyle(document.body).backgroundColor');
  await evaluate("document.querySelector('dialog.sheet')?.close(); document.getElementById('theme').click()");
  await sleep(200);
  const after = await evaluate('getComputedStyle(document.body).backgroundColor');
  if (before === after) problems.push(`theme toggle: the page stays ${before}`);
  console.log(`theme toggle: body ${before} -> ${after}; ${images} pictures checked; ${sections} dashboard / personal page sections looked at`);
} catch (e) {
  problems.push('check failed: ' + (e?.stack || e));
} finally {
  try { ws?.close(); } catch { /* closed */ }
  await cleanup();
  clearTimeout(LIMIT);
}
console.log(`${shots.length} screenshots in ${OUT}`);
if (problems.length) { console.log('PROBLEMS:\n- ' + problems.join('\n- ')); process.exitCode = 1; } else console.log('website check: all good');
process.exit();
