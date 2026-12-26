// @ts-check
/**
 * Runs the Worker's `handle()` on node:http with in-memory fakes (contracts 17.2), for the
 * extension's e2e tests and for viewer tests in a real browser.
 *
 *   const s = await startTestServer({ port: 0 });  // s.origin, s.ownerKey, s.stop()
 *   node test/node-host.js [port]                   // serves until stopped, prints address and key
 *
 * Plain HTTP on the loopback address only: browsers treat it as a secure context.
 */
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { handle } from '../src/index.js';
import { makeEnv } from './helpers.js';

/**
 * @param {{ port?: number, host?: string, minPartSize?: number }} [o]
 */
export async function startTestServer({ port = 0, host = '127.0.0.1', minPartSize } = {}) {
  const { env } = makeEnv({ minPartSize });
  /** @type {{ method: string, path: string, headers: Record<string, string> }[]} */
  const requests = [];
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  let offline = false;
  /** @type {RegExp|null} */
  let broken = null;
  /** @type {{ path: RegExp, open: Promise<void>, release: () => void }|null} */
  let held = null;
  let boundPort = port;
  const scheme = 'http';

  const server = createServer(async (req, res) => {
    try {
      const url = `${scheme}://${req.headers.host || `${host}:${boundPort}`}${req.url}`;
      /** @type {Record<string, string>} */
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k] = v;
      if (!headers['cf-connecting-ip']) headers['cf-connecting-ip'] = req.socket.remoteAddress || '127.0.0.1';
      requests.push({ method: req.method || 'GET', path: req.url || '/', headers });
      if (broken?.test(req.url || '/')) {
        req.socket.destroy();
        return;
      }
      if (held?.path.test(`${req.method} ${req.url}`)) await held.open;
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      /** @type {RequestInit & { duplex?: string }} */
      const init = { method: req.method, headers };
      if (hasBody) {
        init.body = /** @type {any} */ (
          new ReadableStream({
            start(controller) {
              req.on('data', (c) => controller.enqueue(new Uint8Array(c)));
              req.on('end', () => controller.close());
              req.on('error', (e) => controller.error(e));
            },
          })
        );
        init.duplex = 'half';
      }
      const response = await handle(new Request(url, init), /** @type {any} */ (env), {
        waitUntil() {},
      });
      /** @type {Record<string, string|string[]>} */
      const out = {};
      response.headers.forEach((v, k) => {
        out[k] = v;
      });
      const cookie = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
      if (cookie.length) out['set-cookie'] = cookie;
      res.writeHead(response.status, out);
      if (response.body && req.method !== 'HEAD') {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(value)) await new Promise((r) => res.once('drain', r));
        }
      }
      res.end();
    } catch (e) {
      console.error('node-host error', e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.on('connection', (s) => {
    if (offline) {
      s.destroy();
      return;
    }
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });

  /** @param {number} p */
  const listen = (p) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(p, host, () => {
        server.off('error', reject);
        resolve(undefined);
      });
    });
  await listen(port);
  boundPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const origin = `${scheme}://${host}:${boundPort}`;

  return {
    origin,
    ownerKey: env.OWNER_KEY,
    env,
    r2: env.BUCKET,
    db: env.DB,
    requests,
    /** Closes every socket and refuses connections while on. @param {boolean} b */
    async setOffline(b) {
      offline = b;
      if (b) {
        for (const s of sockets) s.destroy();
        sockets.clear();
        await new Promise((r) => server.close(() => r(undefined)));
      } else if (!server.listening) {
        await listen(boundPort);
      }
    },
    /** Drops the connection of every request whose path matches (null: none). @param {RegExp|null} path */
    setBroken(path) {
      broken = path;
    },
    /**
     * Leaves every request whose "METHOD /path" matches without an answer until the returned function is called.
     * @param {RegExp} path
     * @returns {() => void}
     */
    hold(path) {
      let release = () => {};
      const open = /** @type {Promise<void>} */ (new Promise((resolve) => (release = () => resolve(undefined))));
      held = { path, open, release };
      return () => {
        held = null;
        release();
      };
    },
    /** @param {boolean} b */
    setAiLimit(b) {
      env.AI.setLimit(b);
    },
    async stop() {
      for (const s of sockets) s.destroy();
      if (server.listening) await new Promise((r) => server.close(() => r(undefined)));
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2] || process.env.PORT || 8787);
  const s = await startTestServer({ port });
  console.log(`Shuttle test server: ${s.origin}`);
  console.log(`Owner key:          ${s.ownerKey}`);
}
