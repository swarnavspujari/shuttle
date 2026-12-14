// @ts-check
/**
 * Single-range parsing for `GET /v/{slug}/media` (contracts 10.7).
 * - no header, another unit, or several ranges → `{ kind: 'full' }` (200 with the whole object)
 * - `bytes=a-b`, `bytes=a-`, `bytes=-n` inside the object → `{ kind: 'range', offset, length }` (206)
 * - malformed, reversed or outside the object → `{ kind: 'unsatisfiable' }` (416)
 * @param {string|null} header
 * @param {number} size object size in bytes
 * @returns {{ kind: 'full' } | { kind: 'range', offset: number, length: number } | { kind: 'unsatisfiable' }}
 */
export function parseRange(header, size) {
  if (header === null || header === undefined) return { kind: 'full' };
  const value = header.trim();
  const eq = value.indexOf('=');
  if (eq < 0) return { kind: 'unsatisfiable' };
  if (value.slice(0, eq).trim().toLowerCase() !== 'bytes') return { kind: 'full' };
  const spec = value.slice(eq + 1).trim();
  if (spec.includes(',')) return { kind: 'full' };
  const m = /^(\d{0,16})-(\d{0,16})$/.exec(spec);
  if (!m || (m[1] === '' && m[2] === '')) return { kind: 'unsatisfiable' };
  if (size <= 0) return { kind: 'unsatisfiable' };
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return { kind: 'unsatisfiable' };
    const length = Math.min(n, size);
    return { kind: 'range', offset: size - length, length };
  }
  const start = Number(m[1]);
  if (start >= size) return { kind: 'unsatisfiable' };
  if (m[2] === '') return { kind: 'range', offset: start, length: size - start };
  const end = Number(m[2]);
  if (end < start) return { kind: 'unsatisfiable' };
  return { kind: 'range', offset: start, length: Math.min(end, size - 1) - start + 1 };
}
