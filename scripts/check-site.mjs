// A headless check of the website against the local copy (scripts/dev.mjs: pretend Discord, recorded game data):
// every page at 1280 px and 390 px, light and dark. Checks: the page loads its data, no script error, no sideways
// scrolling, the colours really change with the theme, and on the dashboard the switches work (a click changes the
// saved setting). Saves a screenshot of each into the folder given (default: <temp>/gub-shots).
// Uses an installed Chrome through its DevTools protocol (no npm package). Everything stops after 5 minutes at most.
//   node scripts/check-site.mjs [screenshots folder]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startDev } from './dev.mjs';

const OUT = process.argv[2] || join(tmpdir(), 'gub-shots');
const PORT = 9251, DEBUG_PORT = 9801;
const CHROME = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LIMIT = setTimeout(() => { console.error('check-site: time limit (5 min) reached'); cleanup().finally(() => process.exit(2)); }, 5 * 60000);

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

const problems = [], shots = [];
try {
  ws = new WebSocket(await connect());
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && pending.has(j.id)) { const p = pending.get(j.id); pending.delete(j.id); j.error ? p.no(new Error(j.error.message)) : p.ok(j.result); } else if (j.method) events.push(j); };
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');

  const pages = [['home', '/'], ['games', '/games'], ['manage', dev.links.manage.replace(dev.url, '')], ['me', dev.links.me.replace(dev.url, '')]];
  const bgs = {};
  for (const [name, path] of pages) {
    for (const width of [1280, 390]) {
      for (const scheme of ['light', 'dark']) {
        const tag = `${name}-${width}-${scheme}`;
        await send('Page.navigate', { url: 'about:blank' }); // a real new load each time (a #fragment-only change would not reload)
        await sleep(100);
        events.length = 0;
        await send('Emulation.setDeviceMetricsOverride', { width, height: width > 500 ? 900 : 844, deviceScaleFactor: 1, mobile: width < 500 });
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        await send('Page.navigate', { url: dev.url + path });
        let ready = false;
        for (let n = 0; n < 60 && !ready; n++) { await sleep(150); ready = await evaluate('document.readyState === "complete" && document.body && document.body.dataset.ready === "1"').catch(() => false); }
        if (!ready) problems.push(`${tag}: the page never finished loading its data`);
        await sleep(150);
        const m = await evaluate(`({ sw: document.documentElement.scrollWidth, w: innerWidth, bg: getComputedStyle(document.body).backgroundColor, h: document.documentElement.scrollHeight, title: document.title, switches: document.querySelectorAll('[role=switch]').length, checkboxes: document.querySelectorAll('input[type=checkbox]').length, url: location.href })`);
        if (m.sw > m.w) problems.push(`${tag}: scrolls sideways (${m.sw} > ${m.w})`);
        if (/#t=/.test(m.url)) problems.push(`${tag}: the link token stays in the address bar`);
        (bgs[`${name}-${width}`] ||= {})[scheme] = m.bg;
        if ((name === 'manage' || name === 'me') && m.switches < 20) problems.push(`${tag}: only ${m.switches} switches`);
        if (m.checkboxes) problems.push(`${tag}: plain checkboxes on the page`);
        const errs = events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') || (e.method === 'Log.entryAdded' && e.params.entry.level === 'error'));
        for (const e of errs) problems.push(`${tag}: ${e.params.exceptionDetails?.exception?.description || e.params.entry?.text || e.params.args?.map((a) => a.value).join(' ')}`.slice(0, 300));
        const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: Math.min(m.h, 6000), scale: 1 } });
        const file = join(OUT, tag + '.png');
        writeFileSync(file, Buffer.from(shot.data, 'base64'));
        shots.push(file);
      }
    }
  }
  for (const [k, v] of Object.entries(bgs)) if (v.light === v.dark) problems.push(`${k}: light and dark look the same (${v.light})`);

  // ---- the dashboard's switches really save (and the theme toggle works)
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(100);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await send('Page.navigate', { url: dev.url + dev.links.manage.replace(dev.url, '') });
  for (let n = 0; n < 60; n++) { await sleep(150); if (await evaluate('document.body.dataset.ready === "1"').catch(() => false)) break; }
  const flip = await evaluate(`(async () => {
    const row = document.querySelector('.game-row[data-game="minecraft"]'); const sw = row.querySelector('[role=switch]');
    const before = sw.getAttribute('aria-checked'); sw.click();
    for (let n = 0; n < 40 && sw.getAttribute('aria-busy'); n++) await new Promise((r) => setTimeout(r, 50));
    const t = sessionStorage.getItem('gub-manage');
    const saved = (await (await fetch('/api/manage', { headers: { authorization: 'Bearer ' + t } })).json()).games.find((g) => g.id === 'minecraft').enabled;
    const opts = getComputedStyle(row.querySelector('.opts')).display;
    document.getElementById('theme').click();
    return { before, after: sw.getAttribute('aria-checked'), saved, opts, theme: document.documentElement.getAttribute('data-theme') };
  })()`);
  if (!(flip.before === 'false' && flip.after === 'true' && flip.saved === true && flip.opts !== 'none' && flip.theme)) problems.push('switch / theme toggle: ' + JSON.stringify(flip));
  const after = await evaluate('getComputedStyle(document.body).backgroundColor');
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(OUT, 'manage-390-after-toggle.png'), Buffer.from(shot.data, 'base64'));
  shots.push(join(OUT, 'manage-390-after-toggle.png'));
  console.log(`theme toggle: body ${after}, switch ${flip.before} -> ${flip.after}, saved ${flip.saved}`);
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
