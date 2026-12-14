// @ts-check
/**
 * Camera and microphone access for extension pages (popup and welcome): permission state,
 * the list of devices and opening a stream. Nothing is recorded or sent from here.
 */

/**
 * @param {'microphone'|'camera'} name
 * @returns {Promise<PermissionState|null>} Null when Chrome cannot say.
 */
export async function permissionState(name) {
  try {
    const status = await navigator.permissions.query({ name: /** @type {PermissionName} */ (name) });
    return status.state;
  } catch {
    return null;
  }
}

/**
 * @typedef {{ id: string, label: string }} Device
 */

/**
 * Devices have names only after the person allowed access once.
 * @returns {Promise<{ cameras: Device[], mics: Device[] }>}
 */
export async function listDevices() {
  /** @type {MediaDeviceInfo[]} */
  let all = [];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {
    all = [];
  }
  /** @param {string} kind @param {string} fallback @returns {Device[]} */
  const pick = (kind, fallback) =>
    all
      .filter((d) => d.kind === kind && d.deviceId !== '')
      .map((d, index) => ({ id: d.deviceId, label: d.label || `${fallback} ${index + 1}` }));
  return { cameras: pick('videoinput', 'Camera'), mics: pick('audioinput', 'Microphone') };
}

/**
 * @param {'audio'|'video'} kind
 * @param {string|null} deviceId Null for the default device.
 * @returns {Promise<MediaStream|null>} Null when it cannot be opened (blocked, busy, unplugged).
 */
export async function openStream(kind, deviceId) {
  const constraint = deviceId ? { deviceId: { exact: deviceId } } : true;
  try {
    return await navigator.mediaDevices.getUserMedia(
      kind === 'audio' ? { audio: constraint } : { video: constraint },
    );
  } catch {
    if (!deviceId) return null;
    try {
      return await navigator.mediaDevices.getUserMedia(kind === 'audio' ? { audio: true } : { video: true });
    } catch {
      return null;
    }
  }
}

/** @param {MediaStream|null|undefined} stream */
export function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}
