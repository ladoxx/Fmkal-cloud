// Zero-Install Browser Local Folder Storage using File System Access API + IndexedDB.
// All files stay 100% on the user's PC — zero server disk writes, zero .exe installs.

export interface SavedBrowserFolder {
  readonly id: string;
  readonly name: string;
  readonly addedAt: string;
  readonly handle: FileSystemDirectoryHandle;
}

export interface BrowserFolderEntry {
  readonly name: string;
  readonly isDir: boolean;
  readonly sizeBytes: number;
  readonly lastModified: number;
}

interface PickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<FileSystemDirectoryHandle>;
}

interface PermissionHandle extends FileSystemDirectoryHandle {
  queryPermission?: (desc: {
    mode?: 'read' | 'readwrite';
  }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc: {
    mode?: 'read' | 'readwrite';
  }) => Promise<'granted' | 'denied' | 'prompt'>;
  values?: () => AsyncIterableIterator<
    FileSystemDirectoryHandle | FileSystemFileHandle
  >;
}

const DB_NAME = 'fmkal-browser-folders';
const STORE_NAME = 'folders';

export function isBrowserFolderApiSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as PickerWindow).showDirectoryPicker === 'function'
  );
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function listSavedBrowserFolders(): Promise<SavedBrowserFolder[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () =>
      resolve((req.result as SavedBrowserFolder[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
  });
}

export async function pickAndSaveBrowserFolder(): Promise<SavedBrowserFolder | null> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) {
    throw new Error('BROWSER_NOT_SUPPORTED');
  }
  const handle = await picker({ mode: 'readwrite' });
  const record: SavedBrowserFolder = {
    id: crypto.randomUUID(),
    name: handle.name,
    addedAt: new Date().toISOString(),
    handle,
  };
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('IndexedDB write failed'));
    });
  } catch {
    // Incognito / restricted IndexedDB: still keep folder usable for current session
  }
  return record;
}

export async function removeSavedBrowserFolder(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
  });
}

const SYSTEM_IGNORED_FILES = new Set([
  'desktop.ini',
  'thumbs.db',
  '.ds_store',
]);

const BROWSER_PHOTO_EXTS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'bmp',
]);

export interface LocalBrowserPhotoItem {
  readonly id: string;
  readonly folderId: string;
  readonly folderName: string;
  readonly name: string;
  readonly relativePath: string;
  readonly sizeBytes: number;
  readonly lastModified: number;
  readonly file: File;
}

export function isBrowserImageFileName(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return false;
  return BROWSER_PHOTO_EXTS.has(name.slice(dot + 1).toLowerCase());
}

export async function ensureFolderPermission(
  handle: FileSystemDirectoryHandle,
  promptUser = true,
  mode: 'read' | 'readwrite' = 'readwrite',
): Promise<boolean> {
  const permHandle = handle as PermissionHandle;
  const tryMode = async (m: 'read' | 'readwrite'): Promise<boolean> => {
    try {
      if (permHandle.queryPermission) {
        const current = await permHandle.queryPermission({ mode: m });
        if (current === 'granted') return true;
      }
      if (!promptUser) return false;
      if (permHandle.requestPermission) {
        const next = await permHandle.requestPermission({ mode: m });
        return next === 'granted';
      }
      return true;
    } catch {
      return false;
    }
  };

  if (await tryMode(mode)) return true;
  if (mode === 'readwrite') {
    return tryMode('read');
  }
  return false;
}

async function resolveSubdir(
  root: FileSystemDirectoryHandle,
  segments: readonly string[],
): Promise<FileSystemDirectoryHandle> {
  let cur = root;
  for (const seg of segments) {
    cur = await cur.getDirectoryHandle(seg);
  }
  return cur;
}

export async function listBrowserDirectory(
  root: FileSystemDirectoryHandle,
  pathSegments: readonly string[],
): Promise<BrowserFolderEntry[]> {
  const dir = (await resolveSubdir(root, pathSegments)) as PermissionHandle;
  const entries: BrowserFolderEntry[] = [];
  if (!dir.values) return entries;

  for await (const entry of dir.values()) {
    if (SYSTEM_IGNORED_FILES.has(entry.name.toLowerCase())) {
      continue;
    }
    if (entry.kind === 'directory') {
      entries.push({
        name: entry.name,
        isDir: true,
        sizeBytes: 0,
        lastModified: 0,
      });
    } else {
      let sizeBytes = 0;
      let lastModified = 0;
      try {
        const file = await entry.getFile();
        sizeBytes = file.size;
        lastModified = file.lastModified;
      } catch {
        // Locked / cloud-only placeholder (e.g., OneDrive stub) — keep entry visible without crashing
      }
      entries.push({
        name: entry.name,
        isDir: false,
        sizeBytes,
        lastModified,
      });
    }
  }

  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export async function getBrowserFile(
  root: FileSystemDirectoryHandle,
  pathSegments: readonly string[],
  fileName: string,
): Promise<File> {
  const dir = await resolveSubdir(root, pathSegments);
  const fileHandle = await dir.getFileHandle(fileName);
  return fileHandle.getFile();
}

export async function scanBrowserFolderByExtensions(
  folder: SavedBrowserFolder,
  allowedExtensions: ReadonlySet<string>,
  maxCount = 500,
  maxDepth = 5,
): Promise<LocalBrowserPhotoItem[]> {
  const granted = await ensureFolderPermission(folder.handle, false, 'read');
  if (!granted) return [];

  const results: LocalBrowserPhotoItem[] = [];

  const walk = async (
    dirHandle: FileSystemDirectoryHandle,
    prefix: string,
    depth: number,
  ): Promise<void> => {
    if (results.length >= maxCount || depth > maxDepth) return;
    const iterable = dirHandle as PermissionHandle;
    if (!iterable.values) return;

    try {
      for await (const entry of iterable.values()) {
        if (results.length >= maxCount) break;
        if (SYSTEM_IGNORED_FILES.has(entry.name.toLowerCase())) continue;

        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.kind === 'directory') {
          if (depth < maxDepth) {
            await walk(entry, rel, depth + 1);
          }
        } else {
          const dot = entry.name.lastIndexOf('.');
          const ext =
            dot > 0 && dot < entry.name.length - 1
              ? entry.name.slice(dot + 1).toLowerCase()
              : '';
          if (ext && allowedExtensions.has(ext)) {
            try {
              const file = await entry.getFile();
              if (file.size > 0) {
                results.push({
                  id: `${folder.id}:${rel}`,
                  folderId: folder.id,
                  folderName: folder.name,
                  name: entry.name,
                  relativePath: rel,
                  sizeBytes: file.size,
                  lastModified: file.lastModified,
                  file,
                });
              }
            } catch {
              // Skip unreadable / OneDrive cloud-only stub files safely
            }
          }
        }
      }
    } catch {
      // Skip restricted subdirectories safely
    }
  };

  await walk(folder.handle, '', 0);
  return results.sort((a, b) => b.lastModified - a.lastModified);
}

export async function scanBrowserFolderPhotos(
  folder: SavedBrowserFolder,
  maxCount = 500,
  maxDepth = 5,
): Promise<LocalBrowserPhotoItem[]> {
  return scanBrowserFolderByExtensions(
    folder,
    BROWSER_PHOTO_EXTS,
    maxCount,
    maxDepth,
  );
}

export async function createBrowserSubfolder(
  root: FileSystemDirectoryHandle,
  pathSegments: readonly string[],
  folderName: string,
): Promise<void> {
  const dir = await resolveSubdir(root, pathSegments);
  await dir.getDirectoryHandle(folderName.trim(), { create: true });
}

export async function writeBrowserFile(
  root: FileSystemDirectoryHandle,
  pathSegments: readonly string[],
  file: File,
): Promise<void> {
  const dir = await resolveSubdir(root, pathSegments);
  const fileHandle = await dir.getFileHandle(file.name, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(file);
  await writable.close();
}

export async function downloadBrowserFile(
  root: FileSystemDirectoryHandle,
  pathSegments: readonly string[],
  fileName: string,
): Promise<void> {
  const dir = await resolveSubdir(root, pathSegments);
  const fileHandle = await dir.getFileHandle(fileName);
  const file = await fileHandle.getFile();
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function deleteBrowserEntry(
  root: FileSystemDirectoryHandle,
  pathSegments: readonly string[],
  name: string,
): Promise<void> {
  const dir = await resolveSubdir(root, pathSegments);
  await dir.removeEntry(name, { recursive: true });
}
