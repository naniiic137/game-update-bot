// The website's files: served by the Worker (static assets), safe headers, no outside scripts, light and dark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { world } from './kit/world.js';
import { assetsFrom } from './kit/assets.js';

const pub = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const PAGES = ['index.html', 'games.html', 'manage.html', 'me.html', 'servers.html'];

// 05/12: every catalogue game has its real icon (a small PNG, also the Discord thumbnail) and artwork (a small WebP)
test('every catalogue game has its icon (128 px PNG) and artwork (460x215 WebP), small, and the credits are there', async () => {
  const { CATALOG } = await import('../src/catalog.js');
  for (const g of CATALOG) {
    const png = readFileSync(new URL(`../public/icons/${g.id}.png`, import.meta.url));
    assert.equal(png.subarray(1, 4).toString(), 'PNG', g.id);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [128, 128], `${g.id}: 128x128`);
    assert.ok(png.length < 48000, `${g.id}.png is small (${png.length} bytes)`);
    const webp = readFileSync(new URL(`../public/art/${g.id}.webp`, import.meta.url));
    assert.equal(webp.subarray(0, 4).toString() + webp.subarray(8, 12).toString(), 'RIFFWEBP', g.id);
    assert.ok(webp.length < 40000, `${g.id}.webp is small (${webp.length} bytes)`);
  }
  assert.equal(readdirSync(new URL('../public/icons/', import.meta.url)).filter((f) => f.endsWith('.png')).length, CATALOG.length, 'no stray icons');
  assert.match(pub('games.html'), /id="credits"[\s\S]*belong to their owners/);
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /## Credits/);
});

test('the Worker serves the icons and artwork (Discord loads the icons from the site)', async () => {
  const w = await world({ assets: assetsFrom() });
  const png = await w.api('/icons/fortnite.png');
  assert.equal(png.status, 200);
  assert.match(png.headers.get('content-type'), /image\/png/);
  assert.match(png.headers.get('cache-control'), /max-age=604800/);
  assert.equal((await w.api('/art/cs2.webp')).headers.get('content-type'), 'image/webp');
});

test('every page: a title, the shared style, the theme script first, only its own scripts', () => {
  for (const p of PAGES) {
    const html = pub(p);
    assert.match(html, /<title>[^<]{3,60}<\/title>/, p);
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/, p);
    assert.match(html, /<link rel="stylesheet" href="\/style\.css">/, p);
    assert.ok(html.indexOf('/js/theme.js') < html.indexOf('type="module"'), `${p}: theme before the page script`);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc="\/js\/)[^>]*>/, `${p}: no inline or outside scripts`);
    assert.doesNotMatch(html, /https?:\/\/(?!discord\.com)[^"' ]+\.(js|css)/, `${p}: nothing loaded from elsewhere`);
    assert.match(html, /id="theme"/, `${p}: theme toggle`);
  }
  for (const p of ['manage.html', 'me.html', 'servers.html']) assert.match(pub(p), /<meta name="robots" content="noindex">/);
});

test('the stylesheet has light and dark colours, a real switch, and phone rules', () => {
  const css = pub('style.css');
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.match(css, /\.switch\[aria-checked="true"\]/);
  assert.match(css, /@media \(max-width: 560px\)/);
  assert.match(css, /body \{[^}]*background: var\(--bg\)/);
});

test('page scripts never put outside text in as HTML', () => {
  for (const f of readdirSync(new URL('../public/js/', import.meta.url))) {
    const js = pub('js/' + f);
    const uses = js.match(/\.innerHTML\s*=\s*[^;]+/g) || [];
    for (const u of uses) assert.match(u, /^\.innerHTML\s*=\s*isDark\(\) \? SUN : MOON$/, `${f}: ${u}`);
    assert.doesNotMatch(js, /insertAdjacentHTML|document\.write|eval\(/, f);
  }
});

test('the Worker serves the pages and their headers; the API and /interactions stay with the code', async () => {
  const w = await world({ assets: assetsFrom() });
  for (const [path, type] of [['/', /text\/html/], ['/games', /text\/html/], ['/manage', /text\/html/], ['/me', /text\/html/], ['/servers', /text\/html/], ['/style.css', /text\/css/], ['/js/manage.js', /javascript/], ['/favicon.svg', /svg/]]) {
    const r = await w.api(path);
    assert.equal(r.status, 200, path);
  }
  const { default: worker } = await import('../src/worker.js');
  const r = await worker.fetch(new Request('https://gub.example/manage'), w.env, w.ctx);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal((await w.api('/nothing-here')).status, 404);
  assert.equal((await w.api('/health')).json.ok, true);
});
