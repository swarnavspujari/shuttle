// @ts-check
/**
 * Contracts 18.21 and T-06, T-11, T-28 as source checks on server/src and server/public:
 * no outbound fetch in the Worker (no SSRF), no eval/Function, no HTML sinks, `// @ts-check`
 * first, no web URL literals, no PBKDF2 or deriveBits in the Worker, bound SQL only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('..', import.meta.url));

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const SRC = walk(join(SERVER, 'src'));
const PUBLIC = walk(join(SERVER, 'public'));
const SCRIPTS = walk(join(SERVER, 'scripts'));
const TESTS = walk(join(SERVER, 'test')).filter((f) => f.endsWith('.js'));
/** @param {string} f */
const read = (f) => readFileSync(f, 'utf8');
/** Source without comments, for the code rules. @param {string} s */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

test('T-11 the Worker has no outbound fetch at all (no SSRF)', () => {
  for (const f of SRC) assert.doesNotMatch(code(read(f)), /(^|[^.\w])fetch\s*\((?!request, env, ctx\)\s*\{)|globalThis\.fetch|self\.fetch|XMLHttpRequest|WebSocket|connect\(/, f);
  // The only `.fetch(` is the static-assets binding with a fixed allowlisted path.
  const assets = read(join(SERVER, 'src', 'handlers', 'assets.js'));
  assert.match(assets, /rc\.env\.ASSETS\.fetch\(new Request\(new URL\(`\/assets\/v1\/\$\{file\}`, rc\.url\.origin\)\)\)/);
  assert.match(assets, /if \(rc\.params\.version !== ASSET_VERSION \|\| !ASSET_RE\.test\(file\)/);
});

test('T-28 no PBKDF2 or deriveBits anywhere in the Worker', () => {
  for (const f of SRC) assert.doesNotMatch(code(read(f)), /PBKDF2|deriveBits|deriveKey|pbkdf2/i, f);
});

test('rule 20: no eval/Function, no HTML sinks, no document.write, no importScripts', () => {
  for (const f of [...SRC, ...PUBLIC, ...SCRIPTS].filter((p) => /\.(m?js)$/.test(p))) {
    const c = code(read(f));
    assert.doesNotMatch(c, /(?<![$\w.])eval\s*\(|\bnew\s+Function\b|(?<![\w.])Function\s*\(/, f);
    assert.doesNotMatch(c, /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write|importScripts|setTimeout\(\s*['"`]/, f);
  }
});

test('every JS file starts with // @ts-check', () => {
  for (const f of [...SRC, ...PUBLIC, ...SCRIPTS, ...TESTS].filter((p) => /\.(m?js)$/.test(p))) {
    assert.ok(read(f).startsWith('// @ts-check'), f);
  }
});

test('no web URL literals in server/src or server/public (SVG namespace excepted); no plain-HTTP URL text in any server JS', () => {
  for (const f of [...SRC, ...PUBLIC]) {
    let s = read(f);
    const ns = (/** @type {string} */ p) => ['http', `://www.w3.org/${p}`].join('');
    if (f.endsWith('.svg')) s = s.replaceAll(ns('2000/svg'), '').replaceAll(ns('1999/xlink'), '');
    assert.doesNotMatch(s, /https?:\/\//i, f);
  }
  // The repo policy (scripts/lib/policy.mjs) bans plain-HTTP URL text in every server JS file.
  for (const f of [...SRC, ...PUBLIC, ...SCRIPTS, ...TESTS].filter((p) => /\.(m?js|cjs)$/.test(p))) {
    assert.doesNotMatch(read(f), /http:\/\//i, f);
  }
});

test('T-08 SQL: values are always bound (no template values inside SQL strings but fixed column lists)', () => {
  for (const f of SRC) {
    const c = code(read(f));
    for (const m of c.matchAll(/prepare\(\s*`([^`]*)`/g)) {
      const inter = [...m[1].matchAll(/\$\{([^}]+)\}/g)].map((x) => x[1].trim());
      for (const expr of inter) {
        assert.ok(/^(sets\.join\(', '\)|\[\.\.\.sets, 'updated_at = \?'\]\.join\(', '\))$/.test(expr), `${f}: \${${expr}} in SQL`);
      }
    }
  }
});

test('the viewer script and pages talk only to their own server; no third-party URLs in assets', () => {
  const viewer = read(join(SERVER, 'public', 'assets', 'v1', 'viewer.js'));
  for (const m of viewer.matchAll(/fetch\(([^,)]+)/g)) assert.match(m[1], /^`\$\{base\}\//, m[1]);
  assert.doesNotMatch(viewer, /textContent\s*=\s*[^;]*\+\s*['"]</, 'no markup in text');
  for (const f of PUBLIC.filter((p) => p.endsWith('.css'))) assert.doesNotMatch(read(f), /@import|url\((['"]?)(https?:|\/\/)/i, f);
});
