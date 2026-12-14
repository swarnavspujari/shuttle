// @ts-check
/**
 * The video path of every recording (`compositor.worker.js`): steady frames for the recorder in
 * all modes, and in screen mode the camera bubble drawn into the frames (section 4.1), so it
 * shows whatever is shared and needs no visible window. The MediaRecorder records the returned
 * generator track.
 */

/** @typedef {{ corner: 'top-left'|'top-right'|'bottom-left'|'bottom-right', size: 'S'|'M'|'L', hidden: boolean }} Layout */

/**
 * @param {{ screenTrack: MediaStreamTrack, cameraTrack: MediaStreamTrack|null, layout: Layout,
 *   maxWidth: number, maxHeight: number, onCameraLost: () => void }} o
 */
export function startCompositor({ screenTrack, cameraTrack, layout, maxWidth, maxHeight, onCameraLost }) {
  const screen = new MediaStreamTrackProcessor({ track: screenTrack });
  const camera = cameraTrack ? new MediaStreamTrackProcessor({ track: cameraTrack }) : null;
  const generator = new MediaStreamTrackGenerator({ kind: 'video' });
  const worker = new Worker(new URL('./compositor.worker.js', import.meta.url), { type: 'module' });
  /** @type {{ width: number, height: number }|null} */
  let size = null;
  let nextKick = 1;
  /** @type {Map<number, () => void>} */
  const kicks = new Map();
  worker.onmessage = (event) => {
    const msg = /** @type {Record<string, any>} */ (event.data);
    if (msg['type'] === 'kicked') kicks.get(msg['id'])?.();
    if (msg['type'] === 'camera-lost') onCameraLost();
    if (msg['type'] === 'size') size = { width: msg['width'], height: msg['height'] };
  };
  /** @type {Transferable[]} */
  const transfer = [screen.readable, generator.writable];
  if (camera) transfer.push(camera.readable);
  worker.postMessage(
    {
      type: 'start',
      screen: screen.readable,
      camera: camera ? camera.readable : null,
      output: generator.writable,
      layout,
      maxWidth,
      maxHeight,
    },
    transfer,
  );
  return {
    /** The video track to record. */
    track: /** @type {MediaStreamTrack} */ (generator),
    /** @param {Layout} next */
    setLayout(next) {
      worker.postMessage({ type: 'layout', layout: next });
    },
    /**
     * Sends the latest frame at once (recorder started, resumed or about to stop).
     * @returns {Promise<void>}
     */
    kick() {
      const id = nextKick++;
      return new Promise((resolve) => {
        const done = () => {
          kicks.delete(id);
          resolve();
        };
        kicks.set(id, done);
        setTimeout(done, 200);
        worker.postMessage({ type: 'kick', id });
      });
    },
    /** @returns {{ width: number, height: number }|null} Output size once known. */
    get size() {
      return size;
    },
    stop() {
      worker.postMessage({ type: 'stop' });
      setTimeout(() => worker.terminate(), 1000);
      generator.stop();
    },
  };
}

/** @typedef {ReturnType<typeof startCompositor>} Compositor */
