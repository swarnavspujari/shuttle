// @ts-check
/**
 * Asks Chrome for the microphone and the camera once and says what happened. Pure apart from the
 * `getUserMedia` function that is passed in, so the unit tests use fakes.
 */

/**
 * @typedef {'granted'|'denied'|'missing'} Access
 * @typedef {{ mic: Access, camera: Access, stream: MediaStream|null }} DeviceResult
 */

/**
 * @param {unknown} error
 * @returns {'denied'|'missing'}
 */
export function classify(error) {
  const name = /** @type {{ name?: string }} */ (error)?.name;
  return name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'denied';
}

/**
 * Tries microphone and camera together. When that fails it tries each alone to see which one is
 * the problem, so the page can say "Microphone allowed. Camera not allowed" truthfully.
 * @param {(c: MediaStreamConstraints) => Promise<MediaStream>} getUserMedia
 * @returns {Promise<DeviceResult>}
 */
export async function requestDevices(getUserMedia) {
  try {
    const stream = await getUserMedia({ audio: true, video: true });
    return { mic: 'granted', camera: 'granted', stream };
  } catch {
    /** @type {Access} */
    let mic = 'denied';
    /** @type {Access} */
    let camera = 'denied';
    /** @type {MediaStream|null} */
    let stream = null;
    try {
      stream = await getUserMedia({ audio: true });
      mic = 'granted';
    } catch (error) {
      mic = classify(error);
    }
    try {
      const video = await getUserMedia({ video: true });
      camera = 'granted';
      if (stream) for (const track of video.getVideoTracks()) stream.addTrack(track);
      else stream = video;
    } catch (error) {
      camera = classify(error);
    }
    return { mic, camera, stream };
  }
}

/**
 * The line under "Allow" for an outcome (screens.md section 11), or null when both work.
 * @param {DeviceResult} r
 * @returns {{ tone: 'ok'|'warn', text: string, blocked: boolean }}
 */
export function describeDevices(r) {
  if (r.mic === 'granted' && r.camera === 'granted') {
    return { tone: 'ok', text: 'Microphone and camera allowed', blocked: false };
  }
  if (r.mic === 'granted') {
    return {
      tone: 'warn',
      text: "Microphone allowed. Camera not allowed, so videos won't show your face. You can change this in Chrome's site settings.",
      blocked: false,
    };
  }
  if (r.mic === 'missing') {
    return { tone: 'warn', text: "We didn't find a microphone. Plug one in and click Allow again.", blocked: false };
  }
  return { tone: 'warn', text: 'Chrome blocked the microphone for Shuttle.', blocked: true };
}
