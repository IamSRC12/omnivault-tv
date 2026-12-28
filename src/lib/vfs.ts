import { BlobReader, BlobWriter, ZipReader, configure } from "@zip.js/zip.js";
import { artUrl } from "./art";
import { downloadCloudFile, listCloudFolder, type CloudEntry, type CloudProvider } from "./cloud";
import {
  getDeviceInfo,
  getNativeStorageStats,
  isNativeRuntime,
  listNativeDir,
  listNativeDirAsync,
  localFileStreamUrl,
  nativeCopy,
  nativeDelete,
  nativeMakeDir,
  nativeMove,
  nativeRename,
  nativeWriteText,
  readNativeBlobFast,
  readNativeText,
} from "./native";
import { createStore, toast } from "./store";
import { ext, synthBytes } from "./util";

configure({ useWebWorkers: false });

export interface VNode {
  id: string;
  name: string;
  parent: string | null;
  dir: boolean;
  size: number;
  mtime: number;
  text?: string;
  /** Lazily resolved data URL or object URL (100% offline). */
  url?: string;
  /** Procedural artwork seed + optional perceptual variant (for real dHash matching). */
  artSeed?: string;
  artVariant?: number;
  blob?: Blob;
  load?: () => Promise<Blob>;
  seed?: string;
  count?: number;
  archive?: boolean;
  traversal?: boolean;
  trashedFrom?: string;
  trashedAt?: number;
  note?: string;
  missingPart?: string;
  /** Marks demo video titles rendered by the offline Canvas cinema engine. */
  demoVideo?: boolean;
  /** Real Android / Fire TV filesystem metadata. */
  realPath?: string;
  realLoaded?: boolean;
  hidden?: boolean;
  /** Real cloud VFS backing metadata. */
  cloudId?: string;
  cloudPath?: string;
  cloudHref?: string;
  cloudProvider?: CloudProvider;
  cloudLoaded?: boolean;
  cloudBadge?: "Live" | "Demo";
}

export const OFFLINE_ART = (seed: string, variant = 0, w = 960, h = 540) => artUrl(seed, variant, w, h);

const HOUR = 3600e3;
const now = Date.now();

export const nodes = new Map<string, VNode>();
const pathIndex = new Map<string, string>();
const childrenMap = new Map<string, Set<string>>();
export const vfsStore = createStore({ v: 0, ejected: false, vaultOpen: false });
const childrenCache = new Map<string, VNode[]>();
export const bump = () => {
  childrenCache.clear();
  vfsStore.set((s) => ({ v: s.v + 1 }));
};
let nid = 1;

function indexNode(node: VNode) {
  const prev = nodes.get(node.id);
  if (prev?.parent && prev.parent !== node.parent) {
    childrenMap.get(prev.parent)?.delete(node.id);
  }
  if (prev?.realPath && prev.realPath !== node.realPath && pathIndex.get(prev.realPath) === node.id) {
    pathIndex.delete(prev.realPath);
  }
  nodes.set(node.id, node);
  if (node.parent) {
    let set = childrenMap.get(node.parent);
    if (!set) {
      set = new Set<string>();
      childrenMap.set(node.parent, set);
    }
    set.add(node.id);
  }
  if (node.realPath) pathIndex.set(node.realPath, node.id);
}

function unindexNode(id: string) {
  const prev = nodes.get(id);
  if (prev?.parent) {
    childrenMap.get(prev.parent)?.delete(id);
  }
  if (prev?.realPath && pathIndex.get(prev.realPath) === id) {
    pathIndex.delete(prev.realPath);
  }
  childrenMap.delete(id);
  nodes.delete(id);
}

type Spec = { n: string; s?: number; k?: Spec[]; age?: number } & Partial<Omit<VNode, "name" | "size">>;

function build(spec: Spec, parent: string | null): string {
  const id = spec.id ?? `n${nid++}`;
  const { n, s, k, age, ...rest } = spec;
  const r = (n.length * 37 + nid * 53) % 900;
  indexNode({
    ...rest,
    id,
    name: n,
    parent,
    dir: spec.dir ?? (!!k && !spec.archive),
    size: s ?? (spec.text != null ? new Blob([spec.text]).size : 0),
    mtime: now - (age ?? 30 + r) * HOUR,
    seed: spec.seed ?? n,
  });
  k?.forEach((c) => build(c, id));
  return id;
}

export const nativeStats = createStore({
  hasUsb: false,
  usbPath: "",
  internalPath: "/storage/emulated/0",
  internalTotal: 0,
  internalUsed: 0,
  internalFree: 0,
  usbTotal: 0,
  usbUsed: 0,
  usbFree: 0,
});

export const PHOTO_SEEDS: string[] = [];

function initRoots() {
  const native = isNativeRuntime();
  const info = native ? getDeviceInfo() : null;
  const intPath = info?.internalPath || "/storage/emulated/0";
  const dlPath = info?.downloadPath || `${intPath}/Download`;

  build({ id: "internal", n: "Internal Storage", dir: true, realPath: native ? intPath : undefined, realLoaded: false }, null);
  build({ id: "downloads", n: "Download", dir: true, realPath: native ? dlPath : undefined, realLoaded: false }, "internal");
  build({ id: "movies", n: "Movies", dir: true, realPath: native ? `${intPath}/Movies` : undefined, realLoaded: false }, "internal");
  build({ id: "music", n: "Music", dir: true, realPath: native ? `${intPath}/Music` : undefined, realLoaded: false }, "internal");
  build({ id: "audiobooks", n: "Audiobooks", dir: true, realPath: native ? `${intPath}/Audiobooks` : undefined, realLoaded: false }, "internal");
  build({ id: "dcim", n: "Pictures", dir: true, realPath: native ? `${intPath}/Pictures` : undefined, realLoaded: false }, "internal");
  build({ id: "docs", n: "Documents", dir: true, realPath: native ? `${intPath}/Documents` : undefined, realLoaded: false }, "internal");

  build({ id: "usb", n: "USB Drive", dir: true, realLoaded: false }, null);
  build({ id: "lan", n: "LAN / SMB", dir: true }, null);
  build({ id: "cloud", n: "Cloud Drives", dir: true }, null);
  build({ id: "archives", n: "Archives", dir: true }, null);
  build({ id: "vault", n: "Encrypted Vault", dir: true, realPath: native ? `${intPath}/.omnivault` : undefined, realLoaded: false }, null);
  build({ id: "root", n: "Root /", dir: true, realPath: native ? "/" : undefined, realLoaded: false }, null);
  build({ id: "trash", n: "Recycle Bin", dir: true }, null);
}

export function refreshNativeStorage() {
  if (!isNativeRuntime()) return;
  const s = getNativeStorageStats();
  if (!s) return;
  nativeStats.set({
    hasUsb: s.hasUsb,
    usbPath: s.usbPath,
    internalPath: s.internalPath || "/storage/emulated/0",
    internalTotal: s.internalTotal,
    internalUsed: s.internalUsed,
    internalFree: s.internalFree,
    usbTotal: s.usbTotal,
    usbUsed: s.usbUsed,
    usbFree: s.usbFree,
  });
  const intNode = nodes.get("internal");
  if (intNode && s.internalPath && intNode.realPath !== s.internalPath) {
    if (intNode.realPath) pathIndex.delete(intNode.realPath);
    indexNode({ ...intNode, realPath: s.internalPath });
  }
  const usbNode = nodes.get("usb");
  if (usbNode) {
    if (usbNode.realPath) pathIndex.delete(usbNode.realPath);
    indexNode({ ...usbNode, realPath: s.hasUsb ? s.usbPath : undefined, realLoaded: false });
  }
  bump();
}

const WELL_KNOWN_IDS = new Map<string, string>();
function registerWellKnown(path: string, id: string) {
  WELL_KNOWN_IDS.set(path.replace(/\/+$/, ""), id);
}

function applyNativeEntries(id: string, n: VNode, entries: Awaited<ReturnType<typeof listNativeDirAsync>>) {
  const norm = n.realPath!.replace(/\/+$/, "");
  if (id === "internal") {
    registerWellKnown(`${norm}/Download`, "downloads");
    registerWellKnown(`${norm}/Movies`, "movies");
    registerWellKnown(`${norm}/Music`, "music");
    registerWellKnown(`${norm}/Audiobooks`, "audiobooks");
    registerWellKnown(`${norm}/Pictures`, "dcim");
    registerWellKnown(`${norm}/Documents`, "docs");
    registerWellKnown(`${norm}/.omnivault`, "vault");
  }
  const existingByPath = new Map<string, VNode>();
  for (const c of children(id)) {
    if (c.realPath) existingByPath.set(c.realPath, c);
  }
  const seen = new Set<string>();
  for (const e of entries) {
    const cleanPath = e.path.replace(/\/+$/, "");
    const knownId = WELL_KNOWN_IDS.get(cleanPath);
    if (knownId && knownId !== id && nodes.has(knownId)) {
      const k = nodes.get(knownId)!;
      if (k.realPath && k.realPath !== e.path) pathIndex.delete(k.realPath);
      indexNode({ ...k, parent: id, name: e.name, mtime: e.mtime || k.mtime, realPath: e.path, count: e.isDir ? e.childCount : k.count });
      seen.add(knownId);
      continue;
    }
    const prev = existingByPath.get(e.path);
    if (prev) {
      indexNode({ ...prev, name: e.name, dir: e.isDir, size: e.size, mtime: e.mtime, hidden: e.hidden, count: e.isDir ? e.childCount : prev.count });
      seen.add(prev.id);
    } else {
      const newId = `n${nid++}`;
      indexNode({
        id: newId,
        name: e.name,
        parent: id,
        dir: e.isDir,
        size: e.size,
        count: e.isDir ? e.childCount : undefined,
        mtime: e.mtime || Date.now(),
        realPath: e.path,
        realLoaded: false,
        hidden: e.hidden,
        archive: /\.(zip|rar|7z|tar|gz|bz2|cab)$/i.test(e.name) && !e.isDir ? true : undefined,
        seed: e.name,
      });
      seen.add(newId);
    }
  }
  for (const c of children(id)) {
    if (!seen.has(c.id) && c.realPath && !["downloads", "movies", "music", "audiobooks", "dcim", "docs", "vault"].includes(c.id)) {
      unindexNode(c.id);
    }
  }
  indexNode({ ...n, realLoaded: true, mtime: Date.now() });
  bump();
}

export async function loadNativeDirAsync(id: string): Promise<boolean> {
  if (!isNativeRuntime()) return false;
  try {
    const n = nodes.get(id);
    if (!n || !n.dir || !n.realPath) return false;
    const entries = await listNativeDirAsync(n.realPath);
    const fresh = nodes.get(id);
    if (!fresh || !fresh.realPath) return false;
    applyNativeEntries(id, fresh, entries);
    return true;
  } catch (err) {
    console.error("loadNativeDirAsync failed", id, err);
    return false;
  }
}

export function loadNativeDir(id: string): boolean {
  if (!isNativeRuntime()) return false;
  try {
    const n = nodes.get(id);
    if (!n || !n.dir || !n.realPath) return false;
    const entries = listNativeDir(n.realPath);
    applyNativeEntries(id, n, entries);
    return true;
  } catch (err) {
    console.error("loadNativeDir failed", id, err);
    return false;
  }
}

export function findOrCreateNativeNode(path: string, name: string, size: number, mtime: number, parentId = "internal"): string {
  const hit = pathIndex.get(path);
  if (hit && nodes.has(hit)) return hit;
  const id = `n${nid++}`;
  indexNode({
    id,
    name,
    parent: parentId,
    dir: false,
    size,
    mtime: mtime || Date.now(),
    realPath: path,
    realLoaded: true,
    seed: name,
  });
  return id;
}

initRoots();

/** Resolve an image preview URL for any VNode (WebView virtual stream on Fire TV, blob/procedural fallback on web). */
export function resolveImageUrl(n: VNode, w = 640, h = 360): string {
  if (n.realPath && isNativeRuntime()) return localFileStreamUrl(n.realPath);
  if (n.url) return n.url;
  if (n.artSeed) return artUrl(n.artSeed, n.artVariant ?? 0, w, h);
  return artUrl(n.seed ?? n.name, n.artVariant ?? 0, w, h);
}

export const VOLUMES = ["internal", "usb", "lan", "cloud", "archives", "vault", "trash"];

export const get = (id: string) => nodes.get(id);
export const children = (id: string): VNode[] => {
  const hit = childrenCache.get(id);
  if (hit) return hit;
  const ids = childrenMap.get(id);
  if (!ids || ids.size === 0) {
    childrenCache.set(id, []);
    return [];
  }
  const arr: VNode[] = [];
  for (const k of ids) {
    const node = nodes.get(k);
    if (node) arr.push(node);
  }
  childrenCache.set(id, arr);
  return arr;
};

export function pathOf(id: string): VNode[] {
  const out: VNode[] = [];
  const seen = new Set<string>();
  let n = nodes.get(id);
  while (n && !seen.has(n.id)) {
    seen.add(n.id);
    out.unshift(n);
    n = n.parent ? nodes.get(n.parent) : undefined;
  }
  return out;
}
export function pathString(id: string) {
  const n = nodes.get(id);
  if (n?.realPath && isNativeRuntime()) return n.realPath;
  return "/" + pathOf(id).map((x) => x.name).join("/");
}
export const rootOf = (id: string) => pathOf(id)[0]?.id ?? "internal";

export function sizeOf(id: string): number {
  const walk = (x: string, seen: Set<string>): number => {
    if (seen.has(x)) return 0;
    seen.add(x);
    const n = nodes.get(x);
    if (!n) return 0;
    if (!n.dir) return n.size;
    return children(x).reduce((a, c) => a + walk(c.id, seen), 0);
  };
  return walk(id, new Set());
}
export function countOf(id: string): number {
  const walk = (x: string, seen: Set<string>): number => {
    if (seen.has(x)) return 0;
    seen.add(x);
    const n = nodes.get(x);
    if (!n) return 0;
    if (!n.dir) return n.count ?? 1;
    return children(x).reduce((a, c) => a + walk(c.id, seen), 0);
  };
  return walk(id, new Set());
}
export function filesUnder(id: string): VNode[] {
  const walk = (x: string, seen: Set<string>): VNode[] => {
    if (seen.has(x)) return [];
    seen.add(x);
    return children(x).flatMap((c) => (c.dir ? walk(c.id, seen) : [c]));
  };
  return walk(id, new Set());
}

export function volumeStats(v: "internal" | "usb") {
  if (isNativeRuntime()) {
    const s = nativeStats.get();
    if (v === "internal") {
      return { total: s.internalTotal, used: s.internalUsed, free: s.internalFree, system: Math.max(0, s.internalUsed - sizeOf("internal")) };
    }
    return { total: s.usbTotal, used: s.usbUsed, free: s.usbFree, system: Math.max(0, s.usbUsed - sizeOf("usb")) };
  }
  const used = sizeOf(v) + children("trash").filter((t) => rootOf(t.trashedFrom ?? "internal") === v).reduce((a, t) => a + sizeOf(t.id), 0);
  const total = Math.max(used, v === "internal" ? 1 : 0);
  return { total, used, free: Math.max(0, total - used), system: 0 };
}

export function uniqueName(dir: string, name: string) {
  const taken = new Set(children(dir).map((c) => c.name));
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [a, b] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 1; ; i++) if (!taken.has(`${a} (${i})${b}`)) return `${a} (${i})${b}`;
}

export function add(parent: string, partial: Partial<VNode> & { name: string }) {
  const id = `n${nid++}`;
  const parentNode = nodes.get(parent);
  let realPath = partial.realPath;
  if (!realPath && isNativeRuntime() && parentNode?.realPath) {
    if (partial.dir) {
      if (nativeMakeDir(parentNode.realPath, partial.name)) {
        realPath = `${parentNode.realPath.replace(/\/+$/, "")}/${partial.name}`;
      }
    } else if (partial.text != null) {
      const target = `${parentNode.realPath.replace(/\/+$/, "")}/${partial.name}`;
      if (nativeWriteText(target, partial.text)) realPath = target;
    }
  }
  indexNode({ dir: false, size: partial.blob?.size ?? 0, mtime: Date.now(), seed: partial.name, ...partial, realPath, id, parent });
  bump();
  return id;
}
export function update(id: string, patch: Partial<VNode>) {
  const n = nodes.get(id);
  if (!n) return;
  let realPath = patch.realPath ?? n.realPath;
  if (isNativeRuntime() && n.realPath && patch.name && patch.name !== n.name && !patch.parent) {
    if (nativeRename(n.realPath, patch.name)) {
      const parentDir = n.realPath.replace(/\/[^/]+$/, "");
      realPath = `${parentDir}/${patch.name}`;
    }
  }
  if (n.realPath && n.realPath !== realPath) pathIndex.delete(n.realPath);
  indexNode({ ...n, ...patch, realPath });
  bump();
}
export function copy(id: string, dest: string, name?: string): string {
  const n = nodes.get(id)!;
  const destNode = nodes.get(dest);
  if (isNativeRuntime() && n.realPath && destNode?.realPath) {
    nativeCopy(n.realPath, destNode.realPath);
    loadNativeDir(dest);
    return add(dest, { ...n, name: name ?? n.name, mtime: Date.now(), realPath: `${destNode.realPath.replace(/\/+$/, "")}/${name ?? n.name}` });
  }
  const nidNew = add(dest, { ...n, name: name ?? n.name, mtime: Date.now(), trashedAt: undefined, trashedFrom: undefined });
  children(id).forEach((c) => copy(c.id, nidNew, c.name));
  return nidNew;
}
export function moveNode(id: string, dest: string, name?: string) {
  const n = nodes.get(id);
  const destNode = nodes.get(dest);
  if (isNativeRuntime() && n?.realPath && destNode?.realPath) {
    if (nativeMove(n.realPath, destNode.realPath)) {
      const targetPath = `${destNode.realPath.replace(/\/+$/, "")}/${name ?? n.name}`;
      update(id, { parent: dest, realPath: targetPath, ...(name ? { name } : {}) });
      refreshNativeStorage();
      return;
    }
  }
  update(id, { parent: dest, ...(name ? { name } : {}) });
}
export function destroy(id: string) {
  const n = nodes.get(id);
  if (isNativeRuntime() && n?.realPath) {
    nativeDelete(n.realPath);
    refreshNativeStorage();
  }
  children(id).forEach((c) => destroy(c.id));
  unindexNode(id);
  bump();
}
export function trash(ids: string[]) {
  ids.forEach((id) => {
    const n = nodes.get(id);
    if (!n || !n.parent) return;
    if (isNativeRuntime() && n.realPath) {
      // On real Fire TV storage, delete permanently when confirmed (free real disk space immediately!)
      nativeDelete(n.realPath);
      unindexNode(id);
      refreshNativeStorage();
      bump();
      return;
    }
    if (rootOf(id) === "trash") destroy(id);
    else update(id, { trashedFrom: n.parent, trashedAt: Date.now(), parent: "trash" });
  });
}
export function restore(id: string) {
  const n = nodes.get(id);
  if (!n) return;
  const dest = n.trashedFrom && nodes.has(n.trashedFrom) ? n.trashedFrom : "downloads";
  update(id, { parent: dest, name: uniqueName(dest, n.name), trashedAt: undefined, trashedFrom: undefined });
}
export function purgeTrash(days: number) {
  children("trash").forEach((t) => {
    if (Date.now() - (t.trashedAt ?? 0) > days * 24 * HOUR) destroy(t.id);
  });
}
export function isWritable(dir: string) {
  const p = pathOf(dir);
  return p.length > 0 && !p.some((n) => n.archive) && !["trash", "root"].includes(p[0].id) && !["lan", "cloud", "archives"].includes(dir);
}

export async function getBlob(n: VNode): Promise<Blob> {
  if (n.blob) return n.blob;
  if (n.realPath && isNativeRuntime()) {
    const b = await readNativeBlobFast(n.realPath);
    if (b) return b;
  }
  if (n.load) return n.load();
  if (n.cloudProvider && n.cloudId && !n.dir) return fetchCloudFileBlob(n.id);
  if (n.text != null) return new Blob([n.text]);
  if (n.artSeed) {
    const dataUrl = artUrl(n.artSeed, n.artVariant ?? 0, 960, 540);
    return await (await fetch(dataUrl)).blob();
  }
  return new Blob([synthBytes(n.seed ?? n.name, n.name) as BlobPart]);
}
export async function getText(n: VNode) {
  if (n.realPath && isNativeRuntime()) {
    return readNativeText(n.realPath);
  }
  return n.text ?? (await (await getBlob(n)).text());
}

/* ---------- Live Cloud VFS Mounts ---------- */

const cloudInflight = new Map<string, Promise<Blob>>();

export function findCloudMount(cloudId: string): VNode | undefined {
  return children("cloud").find((n) => n.cloudId === cloudId && n.cloudBadge === "Live");
}

export function mountCloudEntries(
  parentId: string,
  opts: { cloudProvider: CloudProvider; cloudId: string },
  entries: CloudEntry[],
) {
  // Replace existing children of this live directory cleanly
  for (const c of children(parentId)) {
    destroy(c.id);
  }
  for (const e of entries) {
    add(parentId, {
      name: e.name,
      dir: e.dir,
      size: e.size,
      mtime: e.mtime,
      cloudProvider: opts.cloudProvider,
      cloudId: opts.cloudId,
      cloudPath: e.path,
      cloudHref: e.href,
      cloudLoaded: e.dir ? false : true,
      cloudBadge: "Live",
    });
  }
  update(parentId, { cloudLoaded: true, mtime: Date.now() });
}

export function ensureCloudMount(opts: {
  cloudProvider: CloudProvider;
  cloudId: string;
  name: string;
  rootPath?: string;
  rootHref?: string;
  entries?: CloudEntry[];
}): string {
  const existing = findCloudMount(opts.cloudId);
  const id =
    existing?.id ??
    add("cloud", {
      name: opts.name,
      dir: true,
      cloudProvider: opts.cloudProvider,
      cloudId: opts.cloudId,
      cloudPath: opts.rootPath ?? (opts.cloudProvider === "dropbox" ? "" : opts.cloudProvider === "webdav" ? "" : "root"),
      cloudHref: opts.rootHref ?? "",
      cloudLoaded: false,
      cloudBadge: "Live",
    });
  if (existing && existing.name !== opts.name) {
    update(id, { name: opts.name });
  }
  if (opts.entries) {
    mountCloudEntries(id, { cloudProvider: opts.cloudProvider, cloudId: opts.cloudId }, opts.entries);
  }
  return id;
}

export function removeCloudMount(cloudId: string) {
  const existing = findCloudMount(cloudId);
  if (existing) destroy(existing.id);
}

export async function loadCloudDir(id: string): Promise<boolean> {
  const n = nodes.get(id);
  if (!n || !n.dir || !n.cloudProvider || !n.cloudId) return false;
  const target = n.cloudProvider === "webdav" ? (n.cloudHref || n.cloudPath || "") : (n.cloudPath ?? "");
  const entries = await listCloudFolder(n.cloudProvider, n.cloudId, target);
  mountCloudEntries(id, { cloudProvider: n.cloudProvider, cloudId: n.cloudId }, entries);
  return true;
}

export async function fetchCloudFileBlob(id: string): Promise<Blob> {
  const n = nodes.get(id);
  if (!n) throw new Error("File not found.");
  if (n.blob) return n.blob;
  if (!n.cloudProvider || !n.cloudId) {
    throw new Error("Node is not backed by a live cloud provider.");
  }
  const existing = cloudInflight.get(id);
  if (existing) return existing;
  const target = n.cloudProvider === "webdav" ? (n.cloudHref || n.cloudPath || "") : (n.cloudPath || n.cloudHref || "");
  const p = downloadCloudFile(n.cloudProvider, n.cloudId, target)
    .then((raw) => {
      const mime = raw.type || MIME[ext(n.name)] || "";
      const blob = mime && !raw.type ? new Blob([raw], { type: mime }) : raw;
      const isZip = /\.zip$/i.test(n.name);
      update(id, { blob, size: blob.size || n.size, mtime: Date.now(), ...(isZip ? { archive: true } : {}) });
      return blob;
    })
    .finally(() => {
      cloudInflight.delete(id);
    });
  cloudInflight.set(id, p);
  return p;
}

/** Mount a real ZIP file's entries as child folders, with a `..` traversal guard. */
export async function mountZip(id: string, password?: string) {
  const n = nodes.get(id);
  if (!n || !n.blob || children(id).length) return true;
  const reader = new ZipReader(new BlobReader(n.blob), { password });
  const entries = await reader.getEntries();
  if (entries.some((e) => e.encrypted) && !password) return false;
  const dirs = new Map<string, string>([["", id]]);
  const ensure = (path: string): string => {
    if (dirs.has(path)) return dirs.get(path)!;
    const i = path.lastIndexOf("/");
    const d = add(ensure(i < 0 ? "" : path.slice(0, i)), { name: path.slice(i + 1), dir: true });
    dirs.set(path, d);
    return d;
  };
  for (const e of entries) {
    const clean = e.filename.replace(/\\/g, "/").replace(/\/$/, "");
    if (clean.split("/").includes("..") || clean.startsWith("/")) {
      add(id, { name: clean, size: e.uncompressedSize, traversal: true });
      continue;
    }
    if (e.directory) {
      ensure(clean);
      continue;
    }
    const i = clean.lastIndexOf("/");
    const blob = await e.getData(new BlobWriter(), { password });
    add(ensure(i < 0 ? "" : clean.slice(0, i)), { name: clean.slice(i + 1), blob, size: blob.size });
  }
  await reader.close();
  return true;
}

const MIME: Record<string, string> = { pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", jpg: "image/jpeg", png: "image/png", svg: "image/svg+xml" };

export function ingestFiles(files: FileList | File[], dest = "downloads") {
  const ids = Array.from(files).map((f) => {
    const blob = f.type ? f : new Blob([f], { type: MIME[ext(f.name)] ?? "" });
    const zip = /\.zip$/i.test(f.name);
    return add(dest, { name: uniqueName(dest, f.name), blob, size: f.size, mtime: Date.now(), archive: zip || undefined, note: "dropped" });
  });
  if (ids.length) toast(`Added ${ids.length} file${ids.length > 1 ? "s" : ""} to Download`);
  return ids;
}
