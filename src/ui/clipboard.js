// @ts-check
/**
 * Writes text to the clipboard. Shuttle never reads it. Call from a click or key press.
 * @param {string} text
 * @returns {Promise<boolean>} False when Chrome refused.
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
