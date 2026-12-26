// @ts-nocheck
/**
 * TEST BUILD ONLY. e2e/build-extension.mjs adds this module to its copy of the pages that use the
 * owner's folder. A folder in the origin private file system (`e2e-folder/Videos`) stands in for
 * the picked one, because no test can click Chrome's native picker. As in Chrome, the picker and
 * the permission prompt need a click. While the file `e2e-folder-denied` exists, the permission is
 * "prompt"; the prompt is answered with "Allow".
 */

const DENIED = 'e2e-folder-denied';
const root = () => navigator.storage.getDirectory();
const denied = async () => (await root()).getFileHandle(DENIED).then(() => true, () => false);

const needClick = () => {
  if (!navigator.userActivation?.isActive) throw new DOMException('User activation is required.', 'SecurityError');
};

window.showDirectoryPicker = async () => {
  needClick();
  const base = await (await root()).getDirectoryHandle('e2e-folder', { create: true });
  return base.getDirectoryHandle('Videos', { create: true });
};
FileSystemHandle.prototype.queryPermission = async () => ((await denied()) ? 'prompt' : 'granted');
FileSystemHandle.prototype.requestPermission = async () => {
  if (await denied()) {
    needClick();
    await (await root()).removeEntry(DENIED);
  }
  return 'granted';
};
