// The parts of the File System Access API that TypeScript's DOM library does not have (Chrome only).

type FolderPermission = { mode: 'readwrite' };

interface FileSystemHandle {
  queryPermission(descriptor: FolderPermission): Promise<PermissionState>;
  requestPermission(descriptor: FolderPermission): Promise<PermissionState>;
}

interface Window {
  showDirectoryPicker(options: { id?: string; mode?: 'read' | 'readwrite' }): Promise<FileSystemDirectoryHandle>;
}
