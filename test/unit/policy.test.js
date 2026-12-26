// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  checkManifest,
  checkPackagedFileTypes,
  checkServerFile,
  checkSourceFile,
  checkVendor,
  isPackagedSourceFile,
  stripComments,
} from '../../scripts/lib/policy.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..');

/** @param {string} source @param {string} [file] @returns {string[]} */
function messages(source, file = 'src/sw/service-worker.js') {
  return checkSourceFile(file, `// @ts-check\n${source}`).map((finding) => finding.message);
}

test('clean code has no findings', () => {
  assert.deepEqual(messages('const a = 1;\nexport { a };'), []);
});

test('a file without the ts-check header is a finding', () => {
  assert.equal(checkSourceFile('src/lib/a.js', 'export {};').length, 1);
});

for (const [name, code] of [
  ['eval', 'eval("1")'],
  ['the Function constructor', 'new Function("return 1")'],
  ['innerHTML', 'el.innerHTML = "";'],
  ['fetch outside src/net', 'fetch("x")'],
  ['XMLHttpRequest', 'new XMLHttpRequest()'],
  ['WebSocket', 'new WebSocket("x")'],
  ['sendBeacon', 'navigator.sendBeacon("x")'],
  ['dynamic import', 'import("./a.js")'],
  ['world MAIN', "chrome.scripting.executeScript({ world: 'MAIN' })"],
  ['an external message listener', 'chrome.runtime.onMessageExternal.addListener(f)'],
  ['clipboard read', 'navigator.clipboard.readText()'],
  ['a test hook name', 'globalThis.__shuttleTest = 1;'],
]) {
  test(`${name} is forbidden`, () => {
    assert.ok(messages(code).length > 0, `${name} was not found`);
  });
}

test('fetch is allowed only in src/net/', () => {
  assert.deepEqual(messages('await fetch(new URL("/a", base));', 'src/net/client.js'), []);
  assert.ok(messages('await fetch(base);', 'src/sw/service-worker.js').length > 0);
  assert.ok(messages('await fetch(base);', 'src/netx/a.js').length > 0);
});

test('other network APIs stay forbidden in src/net/', () => {
  for (const code of ['new XMLHttpRequest()', 'new WebSocket(u)', 'new EventSource(u)']) {
    assert.ok(messages(code, 'src/net/client.js').length > 0, code);
  }
  assert.ok(messages('navigator.sendBeacon(u)', 'src/net/client.js').length > 0);
});

test('server rules: no eval, no new Function, no http://', () => {
  const check = (/** @type {string} */ code) => checkServerFile('server/src/index.js', code);
  assert.deepEqual(check('export default { fetch(request) { return fetch(url); } };'), []);
  assert.ok(check('eval("1")').length > 0);
  assert.ok(check('new Function("return 1")').length > 0);
  assert.ok(check('const u = "http://example.com";').length > 0);
  assert.deepEqual(check('const u = "https://example.com"; // eval("x") in a comment'), []);
});

test('http(s) text is forbidden, also in a comment', () => {
  assert.ok(messages('// see https://example.com').length > 0);
});

test('a comment hides code from the code rules', () => {
  assert.deepEqual(messages('// eval("x") is forbidden\nconst a = 1;\nexport { a };'), []);
  assert.ok(!stripComments('/* fetch( */ a').includes('fetch'));
});

test('inline script and style in HTML are forbidden', () => {
  const html = '<script>1</script><p style="x"></p><button onclick="f()"></button>';
  assert.ok(checkSourceFile('src/ui/a.html', html).length >= 3);
});

test('the manifest must equal the baseline and name existing files', () => {
  const manifest = {
    manifest_version: 3,
    background: { service_worker: 'src/sw/service-worker.js', type: 'module' },
    incognito: 'not_allowed',
    permissions: ['storage', 'activeTab'],
    content_security_policy: { extension_pages: "default-src 'none'" },
  };
  const baseline = { permissions: ['activeTab', 'storage'], csp: "default-src 'none'" };
  assert.deepEqual(checkManifest(manifest, baseline, () => true), []);
  assert.ok(checkManifest({ ...manifest, permissions: ['debugger'] }, baseline, () => true).length);
  assert.ok(checkManifest({ ...manifest, host_permissions: ['<all_urls>'] }, baseline, () => true).length);
  assert.ok(checkManifest(manifest, baseline, () => false).length);
});

test('the package ships only scanned file types from src/', () => {
  assert.ok(!isPackagedSourceFile('src/lib/README.md'));
  assert.ok(!isPackagedSourceFile('src/shared/types.d.ts'));
  assert.equal(checkPackagedFileTypes(['src/a.js', 'src/b.html', 'src/c.css']).length, 0);
  assert.equal(checkPackagedFileTypes(['src/a.wasm']).length, 1);
});

// ---------------------------------------------------------------------------------------------
// The rules of docs/contracts.md section 18 (the number in each name is the item there).
// ---------------------------------------------------------------------------------------------

/** @param {string} path @returns {any} */
const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

/** @param {string} code @param {string} file @returns {boolean} True when the code has a finding. */
const flagged = (code, file) => messages(code, file).length > 0;

/**
 * @param {string} code
 * @param {{ ok: string[], bad: string[] }} places Files where the code is allowed and forbidden.
 */
function assertOnlyIn(code, { ok, bad }) {
  for (const file of ok) assert.deepEqual(messages(code, file), [], `${file} should allow ${code}`);
  for (const file of bad) assert.ok(flagged(code, file), `${file} should forbid ${code}`);
}

/** The manifest and baseline as committed. */
const manifest = () => readJson('manifest.json');
const baseline = () => readJson('scripts/permissions-baseline.json');

test('18.1 the real manifest equals the baseline, and the baseline is the reviewed list', () => {
  assert.deepEqual(checkManifest(manifest(), baseline(), () => true), []);
  assert.deepEqual(baseline().permissions, [
    'activeTab',
    'desktopCapture',
    'downloads',
    'offscreen',
    'scripting',
    'storage',
    'tabCapture',
    'unlimitedStorage',
  ]);
});

test('18.1 permissions compare sorted, and any change fails', () => {
  const m = manifest();
  const reversed = { ...m, permissions: [...m.permissions].reverse() };
  assert.deepEqual(checkManifest(reversed, baseline(), () => true), []);
  const extra = { ...m, permissions: [...m.permissions, 'history'] };
  assert.ok(checkManifest(extra, baseline(), () => true).length > 0);
  const missing = { ...m, permissions: m.permissions.slice(1) };
  assert.ok(checkManifest(missing, baseline(), () => true).length > 0);
});

test('18.1 the CSP must equal the baseline string exactly', () => {
  const m = manifest();
  const loose = {
    ...m,
    content_security_policy: {
      extension_pages: m.content_security_policy.extension_pages.replace(
        "script-src 'self'",
        "script-src 'self' 'unsafe-eval'",
      ),
    },
  };
  assert.ok(checkManifest(loose, baseline(), () => true).length > 0);
  assert.match(baseline().csp, /^default-src 'self'; script-src 'self'; object-src 'none';/);
  assert.match(baseline().csp, /connect-src 'self' https: http:\/\/localhost:8787 http:\/\/127\.0\.0\.1:8787;/);
});

test('18.2 optional_host_permissions is allowed only as ["<all_urls>"]', () => {
  const m = manifest();
  assert.deepEqual(m.optional_host_permissions, ['<all_urls>']);
  const check = (/** @type {unknown} */ value) =>
    checkManifest({ ...m, optional_host_permissions: value }, baseline(), () => true);
  assert.deepEqual(check(['<all_urls>']), []);
  assert.ok(check(['https://example.com/*']).length > 0);
  assert.ok(check(['<all_urls>', 'https://example.com/*']).length > 0);
  assert.ok(check([]).length > 0);
  // Without the key in the baseline, the key is forbidden.
  const { optionalHostPermissions: _unused, ...bare } = baseline();
  assert.ok(checkManifest(m, bare, () => true).length > 0);
});

test('18.2 host_permissions and optional_permissions stay forbidden', () => {
  const m = manifest();
  for (const key of ['host_permissions', 'optional_permissions']) {
    assert.ok(checkManifest({ ...m, [key]: ['<all_urls>'] }, baseline(), () => true).length > 0, key);
  }
});

test('18.3 web_accessible_resources must equal the baseline entry', () => {
  const m = manifest();
  const [entry] = m.web_accessible_resources;
  const check = (/** @type {unknown} */ value) =>
    checkManifest({ ...m, web_accessible_resources: value }, baseline(), () => true);
  assert.equal(m.web_accessible_resources.length, 1);
  assert.equal(entry.use_dynamic_url, true);
  assert.ok(entry.resources.includes('src/page/frames/*'));
  for (const gone of ['src/shared/constants.js', 'src/lib/redact.js', 'src/lib/selectors.js']) assert.ok(!entry.resources.includes(gone), gone);
  assert.deepEqual(check([entry]), []);
  assert.deepEqual(check([{ ...entry, resources: [...entry.resources].reverse() }]), []);
  assert.ok(check([{ ...entry, use_dynamic_url: false }]).length > 0, 'false');
  const { use_dynamic_url: _unused, ...missing } = entry;
  assert.ok(check([missing]).length > 0, 'missing');
  assert.ok(check([entry, entry]).length > 0, 'two entries');
  assert.ok(check([]).length > 0, 'none');
  assert.ok(check([{ ...entry, resources: [...entry.resources, 'src/sw/*'] }]).length > 0, 'wider');
  assert.ok(check([{ ...entry, matches: ['https://*/*'] }]).length > 0, 'matches');
  assert.ok(check([{ ...entry, extension_ids: ['*'] }]).length > 0, 'extra key');
  const { webAccessibleResources: _gone, ...bare } = baseline();
  assert.ok(checkManifest(m, bare, () => true).length > 0, 'no baseline');
});

test('18.4 content_scripts, externally_connectable, key and sandbox stay forbidden', () => {
  const m = manifest();
  const keys = {
    content_scripts: [{ matches: ['<all_urls>'], js: ['a.js'] }],
    externally_connectable: { matches: ['https://example.com/*'] },
    key: 'MIIB',
    sandbox: { pages: ['a.html'] },
  };
  for (const [key, value] of Object.entries(keys)) {
    assert.ok(checkManifest({ ...m, [key]: value }, baseline(), () => true).length > 0, key);
  }
});

test('18.4 the manifest files exist, the worker is a module, incognito is not allowed', () => {
  const m = manifest();
  assert.ok(checkManifest(m, baseline(), () => false).length > 0);
  assert.ok(checkManifest({ ...m, incognito: 'spanning' }, baseline(), () => true).length > 0);
  assert.ok(
    checkManifest({ ...m, background: { service_worker: 'a.js' } }, baseline(), () => true).length > 0,
  );
});

test('18.5 fetch only in src/net/; the other network APIs are forbidden everywhere', () => {
  assertOnlyIn('await fetch(u);', { ok: ['src/net/api.js'], bad: ['src/sw/a.js', 'src/lib/a.js', 'src/store/a.js'] });
  for (const code of ['new XMLHttpRequest()', 'new WebSocket(u)', 'new EventSource(u)', 'navigator.sendBeacon(u)']) {
    assert.ok(flagged(code, 'src/net/api.js'), code);
  }
});

test('18.6 IndexedDB only in src/store/ (no exception for src/ui/folder-store.js)', () => {
  assertOnlyIn('indexedDB.open("x");', {
    ok: ['src/store/db.js'],
    bad: ['src/ui/folder-store.js', 'src/sw/a.js', 'src/review/a.js'],
  });
  assert.ok(flagged('const f = new IDBFactory();', 'src/offscreen/a.js'));
});

test('18.7 OPFS only in src/store/', () => {
  for (const code of [
    'await navigator.storage.getDirectory();',
    'handle.createSyncAccessHandle();',
    'file.createWritable();',
  ]) {
    assertOnlyIn(code, { ok: ['src/store/opfs.js', 'src/store/opfs-writer.worker.js'], bad: ['src/offscreen/a.js', 'src/sw/a.js'] });
  }
});

test('18.8 localStorage, sessionStorage and Cache Storage are forbidden everywhere', () => {
  for (const code of ['localStorage.a', 'sessionStorage.a', 'caches.open("x")', 'new CacheStorage()']) {
    assertOnlyIn(code, { ok: [], bad: ['src/store/db.js', 'src/sw/a.js', 'src/popup/a.js'] });
  }
  // chrome.storage.session is not sessionStorage.
  assert.deepEqual(messages('await chrome.storage.session.get("rec");', 'src/shared/state.js'), []);
});

test('18.9 file pickers are forbidden, except the folder picker in one file', () => {
  for (const code of ['showSaveFilePicker()', 'showOpenFilePicker()']) {
    assertOnlyIn(code, { ok: [], bad: ['src/options/a.js', 'src/ui/a.js', 'src/ui/folder-access.js', 'src/review/a.js'] });
  }
  for (const code of ['window.showDirectoryPicker()', "window['showDirectoryPicker']"]) {
    assertOnlyIn(code, {
      ok: ['src/ui/folder-access.js'],
      bad: ['src/ui/a.js', 'src/options/folder-group.js', 'src/review/a.js', 'src/store/folder-writer.js', 'src/offscreen/a.js'],
    });
  }
});

test('18.10 dynamic import only as the one exact form in src/page/steps.js', () => {
  const exact = "import(chrome.runtime.getURL('src/page/steps-core.js'));";
  assert.deepEqual(messages(exact, 'src/page/steps.js'), []);
  assert.ok(flagged(exact, 'src/page/host.js'));
  assert.ok(flagged(exact, 'src/sw/a.js'));
  assert.ok(flagged("import(chrome.runtime.getURL('src/page/other.js'));", 'src/page/steps.js'));
  assert.ok(flagged("import('./steps-core.js');", 'src/page/steps.js'));
  assert.ok(flagged('import(url);', 'src/page/steps.js'));
  // Only the first use is the exception.
  assert.ok(flagged(`${exact}\n${exact}`, 'src/page/steps.js'));
});

test('18.11 runtime.onMessage only in src/sw/, src/offscreen/, host.js and steps.js', () => {
  for (const code of ['chrome.runtime.onMessage.addListener(f);', 'const { onMessage } = chrome.runtime;']) {
    assertOnlyIn(code, {
      ok: ['src/sw/service-worker.js', 'src/sw/record.js', 'src/offscreen/offscreen.js', 'src/page/host.js', 'src/page/steps.js'],
      bad: [
        'src/popup/popup.js', 'src/review/a.js', 'src/library/a.js', 'src/setup/a.js', 'src/options/a.js',
        'src/welcome/a.js', 'src/recorder/a.js', 'src/page/frames/pill.js', 'src/page/steps-core.js',
        'src/page/components/pill.js', 'src/shared/a.js', 'src/lib/a.js', 'src/net/a.js', 'src/store/a.js', 'src/ui/a.js',
        'src/new-folder/a.js',
      ],
    });
  }
  // A port is not a runtime message listener.
  assert.deepEqual(messages('port.onMessage.addListener(f);', 'src/popup/a.js'), []);
});

test('18.12 permissions.request and permissions.remove only where a click exists', () => {
  assertOnlyIn('await chrome.permissions.request({ origins: [o] });', {
    ok: ['src/popup/popup.js', 'src/options/options.js', 'src/setup/setup.js', 'src/review/check-panel.js'],
    bad: ['src/sw/a.js', 'src/net/server-config.js', 'src/review/a.js', 'src/review/files.js', 'src/welcome/a.js', 'src/recorder/a.js'],
  });
  assertOnlyIn('await chrome.permissions.remove({ origins: [o] });', {
    ok: ['src/options/options.js', 'src/net/server-config.js'],
    bad: ['src/popup/a.js', 'src/setup/a.js', 'src/net/api.js', 'src/sw/a.js'],
  });
  assert.deepEqual(messages('await chrome.permissions.contains({ origins: [o] });', 'src/sw/a.js'), []);
});

test('18.13 capture APIs stay in the part that owns them', () => {
  assertOnlyIn('chrome.tabs.captureVisibleTab(w, { format: "png" });', {
    ok: ['src/sw/steps.js', 'src/popup/popup.js'],
    bad: ['src/offscreen/a.js', 'src/page/host.js', 'src/recorder/a.js'],
  });
  assertOnlyIn('chrome.tabCapture.getMediaStreamId({ targetTabId: 1 });', {
    ok: ['src/sw/record.js'],
    bad: ['src/popup/a.js', 'src/offscreen/a.js', 'src/recorder/a.js'],
  });
  assertOnlyIn('chrome.desktopCapture.chooseDesktopMedia(["screen"], cb);', {
    ok: ['src/recorder/recorder.js'],
    bad: ['src/sw/a.js', 'src/popup/a.js', 'src/offscreen/a.js'],
  });
  for (const code of ['navigator.mediaDevices.getDisplayMedia({})', 'documentPictureInPicture.requestWindow()']) {
    assertOnlyIn(code, { ok: [], bad: ['src/recorder/a.js', 'src/offscreen/a.js', 'src/sw/a.js'] });
  }
});

test('18.14 frame processing and audio worklets only in src/offscreen/', () => {
  for (const code of [
    'new MediaStreamTrackProcessor({ track });',
    'new MediaStreamTrackGenerator({ kind: "video" });',
    'await ctx.audioWorklet.addModule(u);',
    'new AudioWorkletNode(ctx, "pcm-tap");',
  ]) {
    assertOnlyIn(code, { ok: ['src/offscreen/compositor.js', 'src/offscreen/segments.js'], bad: ['src/recorder/a.js', 'src/sw/a.js', 'src/lib/a.js'] });
  }
});

test('18.15 chrome.downloads only in review and library, with a blob URL from the same file', () => {
  const download = 'const url = URL.createObjectURL(blob);\nawait chrome.downloads.download({ url });';
  assertOnlyIn(download, { ok: ['src/review/a.js', 'src/library/a.js'], bad: ['src/popup/a.js', 'src/sw/a.js', 'src/net/a.js'] });
  assert.ok(flagged('await chrome.downloads.download({ url: link });', 'src/review/a.js'));
  assert.ok(flagged('await chrome.downloads.download({ url: link });', 'src/library/a.js'));
  assert.deepEqual(messages('const url = URL.createObjectURL(blob);', 'src/lib/a.js'), []);
});

test('18.16 ownerKey and getSecret( only in src/net/, src/store/ and src/setup/', () => {
  for (const code of ['const ownerKey = 1;', 'const v = await getSecret("ownerKey");']) {
    assertOnlyIn(code, {
      ok: ['src/net/server-config.js', 'src/store/db.js', 'src/setup/setup.js'],
      bad: ['src/sw/a.js', 'src/offscreen/a.js', 'src/popup/a.js', 'src/review/a.js', 'src/page/steps-core.js', 'src/shared/a.js'],
    });
  }
});

test('18.17 setAccessLevel and chrome.storage.sync are forbidden everywhere', () => {
  for (const code of [
    'chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" });',
    'await chrome.storage.sync.get("a");',
  ]) {
    assertOnlyIn(code, { ok: [], bad: ['src/sw/a.js', 'src/shared/a.js', 'src/store/a.js'] });
  }
  assert.deepEqual(messages('await chrome.storage.local.get("a");', 'src/sw/a.js'), []);
});

test('18.18 clipboard reads and synthetic clipboard, drag and data-transfer objects are forbidden', () => {
  for (const code of [
    'navigator.clipboard.read()',
    'navigator.clipboard.readText()',
    'new ClipboardEvent("paste")',
    'new DragEvent("drop")',
    'new DataTransfer()',
  ]) {
    assertOnlyIn(code, { ok: [], bad: ['src/popup/a.js', 'src/review/a.js'] });
  }
  assert.deepEqual(messages('await navigator.clipboard.writeText(t);', 'src/ui/clipboard.js'), []);
});

test('18.19 vendor/ files must match vendor/CHECKSUMS', () => {
  const hash = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  assert.deepEqual(checkVendor([], null), []);
  assert.deepEqual(checkVendor([], '# only comments\n\n'), []);
  assert.deepEqual(checkVendor([{ file: 'vendor/x.js', sha256: hash }], `${hash}  x.js\n`), []);
  assert.deepEqual(checkVendor([{ file: 'vendor/x.js', sha256: hash }], `${hash.toUpperCase()} *x.js`), []);
  assert.equal(checkVendor([{ file: 'vendor/x.js', sha256: other }], `${hash}  x.js`).length, 1, 'mismatch');
  assert.equal(checkVendor([{ file: 'vendor/x.js', sha256: hash }], null).length, 1, 'no CHECKSUMS');
  assert.equal(checkVendor([{ file: 'vendor/y.txt', sha256: hash }], `${hash}  x.js`).length, 2, 'unlisted and missing');
  assert.equal(checkVendor([], `${hash}  x.js`).length, 1, 'listed but missing');
  assert.equal(checkVendor([], 'not a checksum line').length, 1, 'malformed');
  assert.equal(checkVendor([{ file: 'vendor/x.js', sha256: hash }], `${hash}  x.js\n${hash}  x.js`).length, 1, 'twice');
});

test('18.19 the committed vendor/CHECKSUMS parses', () => {
  const text = readFileSync(join(ROOT, 'vendor/CHECKSUMS'), 'utf8');
  assert.deepEqual(checkVendor([], text).filter((f) => f.message.includes('must be')), []);
});

test('18.20 the kept rules still apply', () => {
  for (const code of [
    'eval("1")',
    'new Function("a")',
    'setTimeout("a()", 1)',
    'el.innerHTML = "";',
    'el.outerHTML = "";',
    'el.insertAdjacentHTML("beforeend", s);',
    'document.write(s);',
    'importScripts("a.js");',
    "chrome.scripting.executeScript({ world: 'MAIN' });",
    'chrome.runtime.onMessageExternal.addListener(f);',
    'chrome.runtime.onConnectExternal.addListener(f);',
    'globalThis.__shuttleTest = 1;',
    'globalThis.shuttleDebug = 1;',
  ]) {
    assert.ok(flagged(code, 'src/sw/a.js'), code);
  }
  assert.ok(checkSourceFile('src/sw/a.js', 'export {};').length > 0, 'ts-check header');
  assert.ok(checkManifest({ ...manifest(), incognito: 'split' }, baseline(), () => true).length > 0);
});

test('18.20 the extension pages are plain HTML: no inline code, every script is a module', () => {
  const page = '<!doctype html><title>x</title><link rel="stylesheet" href="a.css"><script type="module" src="a.js"></script>';
  assert.deepEqual(checkSourceFile('src/popup/popup.html', page), []);
  assert.ok(checkSourceFile('src/popup/popup.html', '<script src="a.js"></script>').length > 0);
});

test('18.21 server rules: no eval, no new Function, no http:// outside server/test/', () => {
  const url = 'const u = "http://127.0.0.1:8787";';
  assert.ok(checkServerFile('server/src/index.js', url).length > 0);
  assert.ok(checkServerFile('server/public/assets/v1/viewer.js', url).length > 0);
  assert.ok(checkServerFile('server/scripts/setup.mjs', url).length > 0);
  assert.deepEqual(checkServerFile('server/test/node-host.js', url), []);
  assert.ok(checkServerFile('server/test/node-host.js', 'eval("1")').length > 0);
  assert.ok(checkServerFile('server/test/a.test.js', 'new Function("a")').length > 0);
});

test('every committed source file passes the rules (stubs and shared files)', () => {
  for (const file of ['src/shared/constants.js', 'src/shared/protocol.js', 'src/shared/settings.js', 'src/shared/state.js', 'src/shared/messaging.js', 'src/shared/types.js', 'src/store/db.js']) {
    assert.deepEqual(checkSourceFile(file, readFileSync(join(ROOT, file), 'utf8')), [], file);
  }
});

// ---------------------------------------------------------------------------------------------
// Bypasses of the network and risky-API rules found by the security review (design/sec-ext
// poc-policy.mjs). Each case in a "forbidden" list passed the old lint.
// ---------------------------------------------------------------------------------------------

test('18.22 fetch cannot be reached through an alias, a call helper or a bracket outside src/net/', () => {
  for (const code of [
    'fetch.call(globalThis, u + data);',
    'fetch.apply(globalThis, [u]);',
    'const f = fetch.bind(globalThis); f(u);',
    'const f = fetch; f(u);',
    'const f = globalThis.fetch; f(u);',
    'const f = self.fetch; f(u);',
    'const f = window.fetch; f(u);',
    'run(fetch, u);',
    'run(globalThis.fetch);',
    'Reflect.apply(fetch, globalThis, [u]);',
    'window["fetch"](u);',
    "globalThis['fetch'](u);",
    'fetch?.(u);',
    'const { fetch: f } = globalThis; f(u);',
    'const { fetch } = self; fetch(u);',
  ]) {
    assertOnlyIn(code, { ok: ['src/net/client.js'], bad: ['src/review/a.js', 'src/sw/a.js', 'src/page/a.js', 'src/lib/a.js'] });
  }
});

test('18.22 a fetch name built at run time is caught: no computed key on a global object, no copy of it', () => {
  for (const code of [
    'globalThis["fet" + "ch"](u + data);',
    'window[name](u);',
    'self[`fet${"ch"}`](u);',
    'const g = globalThis; g[k](u);',
    'const g = window; g["fet" + "ch"](u);',
    'Reflect.get(globalThis, k)(u);',
    'const all = Object.entries(self);',
    'const g = globalThis; use(g);',
    'return globalThis;',
  ]) {
    assertOnlyIn(code, { ok: ['src/net/client.js'], bad: ['src/review/a.js', 'src/sw/a.js', 'src/page/a.js'] });
  }
  for (const code of [
    'window.addEventListener("resize", f);',
    'if (window.top !== window) return;',
    'const g = /** @type {any} */ (globalThis); if (g["shuttleHost"]) return;',
    'const hasWindow = typeof window !== "undefined";',
    'const msg = `Closing this window`; const w = window?.name;',
  ]) {
    assert.deepEqual(messages(code, 'src/page/a.js'), [], code);
  }
});

test('18.22 tabs.create, windows.create and tabs.update need a literal, getURL or a validated server link', () => {
  for (const code of [
    'chrome.tabs.create({ url: u + data, active: false });',
    'chrome.tabs.create({ url });',
    'chrome.tabs.create({ url: `${base}/x` });',
    'chrome.windows.create({ url: u + data, type: "popup" });',
    'chrome.windows.create({ url: [chrome.runtime.getURL("a.html"), u] });',
    'chrome.tabs.update(id, { url: u + data });',
    'chrome.tabs.update({ url: u });',
    'chrome.tabs.create({ url: serverLink(x) });',
    'chrome.tabs.create({ url: pick() ?? chrome.runtime.getURL("a.html") });',
    'chrome.tabs.create({ ...options });',
    'chrome.tabs.create({ ["u" + "rl"]: u });',
    'chrome.tabs.create(options);',
    'function open(options) { chrome.tabs.create(options); }',
    'function open(url) { chrome.tabs.create({ url }); }',
    'const url = chrome.runtime.getURL("a.html");\nfunction open(url) { chrome.tabs.create({ url }); }',
    'let url = chrome.runtime.getURL("a.html"); url = u + data; chrome.tabs.create({ url });',
    'const props = { url: u }; chrome.tabs.create(props);',
    'const props = { active: true }; props.url = u + data; chrome.tabs.create(props);',
    'const props = { active: true }; props[key] = u; chrome.tabs.create(props);',
    'const props = { active: true }; Object.assign(props, extra); chrome.tabs.create(props);',
    'const c = chrome.tabs.create; c({ url: u });',
    'const t = chrome.tabs; t.create({ url: u });',
    'chrome.tabs["create"]({ url: u });',
    'chrome.tabs.create.call(chrome.tabs, { url: u });',
    'chrome.tabs.create.apply(chrome.tabs, [{ url: u }]);',
    'chrome.tabs.update.bind(chrome.tabs)(1, { url: u });',
    'Reflect.apply(chrome.tabs.create, chrome.tabs, [{ url: u }]);',
    'const { tabs } = chrome; tabs.create({ url: u });',
    'const c = chrome; c.tabs.create({ url: u });',
  ]) {
    assert.ok(flagged(code, 'src/sw/a.js'), `should forbid ${code}`);
  }
  for (const code of [
    'chrome.tabs.create({ url: "chrome://extensions/shortcuts" });',
    'chrome.tabs.create({ url: chrome.runtime.getURL(PATHS.setup) });',
    'chrome.tabs.create({ url: chrome.runtime.getURL(`${PATHS.review}?id=${id}`), active: true });',
    'chrome.windows.create({ url: chrome.runtime.getURL(`${PATHS.recorder}?source=${mode}`), type: "popup", focused: true });',
    'chrome.windows.create({ url: [chrome.runtime.getURL("a.html")] });',
    'chrome.tabs.create({ url: serverLinkOrNull(link, origin) });',
    'chrome.tabs.create({ url: safeServerLink(link) });',
    'const safeLink = (link) => serverLinkOrNull(link, origin);\nconst url = safeLink(info.link);\nif (url) void chrome.tabs.create({ url });',
    'const extUrl = (path) => chrome.runtime.getURL(path);\nawait chrome.tabs.create({ url: extUrl(path) });',
    'function extUrl(path) { return chrome.runtime.getURL(path); }\nawait chrome.tabs.create({ url: extUrl(path) });',
    'const url = chrome.runtime.getURL(PATHS.review);\nconst props = { url, active: true };\nprops.index = 2;\nawait chrome.tabs.create(props);',
    'const url = serverLinkOrNull(l, o) ?? chrome.runtime.getURL("a.html");\nchrome.tabs.create({ url });',
    'await chrome.tabs.update(tabId, { active: true });',
    'await chrome.tabs.update(tabId, { url: chrome.runtime.getURL("a.html") });',
    'await chrome.windows.update(windowId, { focused: true });',
    'await chrome.tabs.create({});',
    'const url = new URL(location.href); url.searchParams.delete("a");\nfunction go() { const url = safeServerLink(x); chrome.tabs.create({ url }); }',
    'chrome.tabs.onUpdated.addListener(f); const tabs = await chrome.tabs.query({});',
  ]) {
    assert.deepEqual(messages(code, 'src/sw/a.js'), [], code);
  }
});

test('18.22 scripting calls need a literal world: no variable, spread, computed key or MAIN', () => {
  const run = (/** @type {string} */ body) => `chrome.scripting.executeScript(${body});`;
  for (const code of [
    'const w = "MA" + "IN"; chrome.scripting.executeScript({ target: { tabId: 1 }, world: w, func: () => 0 });',
    run('{ target, world: "MA" + "IN", func }'),
    run('{ target, world: `MAIN`, func }'),
    run('{ target, world, func }'),
    run('{ target, ...options }'),
    run('{ target, ["wor" + "ld"]: "MAIN", func }'),
    run('options'),
    run('buildInjection()'),
    'const opts = { target, world: w };\nchrome.scripting.executeScript(opts);',
    'const opts = { target, files };\nopts.world = w;\nchrome.scripting.executeScript(opts);',
    'const opts = { target, files };\nopts[k] = "MAIN";\nchrome.scripting.executeScript(opts);',
    'chrome.scripting.registerContentScripts([{ id: "a", js, world: w }]);',
    'chrome.scripting.registerContentScripts([{ id: "a", js }, { id: "b", js, world: w }]);',
    'const scripts = [{ id: "a", js }];\nscripts.push({ id: "b", js, world: "MAIN" });\nchrome.scripting.registerContentScripts(scripts);',
    'chrome.scripting.updateContentScripts([{ id: "a", world: w }]);',
    'const run = chrome.scripting.executeScript; run({ target, world: w });',
    'chrome.scripting.executeScript.call(chrome.scripting, { target, world: w });',
    'Reflect.apply(chrome.scripting.executeScript, chrome.scripting, [{ target, world: w }]);',
    'chrome.scripting["executeScript"]({ target, world: w });',
  ]) {
    assert.ok(flagged(code, 'src/sw/a.js'), `should forbid ${code}`);
  }
  for (const code of [
    run('{ target: { tabId, frameIds: [0] }, files: [PATHS.hostScript] }'),
    run("{ target, files, world: 'ISOLATED' }"),
    'const opts = { target, files, world: "ISOLATED" };\nchrome.scripting.executeScript(opts);',
    'chrome.scripting.registerContentScripts([{ id: "a", js: ["a.js"], matches: ["<all_urls>"] }]);',
    'await chrome.scripting.unregisterContentScripts({ ids: ["a"] });',
  ]) {
    assert.deepEqual(messages(code, 'src/sw/a.js'), [], code);
  }
  assert.ok(flagged("chrome.scripting.executeScript({ world: 'MAIN' })", 'src/sw/a.js'));
});

test('18.22 chrome.downloads.download needs a blob URL variable, an unrelated createObjectURL is not enough', () => {
  for (const code of [
    'const keep = URL.createObjectURL(blob);\nawait chrome.downloads.download({ url: u + data });',
    'const keep = URL.createObjectURL(blob);\nawait chrome.downloads.download({ url: "https://x.example/a" });',
    'const keep = URL.createObjectURL(blob);\nconst url = base + path;\nawait chrome.downloads.download({ url });',
    'const keep = URL.createObjectURL(blob);\nconst d = chrome.downloads; await d.download({ url: u });',
    'const keep = URL.createObjectURL(blob);\nconst dl = chrome.downloads.download; await dl({ url: u });',
    'const keep = URL.createObjectURL(blob);\nawait chrome.downloads.download({ ...options });',
  ]) {
    assert.ok(flagged(code, 'src/review/a.js'), `should forbid ${code}`);
  }
  for (const code of [
    'const url = URL.createObjectURL(blob);\nawait chrome.downloads.download({ url, filename: name });',
    'await chrome.downloads.download({ url: URL.createObjectURL(blob) });',
  ]) {
    assert.deepEqual(messages(code, 'src/library/a.js'), [], code);
  }
});

test('18.22 page scripts load no URL that did not come from the extension, and nothing makes an Image', () => {
  for (const code of ['const i = new Image(); i.src = u + data;', 'new Audio(u).play();', 'new Image(1, 1);']) {
    assertOnlyIn(code, { ok: [], bad: ['src/page/a.js', 'src/review/a.js', 'src/sw/a.js'] });
  }
  for (const code of [
    'const el = document.createElement("img"); el.src = u + data;',
    'iframe.src = remoteUrl;',
    'link.href = u;',
    'el.setAttribute("src", u + data);',
    'el.setAttribute("srcset", u);',
  ]) {
    assert.ok(flagged(code, 'src/page/a.js'), `should forbid ${code} in a page script`);
  }
  for (const code of [
    'iframe.src = chrome.runtime.getURL(FRAME_PATHS[kind]);',
    'el.setAttribute("src", chrome.runtime.getURL("a.png"));',
    'el.setAttribute("data-state", paused ? "paused" : "recording");',
    'el.setAttribute(key, String(value));',
    'if (a.src === b.src) return;',
  ]) {
    assert.deepEqual(messages(code, 'src/page/a.js'), [], code);
  }
  // Extension pages are under the CSP (img-src 'self' blob: data:), so the .src rule is for page scripts.
  assert.deepEqual(messages('video.src = o.src;', 'src/review/a.js'), []);
});
