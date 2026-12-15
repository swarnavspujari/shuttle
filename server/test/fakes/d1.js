// @ts-check
/**
 * FakeD1: the D1 binding API on node:sqlite, running the real migration. Counts statements so
 * tests can assert that a route did not read D1.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = fileURLToPath(new URL('../../migrations/', import.meta.url));

/** @param {unknown} v */
function toSql(v) {
  if (v === undefined) throw new TypeError('D1_TYPE_ERROR: undefined cannot be bound');
  if (typeof v === 'boolean') return v ? 1 : 0;
  return /** @type {any} */ (v);
}

/** @param {any} row */
const plain = (row) => (row ? { ...row } : null);

export class FakeD1 {
  /** @param {{ upTo?: string }} [o] `upTo`: the last migration file to run, for example `0004_media_final.sql` (an unmigrated database). */
  constructor(o = {}) {
    this.db = new DatabaseSync(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON;');
    for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && (!o.upTo || n <= o.upTo)).sort()) {
      this.db.exec(readFileSync(MIGRATIONS + f, 'utf8'));
    }
    /** Number of statements executed (reads and writes). */
    this.statements = 0;
    /** @type {string[]} SQL of executed statements */
    this.log = [];
  }

  /** @param {string} sql */
  prepare(sql) {
    return new FakeStatement(this, sql, []);
  }

  /** @param {FakeStatement[]} statements */
  async batch(statements) {
    this.db.exec('BEGIN');
    try {
      const out = [];
      for (const s of statements) out.push(s.runSync());
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** @param {string} sql */
  async exec(sql) {
    this.db.exec(sql);
    return { count: 1, duration: 0 };
  }

  /** Synchronous helpers for tests. @param {string} sql @param {...unknown} values */
  get(sql, ...values) {
    return plain(this.db.prepare(sql).get(.../** @type {any[]} */ (values.map(toSql))));
  }

  /** @param {string} sql @param {...unknown} values */
  all(sql, ...values) {
    return this.db.prepare(sql).all(.../** @type {any[]} */ (values.map(toSql))).map(plain);
  }

  /** @param {string} sql @param {...unknown} values */
  run(sql, ...values) {
    return this.db.prepare(sql).run(.../** @type {any[]} */ (values.map(toSql)));
  }
}

class FakeStatement {
  /** @param {FakeD1} d1 @param {string} sql @param {unknown[]} values */
  constructor(d1, sql, values) {
    this.d1 = d1;
    this.sql = sql;
    this.values = values;
  }

  /** @param {...unknown} values */
  bind(...values) {
    return new FakeStatement(this.d1, this.sql, values);
  }

  #stmt() {
    this.d1.statements++;
    this.d1.log.push(this.sql.replace(/\s+/g, ' ').trim());
    return this.d1.db.prepare(this.sql);
  }

  /** @param {string} [column] */
  async first(column) {
    const row = plain(this.#stmt().get(.../** @type {any[]} */ (this.values.map(toSql))));
    if (!row) return null;
    return column ? row[column] : row;
  }

  async all() {
    const results = this.#stmt().all(.../** @type {any[]} */ (this.values.map(toSql))).map(plain);
    return { results, success: true, meta: { changes: 0 } };
  }

  runSync() {
    const stmt = this.#stmt();
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) {
      return { results: stmt.all(.../** @type {any[]} */ (this.values.map(toSql))).map(plain), success: true, meta: {} };
    }
    const r = stmt.run(.../** @type {any[]} */ (this.values.map(toSql)));
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }

  async run() {
    return this.runSync();
  }
}
