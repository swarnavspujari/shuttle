// @ts-check
/**
 * Streams, the audio mix and the recorder (section 4).
 *
 * - Tab: `getUserMedia` with the tab stream id the service worker minted. Tab audio is mixed into
 *   the recording and also played to the speakers, so the user still hears the tab.
 * - Screen: `getUserMedia` with the desktop stream id from the control window. Desktop audio is
 *   never played back (echo). With the camera on, the bubble is drawn into the video
 *   (compositor.js).
 * - Camera only: the camera is the video.
 * - Mic: its own `getUserMedia`, through a gain node (mute = gain 0) and a level meter.
 *
 * A missing mic or camera does not stop a tab or screen recording: it records without it and the
 * state says so (`micOn`, `cameraOn` false). Only the captured source itself is required.
 */

import { AUDIO_BPS, MIME_PREFERENCE, QUALITY } from '../shared/constants.js';
import { ERR, ShuttleError } from '../shared/protocol.js';
import { startCompositor } from './compositor.js';

/** @typedef {import('../shared/types.js').RecOptions} RecOptions */
/** @typedef {import('./compositor.js').Layout} Layout */
/** @typedef {import('./compositor.js').Compositor} Compositor */

/**
 * @typedef {Object} Media
 * @property {MediaStreamTrack} videoTrack The track to record.
 * @property {MediaStreamTrack|null} audioTrack The mixed audio, or null when there is no audio.
 * @property {MediaStreamTrack} sourceTrack The captured source (its `ended` means the source went away).
 * @property {AudioContext|null} audioContext
 * @property {AudioNode|null} mixBus All audio, after the mic gain (for the transcript tap).
 * @property {boolean} micOn
 * @property {boolean} cameraOn
 * @property {(muted: boolean) => void} setMicMuted
 * @property {() => number} micLevelDb Current mic RMS in dBFS (-Infinity without a mic).
 * @property {Compositor} compositor
 * @property {() => { width: number, height: number }} size
 * @property {number} bitrate Video bits per second: the quality's, less for a tab smaller than the
 *   quality size.
 * @property {() => void} release Stops every track and closes the audio context.
 */

/**
 * @param {string} message
 * @param {unknown} cause
 * @param {string} [code]
 * @returns {ShuttleError}
 */
function captureError(message, cause, code = ERR.E_CAPTURE_FAILED) {
  const error = new ShuttleError(code, message);
  error.cause = cause;
  return error;
}

/**
 * @param {MediaStreamConstraints} constraints
 * @returns {Promise<MediaStream>}
 */
function gum(constraints) {
  return navigator.mediaDevices.getUserMedia(constraints);
}

/**
 * @param {'tab'|'desktop'} kind
 * @param {string} streamId
 * @param {boolean} audio
 * @param {{ width: number, height: number }} max
 * @returns {Promise<MediaStream>}
 */
async function captureById(kind, streamId, audio, max) {
  const source = { chromeMediaSource: kind, chromeMediaSourceId: streamId };
  const video = { mandatory: { ...source, maxWidth: max.width, maxHeight: max.height, maxFrameRate: 30 } };
  const constraints = /** @type {MediaStreamConstraints} */ (/** @type {unknown} */ ({
    audio: audio ? { mandatory: source } : false,
    video,
  }));
  try {
    return await gum(constraints);
  } catch (error) {
    if (!audio) throw error;
    // Some sources have no audio to share: record the picture alone.
    return gum(/** @type {MediaStreamConstraints} */ (/** @type {unknown} */ ({ audio: false, video })));
  }
}

/**
 * @param {string|null} deviceId
 * @returns {Promise<MediaStream>}
 */
function cameraStream(deviceId) {
  return gum({
    video: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), width: 1280, height: 720, frameRate: 30 },
    audio: false,
  });
}

/**
 * @param {string|null} deviceId
 * @returns {Promise<MediaStream>}
 */
function micStream(deviceId) {
  return gum({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}

/**
 * @typedef {Object} Narration The microphone of a steps-only capture: heard for the transcript
 *   only, never recorded to a file (no MediaRecorder, no video).
 * @property {AudioContext} audioContext
 * @property {AudioNode} mixBus The mic after its gain (for the transcript tap).
 * @property {(muted: boolean) => void} setMicMuted
 * @property {(callback: () => void) => void} onEnded Calls back once when the mic track ends (unplugged).
 * @property {() => number} micLevelDb Current mic RMS in dBFS.
 * @property {() => void} release Stops the mic and closes the audio context.
 */

/**
 * Opens the microphone for a steps-only capture. Resolves null when the mic is not available
 * (the capture then goes on without narration).
 * @param {string|null} deviceId
 * @returns {Promise<Narration|null>}
 */
export async function acquireNarration(deviceId) {
  /** @type {MediaStream} */
  let mic;
  try {
    mic = await micStream(deviceId);
  } catch {
    return null;
  }
  /** @type {AudioContext|null} */
  let audioContext = null;
  /** @type {GainNode} */
  let micGain;
  /** @type {AnalyserNode} */
  let analyser;
  try {
    audioContext = new AudioContext();
    await audioContext.resume().catch(() => undefined);
    const node = audioContext.createMediaStreamSource(mic);
    micGain = audioContext.createGain();
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    node.connect(analyser);
    node.connect(micGain);
  } catch {
    // The graph could not be built: never leave the microphone open.
    for (const track of mic.getTracks()) track.stop();
    void audioContext?.close().catch(() => undefined);
    return null;
  }
  const ctx = audioContext;
  const samples = new Float32Array(analyser.fftSize);
  return {
    audioContext: ctx,
    mixBus: micGain,
    onEnded(callback) {
      mic.getAudioTracks()[0]?.addEventListener('ended', callback, { once: true });
    },
    setMicMuted(muted) {
      micGain.gain.value = muted ? 0 : 1;
    },
    micLevelDb() {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      const rms = Math.sqrt(sum / samples.length);
      return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
    },
    release() {
      for (const track of mic.getTracks()) track.stop();
      void ctx.close().catch(() => undefined);
    },
  };
}

/**
 * The size to record a tab at: its own size in device pixels, shrunk to fit the quality size
 * (aspect kept, even numbers), never bigger. Asked for a bigger size, Chrome scales the tab up.
 * @param {{ width: number, height: number }|null} tab
 * @param {{ width: number, height: number }} max
 * @returns {{ width: number, height: number }}
 */
export function tabCaptureSize(tab, max) {
  if (!tab) return { width: max.width, height: max.height };
  const scale = Math.min(1, max.width / tab.width, max.height / tab.height);
  const even = (/** @type {number} */ v) => Math.max(2, Math.floor((v * scale) / 2) * 2);
  return { width: even(tab.width), height: even(tab.height) };
}

/**
 * Opens every stream for a recording and builds the audio mix.
 * @param {{ options: RecOptions, streamId: string|null, tabSize?: { width: number, height: number }|null,
 *   layout: Layout, onCameraLost: () => void }} o
 * @returns {Promise<Media>}
 */
export async function acquire({ options, streamId, tabSize = null, layout, onCameraLost }) {
  const quality = QUALITY[options.quality];
  const max = options.source === 'tab' ? tabCaptureSize(tabSize, quality) : { width: quality.width, height: quality.height };
  // Fewer pixels than the quality size need fewer bits (a quarter of the rate at least).
  const bitrate = Math.round(quality.bps * Math.min(1, Math.max(0.25, (max.width * max.height) / (quality.width * quality.height))));
  /** @type {MediaStream[]} */
  const opened = [];
  const release = () => {
    for (const stream of opened) for (const track of stream.getTracks()) track.stop();
  };

  try {
    /** @type {MediaStream} */
    let source;
    /** @type {MediaStream|null} */
    let camera = null;
    // Camera and mic first, the captured source last: the frame worker must be listening when
    // the source sends its first frames (a still page sends no more after them).
    if (options.source === 'screen' && options.camera) {
      try {
        camera = await cameraStream(options.cameraDeviceId);
        opened.push(camera);
      } catch {
        camera = null;
      }
    }
    /** @type {MediaStream|null} */
    let mic = null;
    if (options.mic) {
      try {
        mic = await micStream(options.micDeviceId);
        opened.push(mic);
      } catch {
        mic = null;
      }
    }

    if (options.source === 'tab') {
      if (!streamId) throw captureError("Shuttle couldn't record this tab.", null);
      try {
        source = await captureById('tab', streamId, options.tabAudio, max);
      } catch (error) {
        throw captureError("Shuttle couldn't record this tab.", error);
      }
    } else if (options.source === 'screen') {
      try {
        if (streamId) {
          source = await captureById('desktop', streamId, options.tabAudio, max);
        } else {
          throw new Error('no stream id');
        }
      } catch (error) {
        throw captureError("Shuttle couldn't record the screen.", error);
      }
    } else if (options.source === 'camera') {
      try {
        source = await cameraStream(options.cameraDeviceId);
      } catch (error) {
        throw captureError('The camera is not available.', error, ERR.E_NO_CAMERA);
      }
    } else {
      throw captureError('Nothing to record.', null);
    }
    opened.push(source);
    const sourceTrack = /** @type {MediaStreamTrack} */ (source.getVideoTracks()[0]);

    // --- video ---
    // Every source goes through the frame worker: steady frames for still pages, and in screen
    // mode the camera bubble (compositor.js).
    const compositor = startCompositor({
      screenTrack: sourceTrack,
      cameraTrack: camera?.getVideoTracks()[0] ?? null,
      layout,
      maxWidth: options.source === 'camera' ? 1280 : max.width,
      maxHeight: options.source === 'camera' ? 720 : max.height,
      onCameraLost,
    });
    const videoTrack = compositor.track;

    // --- audio mix ---
    const sourceAudio = source.getAudioTracks()[0] ?? null;
    const hasAudio = Boolean(sourceAudio || mic);
    /** @type {AudioContext|null} */
    let audioContext = null;
    /** @type {GainNode|null} */
    let mixBus = null;
    /** @type {GainNode|null} */
    let micGain = null;
    /** @type {AnalyserNode|null} */
    let analyser = null;
    /** @type {MediaStreamTrack|null} */
    let audioTrack = null;
    if (hasAudio) {
      audioContext = new AudioContext();
      await audioContext.resume().catch(() => undefined);
      const destination = audioContext.createMediaStreamDestination();
      mixBus = audioContext.createGain();
      mixBus.connect(destination);
      if (sourceAudio) {
        const node = audioContext.createMediaStreamSource(new MediaStream([sourceAudio]));
        node.connect(mixBus);
        // Tab mode: keep the tab audible (capturing a tab mutes it). Never for desktop audio.
        if (options.source === 'tab') node.connect(audioContext.destination);
      }
      if (mic) {
        const node = audioContext.createMediaStreamSource(mic);
        micGain = audioContext.createGain();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        node.connect(analyser);
        node.connect(micGain);
        micGain.connect(mixBus);
      }
      audioTrack = destination.stream.getAudioTracks()[0] ?? null;
    }


    const samples = analyser ? new Float32Array(analyser.fftSize) : null;
    return {
      videoTrack,
      audioTrack,
      sourceTrack,
      audioContext,
      mixBus,
      bitrate,
      micOn: Boolean(mic),
      cameraOn: options.source === 'camera' || Boolean(camera),
      setMicMuted(muted) {
        if (micGain) micGain.gain.value = muted ? 0 : 1;
      },
      micLevelDb() {
        if (!analyser || !samples) return -Infinity;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const s of samples) sum += s * s;
        const rms = Math.sqrt(sum / samples.length);
        return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
      },
      compositor,
      size() {
        const fromCompositor = compositor.size;
        if (fromCompositor) return fromCompositor;
        const settings = sourceTrack.getSettings();
        return { width: settings.width ?? 0, height: settings.height ?? 0 };
      },
      release() {
        compositor.stop();
        release();
        void audioContext?.close().catch(() => undefined);
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

/**
 * Key frame interval by container. WebM (the first choice, H.264 in WebM) is written frame by frame,
 * so a closed window or a crash loses only the last 1 s chunk (CHUNK_MS) whatever the interval
 * (measured: a crash 3 s in kept 1.95 s), and a key frame every 10 s keeps mostly still screens
 * about half the size of 1 s. Chrome's MP4 recorder
 * (the fallback when a browser cannot put H.264 in WebM) writes only whole fragments, one per key
 * frame interval: with 1 s a crash loses about 2 s, with 10 s nothing is on disk for the first
 * 10 s. So MP4 keeps 1 s.
 */
const KEY_FRAME_MS = 10_000;
const MP4_KEY_FRAME_MS = 1000;

/** @returns {string} The first container and codecs this browser can record (section 16.3). */
export function pickMimeType() {
  for (const type of MIME_PREFERENCE) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return 'video/webm';
}

/**
 * @param {Media} media
 * @param {RecOptions['quality']} quality
 * @param {string} mimeType
 * @returns {MediaRecorder}
 */
export function createRecorder(media, quality, mimeType) {
  const tracks = [media.videoTrack];
  if (media.audioTrack) tracks.push(media.audioTrack);
  /** @type {MediaRecorderOptions & { videoKeyFrameIntervalDuration?: number }} */
  const options = {
    mimeType,
    videoBitsPerSecond: Math.min(QUALITY[quality].bps, media.bitrate),
    audioBitsPerSecond: AUDIO_BPS,
    videoKeyFrameIntervalDuration: mimeType.startsWith('video/mp4') ? MP4_KEY_FRAME_MS : KEY_FRAME_MS,
  };
  return new MediaRecorder(new MediaStream(tracks), options);
}
