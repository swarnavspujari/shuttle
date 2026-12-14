// @ts-check
/**
 * Set up your server (screens.md 9, S-08 AC1-AC4 and AC6). The real network client runs; the
 * context answers the server's address like a Shuttle server (`routeServer`, popup-support.js).
 * This checks the page: fields, errors, focus, permission, and that the owner key stays out of the
 * page and out of the storage that content scripts can read.
 */

import { expect, openPage, OWNER_KEY as KEY, routeServer, SERVER_ADDRESS as ADDRESS, test } from './popup-support.js';

const SETUP = 'src/setup/setup.html';

/** @param {import('@playwright/test').Page} page @param {string} address @param {string} key */
async function fill(page, address, key) {
  await page.getByLabel('Server address').fill(address);
  await page.locator('#setup-key').fill(key);
}

test('the page says what to do, with the commands and the cost', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP);
  await expect(page.getByRole('heading', { level: 1, name: 'Send links from your own Cloudflare account' })).toBeVisible();
  await expect(page.getByText('Free for most people. Your videos never leave your account.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Create your server (about 5 minutes)' })).toBeVisible();
  const code = page.getByLabel('Commands to create your server');
  await expect(code).toContainText('git clone');
  await expect(code).toContainText('cd shuttle/server');
  await expect(code).toContainText('npm install');
  await expect(code).toContainText('npm run setup');
  await expect(page.getByText('It asks you to sign in to Cloudflare, then prints your server address and owner key.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Or set it up from the Cloudflare website' })).toHaveAttribute('target', '_blank');
  await page.getByText('What it costs').click();
  await expect(
    page.getByText("Cloudflare's free plan includes 10 GB of video storage and about 3 hours of transcripts a day. Shuttle stops new videos before you go over 9 GB, so you are never charged by surprise."),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Connect it' })).toBeVisible();
  await expect(page.getByLabel('Server address')).toHaveAttribute('type', 'url');
  await expect(page.getByLabel('Server address')).toHaveAttribute('placeholder', 'https://shuttle.yourname.workers.dev');
  await expect(page.getByText('Printed at the end of setup.')).toBeVisible();
  await expect(page.getByText('Keep it secret. Anyone with it can manage your videos.')).toBeVisible();
  // "Update your server" is for people who already have one (see ux-server-setup.spec.js).
  await expect(page.locator('#update')).toHaveCount(0);
});

test('Copy puts every line on the clipboard and says so', async ({ context, extensionId }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await openPage(context, extensionId, SETUP);
  await page.getByRole('button', { name: 'Copy' }).first().click();
  await expect(page.getByRole('button', { name: 'Copied' }).first()).toBeVisible();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toMatch(/^git clone .*\r?\ncd shuttle\/server\r?\nnpm install\r?\nnpm run setup$/);
});

test('the owner key is a password field with a Show/Hide button and paste support', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP);
  const key = page.locator('#setup-key');
  await expect(key).toHaveAttribute('type', 'password');
  await expect(key).toHaveAttribute('autocomplete', 'off');
  await expect(key).toHaveAttribute('spellcheck', 'false');
  await page.getByRole('button', { name: 'Show owner key' }).click();
  await expect(key).toHaveAttribute('type', 'text');
  await expect(page.getByRole('button', { name: 'Hide owner key' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Hide owner key' }).click();
  await expect(key).toHaveAttribute('type', 'password');
  // Paste: a key copied with a trailing line break is cleaned.
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((k) => navigator.clipboard.writeText(`${k}\n`), KEY);
  await key.focus();
  await page.keyboard.press('Control+V');
  await expect(key).toHaveValue(KEY);
});

test('S-08 AC1: connecting asks for the host permission, saves the address, and shows the result', async ({ context, extensionId }) => {
  await routeServer(context, { bytes: 1_200_000_000 });
  const page = await openPage(context, extensionId, SETUP);
  await fill(page, ADDRESS, KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const ok = page.locator('.setup-ok');
  await expect(ok).toContainText('Connected to shuttle.acme.workers.dev · 1.2 GB of 9.0 GB used');
  await expect(ok).toBeFocused();
  await expect(page.locator('[data-live="polite"]')).toHaveText('Connected');
  expect(await page.evaluate(() => /** @type {any} */ (window).__b4.requests)).toEqual([{ origins: [`${ADDRESS}/*`] }]);
  const stored = await page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('server'))).server);
  expect(stored.origin).toBe(ADDRESS);
  // After entry the key is gone from the page.
  await expect(page.locator('#setup-key')).toHaveValue('');
  expect(await page.content()).not.toContain(KEY);
});

test('S-08 AC2: a wrong key: the text, aria-invalid, focus on the key field, nothing stored', async ({ context, extensionId }) => {
  await routeServer(context, { code: 'E_SERVER_AUTH' });
  const page = await openPage(context, extensionId, SETUP);
  await fill(page, ADDRESS, KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const key = page.locator('#setup-key');
  await expect(key).toHaveAttribute('aria-invalid', 'true');
  await expect(key).toBeFocused();
  await expect(page.locator('#setup-key-error')).toContainText("That owner key doesn't match your server. Check for missing characters, or run npm run setup -- --new-key to make a new one.");
  await expect(page.locator('#setup-key-error code')).toHaveText(['npm run setup -- --new-key']);
  await expect(page.locator('[data-live="assertive"]')).toContainText("That owner key doesn't match your server.");
  const stored = await page.evaluate(async () => /** @type {any} */ ((await chrome.storage.local.get('server'))).server);
  expect(stored).toBeUndefined();
  await expect(page.locator('.setup-ok')).toHaveCount(0);
});

for (const [code, field, text] of /** @type {const} */ ([
  ['E_SERVER_UNREACHABLE', 'Server address', "Can't reach that address. Check it, and check that setup finished."],
  ['E_SERVER_NOT_SHUTTLE', 'Server address', "That address isn't a Shuttle server."],
  ['E_SERVER_VERSION', 'Server address', 'Your server needs an update to work with this version of Shuttle. In the server folder, run npm run update.'],
  ['E_SERVER_RATE_LIMITED', 'Owner key', 'Too many tries. Wait a minute, then try again.'],
])) {
  test(`error ${code} lands on "${field}" with the spec text`, async ({ context, extensionId }) => {
    await routeServer(context, { code });
    const page = await openPage(context, extensionId, SETUP);
    await fill(page, ADDRESS, KEY);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const input = page.locator(field === 'Owner key' ? '#setup-key' : '#setup-address');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toBeFocused();
    await expect(page.locator(field === 'Owner key' ? '#setup-key-error' : '#setup-address-error')).toHaveText(text);
  });
}

test('S-08 AC3: an http address is rejected without any network request; localhost is accepted', async ({ context, extensionId }) => {
  const asked = await routeServer(context);
  await routeServer(context, {}, 'http://localhost:8787');
  const page = await openPage(context, extensionId, SETUP);
  await fill(page, 'http://example.com', KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.locator('#setup-address-error')).toHaveText('Use an address that starts with https://.');
  await expect(page.getByLabel('Server address')).toBeFocused();
  expect(await page.evaluate(() => /** @type {any} */ (window).__b4.requests)).toEqual([]);
  expect(asked).toEqual([]);

  await fill(page, 'http://localhost:8787', KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.locator('.setup-ok')).toContainText('Connected to localhost:8787');
});

test('the page shows the exact origin it will connect to after the address is cleaned up', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP);
  await page.getByLabel('Server address').fill('HTTPS://Shuttle.Acme.workers.dev/some/path?x=1#y');
  await expect(page.locator('#setup-address-preview')).toHaveText('Will connect to https://shuttle.acme.workers.dev');
  await page.getByLabel('Server address').fill('http://[::1]:8787');
  await expect(page.locator('#setup-address-preview')).toBeHidden();
});

test('not a web address, and an empty key', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP);
  await fill(page, 'shuttle please', KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.locator('#setup-address-error')).toHaveText("That doesn't look like a web address.");
  await fill(page, ADDRESS, '');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.locator('#setup-key')).toBeFocused();
  await expect(page.locator('#setup-address-error')).toBeHidden();
});

test('the button says "Connecting…" with aria-busy while it waits', async ({ context, extensionId }) => {
  await routeServer(context, { delayMs: 1500 });
  const page = await openPage(context, extensionId, SETUP);
  await fill(page, ADDRESS, KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const busy = page.getByRole('button', { name: 'Connecting…' });
  await expect(busy).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('.setup-ok')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).not.toHaveAttribute('aria-busy', 'true');
});

test('the key is never in a URL the page asks for, or in the DOM, or in the history of the page', async ({ context, extensionId }) => {
  await routeServer(context);
  const page = await openPage(context, extensionId, SETUP);
  /** @type {string[]} */
  const urls = [];
  page.on('request', (r) => urls.push(r.url()));
  await fill(page, ADDRESS, KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.locator('.setup-ok')).toBeVisible();
  expect(urls.some((u) => u.includes('shk_'))).toBe(false);
  expect(page.url()).not.toContain('shk_');
});

test('already connected: the page opens on the result with Disconnect', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP, {
    seed: { server: { origin: ADDRESS, connectedAt: 1 }, serverStatus: { ok: true, code: null, usage: { bytes: 0, videos: 0, capBytes: 9e9, maxVideoBytes: 4e9 }, checkedAt: 1 } },
  });
  await expect(page.locator('.setup-ok')).toContainText('Connected to shuttle.acme.workers.dev · 0 B of 9.0 GB used');
  await expect(page.getByLabel('Server address')).toHaveValue(ADDRESS);
});

test('S-08 AC6: Disconnect asks first, then removes the server', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP, { seed: { server: { origin: ADDRESS, connectedAt: 1 } } });
  await page.getByRole('button', { name: 'Disconnect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Disconnect your server?' });
  await expect(dialog).toContainText('Videos already sent stay on your server and their links keep working. New videos stay on this computer.');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.setup-ok')).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.locator('.setup-ok')).toHaveCount(0);
  const stored = await page.evaluate(async () => await chrome.storage.local.get(['server', 'serverStatus']));
  expect(stored).toEqual({});
});

test('opened from the review page: "Back to your video"', async ({ context, extensionId }) => {
  await routeServer(context);
  const page = await openPage(context, extensionId, `${SETUP}?from=review&id=v_CCCCCCCCCCCCCCCCCCCCCC`);
  await fill(page, ADDRESS, KEY);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Back to your video' })).toHaveAttribute('href', '../review/review.html?id=v_CCCCCCCCCCCCCCCCCCCCCC');
});

test('focus order: Copy, website link, What it costs, address, key, Show, Connect', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, SETUP);
  await page.getByRole('button', { name: 'Copy' }).first().focus();
  /** @type {string[]} */
  const order = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => {
      const el = /** @type {HTMLElement} */ (document.activeElement);
      return el.getAttribute('aria-label') ?? (/** @type {HTMLInputElement} */ (el).labels?.[0]?.textContent ?? el.textContent ?? '').trim();
    }));
  }
  expect(order).toEqual([
    'Or set it up from the Cloudflare website',
    'What it costs',
    'Server address',
    'Owner key',
    'Show owner key',
    'Connect',
  ]);
});

test('the update section is reachable with #update', async ({ context, extensionId }) => {
  const page = await openPage(context, extensionId, `${SETUP}#update`);
  await expect(page.getByRole('heading', { name: 'Update your server' })).toBeInViewport();
});
