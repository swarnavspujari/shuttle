// @ts-check
/** test/node-host.js serves the Worker on node:http (contracts 17.2). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './node-host.js';

test('startTestServer serves /api/health, owner API, multipart and the viewer; setOffline refuses connections', async () => {
  const s = await startTestServer({ port: 0 });
  try {
    let res = await fetch(`${s.origin}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { name: 'shuttle', version: '0.1.0', apiVersion: 1 });
    const auth = { Authorization: `Bearer ${s.ownerKey}` };
    const id = 'v_' + 'N'.repeat(22);
    res = await fetch(`${s.origin}/api/videos`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, title: 'Host test', kind: 'video', media: { mimeType: 'video/mp4' } }),
    });
    assert.equal(res.status, 201);
    const { video, upload } = await res.json();
    const data = new Uint8Array(1000).fill(7);
    res = await fetch(`${s.origin}/api/videos/${id}/uploads/${upload.uploadId}/parts/1`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/octet-stream' },
      body: data,
    });
    assert.equal(res.status, 200);
    const { etag } = await res.json();
    res = await fetch(`${s.origin}/api/videos/${id}/uploads/${upload.uploadId}/complete`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts: [{ partNumber: 1, etag }], durationMs: 1000, width: 2, height: 2, bytes: 1000, final: false }),
    });
    assert.equal(res.status, 200);
    res = await fetch(`${s.origin}/v/${video.slug}/media`, { headers: { Range: 'bytes=-10' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Content-Range'), 'bytes 990-999/1000');
    assert.equal((await res.arrayBuffer()).byteLength, 10);
    assert.ok(s.requests.some((r) => r.path === '/api/health'));
    assert.ok(s.requests.every((r) => !r.path.includes('shk_')));

    await s.setOffline(true);
    await assert.rejects(fetch(`${s.origin}/api/health`));
    await s.setOffline(false);
    assert.equal((await fetch(`${s.origin}/api/health`)).status, 200);
  } finally {
    await s.stop();
  }
});
