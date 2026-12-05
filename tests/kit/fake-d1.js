// A stand-in for Cloudflare D1 on Node's built-in SQLite: prepare / bind / all / first / run, and batch() in one
// transaction. Like the real D1 it takes numbered ?1 ?2 parameters and refuses more than 100 bound values.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

class Stmt {
  constructor(owner, sql, args = []) { this.owner = owner; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.owner, this.sql, args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v))); }
  exec() {
    if (this.args.length > 100) throw new Error('D1_ERROR: too many SQL variables');
    this.owner.queries++;
    const numbered = /\?\d+/.test(this.sql);
    const st = this.owner.db.prepare(numbered ? this.sql.replace(/\?(\d+)/g, '$p$1') : this.sql);
    const args = numbered ? [Object.fromEntries(this.args.map((v, i) => [`p${i + 1}`, v]))] : this.args;
    if (numbered) st.setAllowUnknownNamedParameters?.(true);
    if (/^\s*(select|with|pragma)\b/i.test(this.sql) || /\breturning\b/i.test(this.sql)) return { results: st.all(...args).map((r) => ({ ...r })), success: true, meta: {} };
    const r = st.run(...args);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
  async first(col) { const row = this.exec().results[0] ?? null; return col && row ? row[col] : row; }
}

export class FakeD1 {
  constructor(file = ':memory:') { this.db = new DatabaseSync(file); this.queries = 0; }
  prepare(sql) { return new Stmt(this, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = stmts.map((s) => s.exec()); this.db.exec('COMMIT'); return out; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  migrate(dir = new URL('../../migrations/', import.meta.url)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) this.db.exec(readFileSync(new URL(f, dir), 'utf8'));
    return this;
  }
  rows(sql, ...args) { return this.db.prepare(sql).all(...args).map((r) => ({ ...r })); }
  close() { this.db.close(); }
}
