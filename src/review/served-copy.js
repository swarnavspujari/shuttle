// @ts-check
/**
 * Trimming a video that already has a link (T-15). The server's copy was streamed while
 * recording, so until the trimmed file replaces it the link would still play the parts the edit
 * removes. At the first trim or cut the link is hidden at once: an upload opened with
 * `hidePrevious` turns it to "almost ready" (contracts 10.5, 10.7). Undoing every edit shows the
 * copy again. The offscreen `send-final` replaces the copy and keeps it hidden until then;
 * `remote.hide` tells it which final file may replace the copy (types.js `VideoRecord.remote`).
 *
 * The page's modules come in as arguments (no imports), so this runs in unit tests too.
 */

/** @typedef {import('../shared/types.js').VideoRecord} VideoRecord */
/** @typedef {import('../shared/types.js').Edits} Edits */

/**
 * @typedef {Object} ServedCopyApi The server calls this needs (src/net client).
 * @property {(id: string) => Promise<{ status: string, mediaRemovedAt?: string|null }>} getVideo
 * @property {(id: string, o: { mimeType: 'video/mp4'|'video/webm', hidePrevious: boolean }) => Promise<{ uploadId: string }>} startUpload
 * @property {(id: string, uploadId: string) => Promise<void>} abortUpload
 */

/**
 * @typedef {'hidden'|'notice'|'removed'|'shown'|'none'} ServedCopyResult `notice`: hidden now, and
 *   the page says once (per video) that people who opened the link before may have seen it all.
 *   `removed`: the server removed the video file (retention rule, contracts 10.8): nothing is
 *   hidden or sent, and the page says once (per video) that the edits stay on this computer.
 */

/**
 * @param {{
 *   videoId: string,
 *   db: { getVideo: (id: string) => Promise<VideoRecord|null>,
 *     updateVideo: (id: string, fn: (rec: VideoRecord) => VideoRecord) => Promise<VideoRecord> },
 *   getApi: () => Promise<ServedCopyApi|null>,
 *   hasChanges: (e: Edits) => boolean,
 * }} o
 * @returns {{ update: (e: Edits) => Promise<ServedCopyResult> }} Call `update` with the edits on
 *   every change (before they are saved); calls run one after another.
 */
export function createServedCopy(o) {
  const { videoId } = o;
  // Learned from the server: a removed video stays removed, so later edits ask nothing more of it.
  let removed = false;

  /** @param {(hide: NonNullable<VideoRecord['remote']>['hide']) => NonNullable<VideoRecord['remote']>['hide']} fn */
  const setHide = (fn) =>
    o.db.updateVideo(videoId, (r) => ({ ...r, remote: r.remote ? { ...r.remote, hide: fn(r.remote.hide ?? null) } : null }));

  /** @param {Edits} e @returns {Promise<ServedCopyResult>} */
  const step = async (e) => {
    const rec = await o.db.getVideo(videoId);
    const remote = rec?.remote;
    if (!rec || !remote || rec.kind !== 'video') return 'none';
    const hide = remote.hide ?? null;

    if (o.hasChanges(e)) {
      if (hide || removed) return 'none';
      // Written before any request: from now on the offscreen document sends no file made before
      // this edit, and opens the hiding upload itself if this page cannot.
      const minVersion = rec.editsVersion + 1;
      await setHide(() => ({ uploadId: null, minVersion }));
      const api = await o.getApi();
      const info = api ? await api.getVideo(videoId).catch(() => null) : null;
      if (info?.mediaRemovedAt) {
        // The rule deleted the file: a hiding upload would put a file back that the next run of the
        // rule deletes again. Nothing is hidden, and `send-final` sends nothing.
        removed = true;
        await setHide(() => null);
        if (rec.removedNoticeShown) return 'none';
        await o.db.updateVideo(videoId, (r) => ({ ...r, removedNoticeShown: true }));
        return 'removed';
      }
      // `processing`: an upload that hides the copy is already open; `recording`: no copy yet.
      if (api && info?.status === 'ready') {
        // Never completed: the final file replaces it, so it has the final file's container
        // (finalContainer in src/lib/containers.js).
        const mimeType = rec.finalMimeType ?? (rec.mimeType?.startsWith('video/mp4') ? 'video/mp4' : 'video/webm');
        const upload = await api.startUpload(videoId, { mimeType, hidePrevious: true }).catch(() => null);
        if (upload) await setHide((h) => ({ minVersion: h?.minVersion ?? minVersion, uploadId: upload.uploadId }));
      }
      if (rec.cutNoticeShown) return 'hidden';
      await o.db.updateVideo(videoId, (r) => ({ ...r, cutNoticeShown: true }));
      return 'notice';
    }

    if (!hide) return 'none';
    // Every edit undone: the served copy is what the owner wants shown again.
    await setHide(() => null);
    if (hide.uploadId) {
      const api = await o.getApi();
      await api?.abortUpload(videoId, hide.uploadId).catch(() => undefined);
    }
    return 'shown';
  };

  /** @type {Promise<unknown>} */
  let chain = Promise.resolve();
  return {
    update(e) {
      const run = chain.then(() => step(e)).catch(() => /** @type {ServedCopyResult} */ ('none'));
      chain = run;
      return run;
    },
  };
}
