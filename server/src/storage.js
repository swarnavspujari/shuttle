// @ts-check
/**
 * R2 key layout (contracts 12). Keys are built only from validated ids and allowlisted names;
 * no user text ever goes into a key.
 */
/** @typedef {import('./types.js').R2Bucket} R2Bucket */

/** @param {string} videoId */
export const videoPrefix = (videoId) => `videos/${videoId}/`;

/** @param {string} videoId @param {string} uploadId @param {string} mimeType */
export const mediaKey = (videoId, uploadId, mimeType) =>
  `videos/${videoId}/media/${uploadId}.${mimeType === 'video/webm' ? 'webm' : 'mp4'}`;

/** @param {string} videoId @param {string} name an allowlisted file name (validate.fileRule) */
export const fileKey = (videoId, name) => `videos/${videoId}/files/${name}`;

/** @param {string} videoId @param {number} n */
export const rawSegmentKey = (videoId, n) => `videos/${videoId}/transcript-raw/${n}.json`;

/**
 * Deletes every object under `videos/{videoId}/` (paged list, deletes of up to 1000 keys).
 * @param {R2Bucket} bucket
 * @param {string} videoId
 */
export async function deleteVideoObjects(bucket, videoId) {
  const prefix = videoPrefix(videoId);
  // List from the start again after each delete, so no cursor can go stale.
  for (let round = 0; round < 1000; round++) {
    const page = await bucket.list({ prefix, limit: 1000 });
    const keys = page.objects.map((o) => o.key).filter((k) => k.startsWith(prefix));
    if (keys.length === 0) break;
    await bucket.delete(keys);
  }
}
