// A stand-in for Workers static assets (the ASSETS binding): files from public/, "/" → index.html, "/games" →
// games.html (html_handling "auto-trailing-slash"), and the headers of public/_headers.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8' };
export const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));

function rules(dir) {
  const f = join(dir, '_headers');
  if (!existsSync(f)) return [];
  const out = []; let cur = null;
  for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) { cur = { path: line.trim(), headers: {} }; out.push(cur); continue; }
    const i = line.indexOf(':'); if (cur && i > 0) cur.headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}
const matches = (pat, p) => pat === p || (pat.endsWith('*') && p.startsWith(pat.slice(0, -1)));

export function assetsFrom(dir = PUBLIC) {
  const hdr = rules(dir);
  return {
    async fetch(request) {
      const url = new URL(request.url);
      let p = decodeURIComponent(url.pathname);
      if (p.endsWith('/')) p += 'index.html';
      let file = normalize(join(dir, p));
      if (!file.startsWith(normalize(dir)) || p.includes('_headers')) return new Response('Not found', { status: 404 });
      if (!existsSync(file) && existsSync(file + '.html')) file += '.html';
      if (!existsSync(file) || statSync(file).isDirectory()) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
      const headers = { 'content-type': TYPES[extname(file)] || 'application/octet-stream' };
      for (const r of hdr) if (matches(r.path, url.pathname)) Object.assign(headers, r.headers);
      return new Response(readFileSync(file), { status: 200, headers });
    },
  };
}
