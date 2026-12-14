// @ts-check
/**
 * Screenshots of the setup page (first time, connected, connected to an older server) and of the
 * popup's server note, light and dark, into design/screens/ux/. Run: node e2e/ux-setup-screens.mjs
 * A script, not a spec: a person looks at the pictures.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchExtensionContext } from './fixtures.js';
import { buildB4Extension, seedLocal, stubExtensionApis } from './popup-support.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../design/screens/ux');
await fs.mkdir(OUT, { recursive: true });
const dir = await buildB4Extension();
const { context } = await launchExtensionContext({ extensionDir: dir });
let [worker] = context.serviceWorkers();
worker ??= await context.waitForEvent('serviceworker');
const id = new URL(worker.url()).host;

const SERVER = { server: { origin: 'https://shuttle.acme.workers.dev', connectedAt: 1 } };
const FINE = { serverStatus: { ok: true, code: null, usage: { bytes: 1_200_000_000, videos: 3, capBytes: 9e9, maxVideoBytes: 4e9 }, checkedAt: 1 } };
const OLD = { serverStatus: { ok: false, code: 'E_SERVER_VERSION', usage: null, checkedAt: 1 } };
const BIG = { width: 900, height: 1250 };
const shots = [
  { name: 'setup-first-time', file: 'src/setup/setup.html', size: BIG, seed: {} },
  { name: 'setup-connected', file: 'src/setup/setup.html', size: BIG, seed: { ...SERVER, ...FINE } },
  { name: 'setup-connected-old-server', file: 'src/setup/setup.html', size: BIG, seed: { ...SERVER, ...OLD } },
  { name: 'popup-server-update-note', file: 'src/popup/popup.html', size: { width: 360, height: 760 }, seed: { ...SERVER, ...OLD, settings: { version: 1, allSitesAsked: true } } },
];
const filter = process.argv[2] ?? '';
for (const shot of shots) {
  if (!shot.name.includes(filter)) continue;
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    const p = await context.newPage();
    await p.emulateMedia({ colorScheme: scheme });
    await p.setViewportSize(shot.size);
    await worker.evaluate(() => chrome.storage.local.clear());
    await seedLocal(context, shot.seed);
    await stubExtensionApis(p, { mic: 'granted', camera: 'granted' });
    await p.goto(`chrome-extension://${id}/${shot.file}`);
    await p.waitForTimeout(900);
    await p.screenshot({ path: path.join(OUT, `${shot.name}-${scheme}.png`) });
    await p.close();
  }
}
await context.close();
await fs.rm(dir, { recursive: true, force: true });
console.log('done');
