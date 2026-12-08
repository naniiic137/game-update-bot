// A headless check of the website against the local copy (scripts/dev.mjs: pretend Discord, recorded game data):
// every page at 1280 px and 390 px, light and dark. Checks: the page loads its data, no script error, no sideways
// scrolling, every picture loads (none broken), the colours really change with the theme, on the catalogue every
// game shows its real icon and artwork, and on the dashboard a switch really saves and a game's sheet opens.
// Saves a screenshot of each into the folder given (default: <temp>/gub-shots).
// Uses an installed Chrome through its DevTools protocol (no npm package). Everything stops after 8 minutes at most.
//   node scripts/check-site.mjs [screenshots folder]      (ports: CHECK_PORT, default 9251; CHECK_DEBUG_PORT, default 9801)
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startDev } from './dev.mjs';

const OUT = process.argv[2] || join(tmpdir(), 'gub-shots');
const PORT = Number(process.env.CHECK_PORT) || 9251, DEBUG_PORT = Number(process.env.CHECK_DEBUG_PORT) || 9801;
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIMIT = setTimeout(() => { console.error('check-site: time limit (8 min) reached'); cleanup().finally(() => process.exit(2)); }, 8 * 60000);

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
  let images = 0;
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
        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Re-send all latest'); b.click();
        for (let n = 0; n < 60 && !document.querySelector('.toast'); n++) await new Promise((r) => setTimeout(r, 50));
        const t = document.querySelector('.toast');
        return { text: t?.textContent || null, bad: !!t?.classList.contains('bad') };
      })()`);
      if (!again.text || again.bad || !/^Re-sent \d+ updates?, marked as old: /.test(again.text)) problems.push('re-send all latest: ' + JSON.stringify(again));
      console.log(`re-send all latest: ${again.text}`);
      await sleep(200);
      await shot('manage-390-light-picker-locked', false);
    }
    const sheet = await evaluate(`(async () => {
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
      b.click(); await new Promise((r) => setTimeout(r, 100));
      const box = document.querySelector('.leave-box'); box?.scrollIntoView({ block: 'center' });
      return { box: !!box, text: box?.textContent || '', yes: !!document.querySelector('[data-confirm-leave]'), sw: document.documentElement.scrollWidth, w: innerWidth };
    })()`);
    if (!lv || !lv.box || !lv.yes || !/kept 30 days/.test(lv.text) || lv.sw > lv.w) problems.push(`leave confirm ${width}: ` + JSON.stringify(lv));
    await sleep(150); await shot(`servers-${width}-leave-confirm`, false);
    await evaluate("[...document.querySelectorAll('.leave-box button')].find((b) => b.textContent === 'Cancel')?.click()");
  }

  // the theme toggle
  const before = await evaluate('getComputedStyle(document.body).backgroundColor');
  await evaluate("document.querySelector('dialog.sheet')?.close(); document.getElementById('theme').click()");
  await sleep(200);
  const after = await evaluate('getComputedStyle(document.body).backgroundColor');
  if (before === after) problems.push(`theme toggle: the page stays ${before}`);
  console.log(`theme toggle: body ${before} -> ${after}; ${images} pictures checked`);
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
