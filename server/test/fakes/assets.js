// @ts-check
/** FakeAssets: the static assets binding, serving server/public from disk. */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const PUBLIC = fileURLToPath(new URL('../../public/', import.meta.url));

export class FakeAssets {
  /** @param {Request} request */
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (!/^\/assets\/v1\/[a-z0-9/.-]+$/.test(path) || path.includes('..')) return new Response(null, { status: 404 });
    try {
      return new Response(await readFile(PUBLIC + path.slice(1)), { status: 200 });
    } catch {
      return new Response(null, { status: 404 });
    }
  }
}
