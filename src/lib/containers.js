// @ts-check
/**
 * Containers of a video's files (docs/contracts.md 8.4 and 9.2). The original keeps what the
 * recorder wrote (`rec.mimeType`); `final.*` can be another container: the tidy pass copies H.264
 * recorded in WebM into MP4, which plays everywhere. `rec.finalMimeType` says which one `final.*`
 * is; a video saved before that field existed has its final file in the original's container.
 */

/** @typedef {'video/mp4'|'video/webm'} Container */

/**
 * @param {string|null|undefined} mimeType A recorder type such as `video/webm;codecs=…`, or a
 *   container.
 * @returns {Container} The container, as the server API names it.
 */
export function containerOf(mimeType) {
  return mimeType?.startsWith('video/mp4') ? 'video/mp4' : 'video/webm';
}

/** @param {string|null|undefined} mimeType @returns {'mp4'|'webm'} */
export function extensionOf(mimeType) {
  return containerOf(mimeType) === 'video/mp4' ? 'mp4' : 'webm';
}

/**
 * The container the tidy pass writes `final.*` in: MP4 for H.264 (and for an MP4 original),
 * otherwise the original's container (VP8 and VP9 stay in WebM).
 * @param {Container} original
 * @param {string|null} videoCodec Mediabunny's codec name of the video track (`avc`, `vp9`, …).
 * @returns {Container}
 */
export function finalContainerFor(original, videoCodec) {
  return original === 'video/mp4' || videoCodec === 'avc' ? 'video/mp4' : 'video/webm';
}

/**
 * @param {{ mimeType: string|null, finalMimeType?: string|null }} rec
 * @returns {Container} The container of `final.*`.
 */
export function finalContainer(rec) {
  return containerOf(rec.finalMimeType ?? rec.mimeType);
}

/**
 * @param {{ mimeType: string|null, finalMimeType?: string|null }} rec
 * @returns {string} `final.mp4` or `final.webm`.
 */
export function finalFileName(rec) {
  return `final.${extensionOf(finalContainer(rec))}`;
}
