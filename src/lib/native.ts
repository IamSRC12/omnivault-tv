import { ext } from "./util";

export interface NativeDeviceInfo {
  manufacturer: string;
  model: string;
  device: string;
  release: string;
  sdk: number;
  ip: string;
  isFireTv: boolean;
  internalPath: string;
  downloadPath: string;
}

export interface NativePermissions {
  storage: boolean;
  installPackages: boolean;
  media: boolean;
  notifications: boolean;
  sdk: number;
}

export interface NativeStorageStats {
  internalPath: string;
  internalTotal: number;
  internalFree: number;
  internalUsed: number;
  hasUsb: boolean;
  usbPath: string;
  usbTotal: number;
  usbFree: number;
  usbUsed: number;
}

export interface NativeDirEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  childCount?: number;
  mtime: number;
  hidden: boolean;
  readable: boolean;
}

export interface NativeMediaEntry {
  name: string;
  path: string;
  parentPath: string;
  size: number;
  mtime: number;
  duration?: number;
  artist?: string;
  album?: string;
}

export interface NativeAppEntry {
  pkg: string;
  name: string;
  ver: string;
  size: number;
  system: boolean;
  sideload: boolean;
  disabled: boolean;
  perms: string[];
}

export function isNativeRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.OmniVaultNative && typeof window.OmniVaultNative.isNative === "function" && window.OmniVaultNative.isNative())
  );
}

const bridge = () => (isNativeRuntime() ? window.OmniVaultNative! : null);

let nextReqId = 1;
const pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();
if (typeof window !== "undefined") {
  window.__ovResolve = (id: number, val: string) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    p.resolve(val);
  };
  window.__ovReject = (id: number, err: string) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    p.reject(new Error(err || "Native error"));
  };
}

export function callNativeAsync<T>(invoke: (reqId: number) => void, fallback: T): Promise<T> {
  if (!isNativeRuntime()) return Promise.resolve(fallback);
  const id = nextReqId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: (raw) => {
        try {
          resolve(JSON.parse(raw) as T);
        } catch {
          resolve(fallback);
        }
      },
      reject,
    });
    try {
      invoke(id);
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
}

export const listNativeDirAsync = (path: string) =>
  bridge()?.listDirAsync
    ? callNativeAsync<NativeDirEntry[]>((id) => bridge()!.listDirAsync!(id, path), [])
    : Promise.resolve(listNativeDir(path));

export const getNativeMediaFilesAsync = (kind: "video" | "audio" | "image") =>
  bridge()?.getMediaFilesAsync
    ? callNativeAsync<NativeMediaEntry[]>((id) => bridge()!.getMediaFilesAsync!(id, kind), [])
    : Promise.resolve([]);

export const getNativeInstalledAppsAsync = () =>
  bridge()?.getInstalledAppsAsync
    ? callNativeAsync<NativeAppEntry[]>((id) => bridge()!.getInstalledAppsAsync!(id), [])
    : Promise.resolve(getNativeInstalledApps());

export async function promptNativeText(title: string, initialValue = "", hint = ""): Promise<string | null> {
  const b = bridge();
  if (!b?.promptText) return null;
  try {
    return await callNativeAsync<string>((id) => b.promptText!(id, title, initialValue, hint), initialValue);
  } catch {
    return null;
  }
}

// Stream local files via WebView shouldInterceptRequest instead of Base64 or file://
export const localFileStreamUrl = (path: string) =>
  `https://appassets.omnivault.local/__local?path=${encodeURIComponent(path)}`;

export async function readNativeBlobFast(path: string): Promise<Blob | null> {
  if (!isNativeRuntime()) return null;
  try {
    const res = await fetch(localFileStreamUrl(path));
    return res.ok ? await res.blob() : null;
  } catch {
    return readNativeBlob(path);
  }
}

export function getDeviceInfo(): NativeDeviceInfo | null {
  try {
    const raw = bridge()?.getDeviceInfo();
    return raw ? (JSON.parse(raw) as NativeDeviceInfo) : null;
  } catch {
    return null;
  }
}

export function getDeviceIp(): string {
  try {
    return bridge()?.getDeviceIp() || "";
  } catch {
    return "";
  }
}

export function getPermissions(): NativePermissions | null {
  try {
    const raw = bridge()?.getPermissionsStatus();
    return raw ? (JSON.parse(raw) as NativePermissions) : null;
  } catch {
    return null;
  }
}

export const requestNativePermissions = () => bridge()?.requestPermissions();
export const openNativeAppSettings = () => bridge()?.openAppSettings();
export const openInstallUnknownAppsSettings = () => bridge()?.openInstallUnknownAppsSettings();

export function getNativeStorageStats(): NativeStorageStats | null {
  try {
    const raw = bridge()?.getStorageStats();
    return raw ? (JSON.parse(raw) as NativeStorageStats) : null;
  } catch {
    return null;
  }
}

export function listNativeDir(path: string): NativeDirEntry[] {
  try {
    const raw = bridge()?.listDir(path);
    return raw ? (JSON.parse(raw) as NativeDirEntry[]) : [];
  } catch {
    return [];
  }
}

export function getNativeMediaFiles(paths: string[], kind: "video" | "audio" | "image"): NativeMediaEntry[] {
  try {
    const raw = bridge()?.getMediaFiles(JSON.stringify(paths), kind);
    return raw ? (JSON.parse(raw) as NativeMediaEntry[]) : [];
  } catch {
    return [];
  }
}

export function readNativeText(path: string, maxBytes = 512 * 1024): string {
  try {
    return bridge()?.readTextFile(path, maxBytes) ?? "";
  } catch {
    return "";
  }
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  mp4: "video/mp4",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  wav: "audio/wav",
  m4a: "audio/mp4",
  m4b: "audio/mp4",
  ogg: "audio/ogg",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  txt: "text/plain",
  json: "application/json",
  zip: "application/zip",
  apk: "application/vnd.android.package-archive",
  db: "application/x-sqlite3",
  sqlite: "application/x-sqlite3",
};

export function readNativeBlob(path: string, maxBytes = 24 * 1024 * 1024): Blob | null {
  try {
    const b64 = bridge()?.readFileBase64(path, maxBytes);
    if (!b64) return null;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const mime = MIME_BY_EXT[ext(path)] ?? "application/octet-stream";
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

export const fileUri = (path: string) => {
  if (isNativeRuntime() && !path.startsWith("http://") && !path.startsWith("https://")) {
    const clean = path.startsWith("file://") ? decodeURI(path.slice(7)) : path;
    return localFileStreamUrl(clean);
  }
  return path.startsWith("file://") ? path : `file://${encodeURI(path).replace(/#/g, "%23")}`;
};

export const nativeWriteText = (path: string, content: string) => !!bridge()?.writeTextFile(path, content);
export const nativeMakeDir = (parentPath: string, name: string) => !!bridge()?.makeDir(parentPath, name);
export const nativeRename = (path: string, newName: string) => !!bridge()?.renamePath(path, newName);
export const nativeDelete = (path: string) => !!bridge()?.deletePath(path);
export const nativeCopy = (srcPath: string, destDir: string) => !!bridge()?.copyPath(srcPath, destDir);
export const nativeMove = (srcPath: string, destDir: string) => !!bridge()?.movePath(srcPath, destDir);
export const nativeOpenWith = (path: string, mimeOverride = "") => !!bridge()?.openWith?.(path, mimeOverride);
export const nativeShareFile = (path: string) => !!bridge()?.shareFile?.(path);
export const nativeUpdateMediaSession = (title: string, artist: string, playing: boolean, posMs: number, durMs: number) => {
  try {
    bridge()?.updateMediaPlaybackState?.(title, artist, playing, Math.max(0, Math.round(posMs)), Math.max(0, Math.round(durMs)));
  } catch {
    /* ignore */
  }
};

export function getNativeInstalledApps(): NativeAppEntry[] {
  try {
    const raw = bridge()?.getInstalledApps();
    return raw ? (JSON.parse(raw) as NativeAppEntry[]) : [];
  } catch {
    return [];
  }
}

export const nativeOpenApp = (pkg: string) => !!bridge()?.openApp(pkg);
export const nativeBackupApk = (pkg: string) => bridge()?.backupApk(pkg) ?? "";
export const nativeInstallApk = (path: string) => !!bridge()?.installApk(path);
export const nativeUninstallApp = (pkg: string) => bridge()?.uninstallApp(pkg);
