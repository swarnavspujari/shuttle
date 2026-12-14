// @ts-check
/**
 * Takes the B4 screenshots into design/screens/b4/ (popup, setup, options, welcome; light and
 * dark; device scale factor 1). Run: node e2e/b4-screens.mjs [name-filter]
 * It is a script, not a spec: nothing asserts here, a person looks at the pictures.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchExtensionContext } from './fixtures.js';
import { buildB4Extension, OWNER_KEY, routeServer, stubExtensionApis, seedLocal } from './popup-support.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../design/screens/b4');
const filter = process.argv[2] ?? '';
await fs.mkdir(OUT, { recursive: true });

const dir = await buildB4Extension();
const { context } = await launchExtensionContext({
  extensionDir: dir,
  extraArgs: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
let [worker] = context.serviceWorkers();
worker ??= await context.waitForEvent('serviceworker');
const id = new URL(worker.url()).host;

const SERVER = { server: { origin: 'https://shuttle.acme.workers.dev', connectedAt: 1 } };
const now = Date.now();
const REC = {
  sessionId: 's', videoId: 'v', kind: 'video', source: 'tab', state: 'recording', tabId: 7, windowId: 1,
  startedAt: now - 134_000, activeMs: 134_000, clockAt: now, limitMs: 7_200_000, micOn: true, micMuted: false,
  cameraOn: true, cameraHidden: false, captureSteps: true, stepCount: 6, server: 'sending', link: null,
  stopReason: null, warning: null,
};

/** @typedef {{ name: string, file: string, stub?: any, seed?: Record<string, any>, size?: {width:number,height:number}, root?: string, act?: (p: import('@playwright/test').Page) => Promise<void>, server?: import('./popup-support.js').ServerPlan }} Shot */
/** @type {(name: string, stub?: any, seed?: Record<string, any>, act?: Shot['act']) => Shot} */
const popup = (name, stub = {}, seed = {}, act) => ({ name: `popup-${name}`, file: 'src/popup/popup.html', stub, seed, size: { width: 360, height: 700 }, root: '.pop', act });
/** @type {(name: string, file: string, size: {width:number,height:number}, seed?: Record<string, any>, stub?: any, act?: Shot['act']) => Shot} */
const page = (name, file, size, seed = {}, stub = {}, act) => ({ name, file, size, seed, stub, act, root: 'body' });

/** @type {Shot[]} */
const shots = [
  popup('first-run', { mic: 'prompt', camera: 'prompt' }),
  popup('ready', { mic: 'granted', camera: 'granted' }, SERVER),
  popup('ready-no-server', { mic: 'granted', camera: 'granted' }),
  popup('steps-on', { mic: 'granted', camera: 'granted' }, { ...SERVER, settings: { version: 1, captureSteps: true, allSitesAsked: true } }),
  popup('screen', { mic: 'granted', camera: 'granted' }, { ...SERVER, settings: { version: 1, source: 'screen', captureSteps: true } }),
  popup('camera-only', { mic: 'granted', camera: 'granted' }, { ...SERVER, settings: { version: 1, source: 'camera' } }),
  popup('no-mic', { mic: 'denied', camera: 'granted' }, SERVER),
  popup('restricted', { mic: 'granted', camera: 'granted', tab: { url: 'chrome://settings/' } }, SERVER),
  popup('notices', { mic: 'granted', camera: 'granted' }, { ...SERVER, serverStatus: { ok: false, code: 'E_SERVER_AUTH', usage: null, checkedAt: 1 }, settings: { version: 1, allSitesAsked: true } }),
  popup('ask', { mic: 'granted', camera: 'granted' }, SERVER, async (p) => { await p.locator('#pop-record').click(); }),
  popup('recording', { mic: 'granted', camera: 'granted', rec: REC }, SERVER),
  popup('paused', { mic: 'granted', camera: 'granted', rec: { ...REC, state: 'paused', server: 'offline' } }, SERVER),
  popup('steps-only', { mic: 'granted', camera: 'granted', rec: { ...REC, kind: 'steps', source: null, state: 'recording', stepCount: 4 } }, SERVER),
];

shots.push(
  page('setup-empty', 'src/setup/setup.html', { width: 900, height: 900 }),
  page('setup-checking', 'src/setup/setup.html', { width: 900, height: 900 }, {}, {}, async (p) => {
    await p.fill('#setup-address', 'https://shuttle.acme.workers.dev');
    await p.fill('#setup-key', OWNER_KEY);
    await p.click('button[type=submit]');
  }),
  page('setup-connected', 'src/setup/setup.html', { width: 900, height: 900 }, {}, {}, async (p) => {
    await p.fill('#setup-address', 'https://shuttle.acme.workers.dev');
    await p.fill('#setup-key', OWNER_KEY);
    await p.click('button[type=submit]');
    await p.waitForSelector('.setup-ok');
  }),
  page('setup-wrong-key', 'src/setup/setup.html', { width: 900, height: 900 }, {}, {}, async (p) => {
    await p.fill('#setup-address', 'https://shuttle.acme.workers.dev');
    await p.fill('#setup-key', OWNER_KEY);
    await p.click('button[type=submit]');
    await p.waitForSelector('#setup-key-error:not([hidden])');
  }),
);

shots.push(
  page('options', 'src/options/options.html', { width: 900, height: 1500 }, { server: { origin: 'https://shuttle.acme.workers.dev', connectedAt: 1 }, settings: { version: 1, hideWords: ['salary', 'account number'], linkExpiry: '7d' } }),
  page('welcome', 'src/welcome/welcome.html', { width: 900, height: 700 }, {}, { mic: 'prompt', camera: 'prompt' }),
  page('welcome-allowed', 'src/welcome/welcome.html', { width: 900, height: 700 }, {}, { mic: 'prompt', camera: 'prompt' }, async (p) => { await p.click('#allow'); await p.waitForSelector('.wel-live'); await p.waitForTimeout(800); }),
  page('welcome-blocked', 'src/welcome/welcome.html', { width: 900, height: 700 }, {}, { mic: 'denied', camera: 'denied' }),
);

/** What the pretend server does in the setup screens. */
const SERVER_PLANS = { 'setup-checking': { delayMs: 8000 }, 'setup-connected': {}, 'setup-wrong-key': { code: /** @type {const} */ ('E_SERVER_AUTH') } };
for (const [name, plan] of Object.entries(SERVER_PLANS)) {
  const shot = shots.find((s) => s.name === name);
  if (shot) shot.server = plan;
}

const schemes = /** @type {const} */ (['light', 'dark']);
for (const shot of shots) {
  if (!shot.name.includes(filter)) continue;
  for (const scheme of schemes) {
    const p = await context.newPage();
    await p.emulateMedia({ colorScheme: scheme });
    await p.setViewportSize(shot.size ?? { width: 1100, height: 800 });
    await seedLocal(context, { settings: undefined, server: undefined, serverStatus: undefined });
    await worker.evaluate(() => chrome.storage.local.clear());
    await seedLocal(context, shot.seed ?? {});
    if (shot.server) await routeServer(context, shot.server);
    await stubExtensionApis(p, shot.stub ?? {});
    await p.goto(`chrome-extension://${id}/${shot.file}`);
    await p.waitForTimeout(900);
    await shot.act?.(p);
    await p.waitForTimeout(250);
    const target = shot.root === 'body' ? p.locator('body') : p.locator(shot.root ?? 'body');
    await target.screenshot({ path: path.join(OUT, `${shot.name}-${scheme}.png`) });
    await p.close();
  }
}
await context.close();
await fs.rm(dir, { recursive: true, force: true });
console.log('done');
