// The website's files: served by the Worker (static assets), safe headers, no outside scripts, light and dark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { world } from './kit/world.js';
import { assetsFrom } from './kit/assets.js';

const pub = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const PAGES = ['index.html', 'games.html', 'manage.html', 'me.html'];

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
  for (const p of ['manage.html', 'me.html']) assert.match(pub(p), /<meta name="robots" content="noindex">/);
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
  for (const [path, type] of [['/', /text\/html/], ['/games', /text\/html/], ['/manage', /text\/html/], ['/me', /text\/html/], ['/style.css', /text\/css/], ['/js/manage.js', /javascript/], ['/favicon.svg', /svg/]]) {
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
