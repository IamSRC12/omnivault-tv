import { BlobReader, BlobWriter, ZipReader, configure } from "@zip.js/zip.js";
import { artUrl } from "./art";
import { downloadCloudFile, listCloudFolder, type CloudEntry, type CloudProvider } from "./cloud";
import { createStore, toast } from "./store";
import { ext, makePdf, synthBytes } from "./util";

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
  /** Real cloud VFS backing metadata. */
  cloudId?: string;
  cloudPath?: string;
  cloudHref?: string;
  cloudProvider?: CloudProvider;
  cloudLoaded?: boolean;
  cloudBadge?: "Live" | "Demo";
}

/** 100% offline deterministic procedural artwork helper. */
export const OFFLINE_ART = (seed: string, variant = 0, w = 960, h = 540) => artUrl(seed, variant, w, h);

const MB = 1e6;
const GB = 1e9;
const HOUR = 3600e3;
const now = Date.now();

export const nodes = new Map<string, VNode>();
export const vfsStore = createStore({ v: 0, ejected: false, vaultOpen: false });
export const bump = () => vfsStore.set((s) => ({ v: s.v + 1 }));
let nid = 1;

type Spec = { n: string; s?: number; k?: Spec[]; age?: number } & Partial<Omit<VNode, "name" | "size">>;

function build(spec: Spec, parent: string | null): string {
  const id = spec.id ?? `n${nid++}`;
  const { n, s, k, age, ...rest } = spec;
  const r = (n.length * 37 + nid * 53) % 900;
  nodes.set(id, {
    ...rest,
    id,
    name: n,
    parent,
    dir: !!k && !spec.archive,
    size: s ?? (spec.text != null ? new Blob([spec.text]).size : 0),
    mtime: now - (age ?? 30 + r) * HOUR,
    seed: spec.seed ?? n,
  });
  k?.forEach((c) => build(c, id));
  return id;
}

const srt = `1
00:00:02,000 --> 00:00:06,000
The signal is older than we thought.

2
00:00:08,000 --> 00:00:12,500
Then we follow it out past the last relay.

3
00:00:14,000 --> 00:00:19,000
Every hour down there costs us years up here.

4
00:00:22,000 --> 00:00:27,000
So we make each minute count.
`;

const code = `// OmniVault sample: resumable chunk verifier
export async function verifyChunk(chunk, expected) {
  const digest = await crypto.subtle.digest("SHA-256", chunk);
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return hex === expected; // retry only this chunk on mismatch
}
`;

const html = `<!doctype html>
<html>
<head><style>body{font-family:sans-serif;background:#15161b;color:#fff;padding:32px}h1{color:#E5A952}</style></head>
<body>
  <h1>Living Room NAS</h1>
  <p>This page is previewed in a sandboxed frame. Scripts are blocked.</p>
  <ul><li>Movies</li><li>Music</li><li>Backups</li></ul>
</body>
</html>
`;

const sql = `CREATE TABLE movies(id INTEGER PRIMARY KEY, title TEXT, year INT, quality TEXT, size_gb REAL, watched INT);
INSERT INTO movies(title,year,quality,size_gb,watched) VALUES
('Interstellar',2014,'4K HDR',22.4,0),('Arrival',2016,'4K',14.1,1),('Dune',2021,'4K HDR',19.8,1),('Gravity',2013,'1080p',7.9,1),
('Moon',2009,'1080p',6.2,0),('Sunshine',2007,'1080p',8.8,0),('Solaris',1972,'1080p',11.3,0),('Contact',1997,'4K',17.6,1),
('Ad Astra',2019,'4K',13.2,0),('The Martian',2015,'4K HDR',16.9,1),('Oblivion',2013,'4K',12.0,0),('Passengers',2016,'1080p',7.1,1),
('Europa Report',2013,'720p',3.4,0),('Prometheus',2012,'4K',15.5,1),('2001',1968,'4K HDR',24.0,1),('Ex Machina',2014,'1080p',8.1,1);
CREATE TABLE playback(movie_id INT, position_s INT, updated TEXT);
INSERT INTO playback VALUES (1,5520,'2025-01-12 21:14'),(2,6900,'2025-01-02 19:40'),(5,610,'2024-12-20 23:05');
CREATE TABLE devices(name TEXT, ip TEXT, trusted INT);
INSERT INTO devices VALUES ('Pixel 9','192.168.1.23',1),('MacBook Air','192.168.1.31',1),('Unknown','192.168.1.77',0);`;

const pdfText = makePdf([
  ["OmniVault Quick Guide", "Arrows move focus. OK selects. Back returns.", "Hold Enter or press M for context actions.", "Press Space or P to QuickLook any file.", "Tab switches between the two file panes."],
  ["Transfers", "Devices are found by mDNS, then UDP broadcast,", "then manual IP:Port or QR code.", "Chunks are verified with SHA-256 and resume after drops."],
  ["Privacy", "No ads. No trackers. No unsolicited media scanning.", "Vault files use Argon2id and AES-256-GCM."],
]);

export const PHOTO_SEEDS = [
  "moonlit_ridge",
  "dawn_peaks",
  "zermatt_stars",
  "milkyway",
  "night_clouds",
  "sunset_range",
  "starlit_snow",
  "dolomites",
];

const photos: Spec[] = PHOTO_SEEDS.map((name, i) => ({
  n: `${name}.jpg`,
  s: (3.1 + i * 0.4) * MB,
  artSeed: name,
  artVariant: 0,
  age: i * 7 + 2,
}));
// Perceptually similar edited/duplicate shots for real 64-bit dHash clustering
photos.push({ n: "dawn_peaks_edited.jpg", s: 2.2 * MB, artSeed: "dawn_peaks", artVariant: 1, age: 40 });
photos.push({ n: "milkyway (1).jpg", s: 1.9 * MB, artSeed: "milkyway", artVariant: 2, age: 300 });

const interstellar: Spec = { id: "interstellar", n: "Interstellar (2014) 4K HDR.mkv", s: 22.4 * GB, age: 80, demoVideo: true, artSeed: "interstellar-cinema" };

function seed() {
  build({ id: "internal", n: "Internal Storage", k: [
    { id: "movies", n: "Movies", k: [
      interstellar,
      { id: "srt-int", n: "Interstellar (2014) 4K HDR.en.srt", text: srt },
      { n: "Ocean Planet - Drone 4K.mp4", s: 1.8 * GB, demoVideo: true, artSeed: "ocean-planet-4k", age: 5 },
      { n: "Coastline Study HDR.mp4", s: 940 * MB, demoVideo: true, artSeed: "coastline-hdr", age: 50 },
      { n: "Arrival (2016) 4K.mkv", s: 14.1 * GB, demoVideo: true, artSeed: "arrival-2016" },
      { n: "Moon (2009) 1080p.mp4", s: 6.2 * GB, demoVideo: true, artSeed: "moon-2009", age: 900 },
    ]},
    { id: "music", n: "Music", k: [
      { n: "Golden Hour.flac", s: 38 * MB },
      { n: "Tidal Drift.flac", s: 41 * MB },
      { n: "Low Orbit.mp3", s: 9 * MB },
      { n: "Night Relay.mp3", s: 8 * MB },
      { n: "Quiet Signal.flac", s: 36 * MB },
      { n: "Golden Hour.lrc", text: "[00:00.00]Golden Hour\n[00:02.50]Slow light across the floor\n[00:06.00]Nothing left to hurry for\n[00:10.00]Warm glass on the window frame\n[00:14.00]Every evening sounds the same\n[00:18.00]Hold it, hold it, golden hour\n[00:22.00]Turning softer, losing power\n[00:26.00]Stay a little, stay" },
    ]},
    { id: "audiobooks", n: "Audiobooks", k: [
      { n: "The Long Voyage - Ch 01.m4b", s: 120 * MB },
      { n: "The Long Voyage - Ch 02.m4b", s: 131 * MB },
    ]},
    { id: "downloads", n: "Download", k: [
      { n: "SmartTube_stable.apk", s: 24 * MB, age: 3 },
      { n: "MediaKit_split.apks", s: 68 * MB, age: 1200 },
      { n: "OmniVault Guide.pdf", text: pdfText, age: 12 },
      { n: "corrupted_sample.pdf", text: "%PDF-1.7\n%\u0000\u0001 truncated stream <<<< 9 9 obj (broken", age: 14 },
      { id: "dl-zip", n: "vacation_pack.zip", s: 420 * MB, archive: true, k: [
        { n: "photos", k: [{ n: "dawn.jpg", s: 3 * MB, artSeed: "dawn_peaks", artVariant: 0 }, { n: "ridge.jpg", s: 2 * MB, artSeed: "moonlit_ridge", artVariant: 0 }] },
        { n: "itinerary.txt", text: "Day 1: Zermatt\nDay 2: Dolomites\nDay 3: Home\n" },
        { n: "../../system/build.prop", s: 4096, traversal: true },
      ]},
      { n: "old_firmware_2023.bin", s: 2.1 * GB, age: 24 * 420 },
      { n: "setup_bundle_old.apk", s: 310 * MB, age: 24 * 200 },
      { n: "lecture_recording.mp4", s: 3.3 * GB, age: 24 * 190, seed: "lecture", demoVideo: true, artSeed: "lecture-recording" },
      { n: "lecture_recording (copy).mp4", s: 3.3 * GB, age: 24 * 150, seed: "lecture", demoVideo: true, artSeed: "lecture-recording" },
      { n: "notes.txt", text: "Shortcodes: 78421 (player), 12345 (launcher), 55010 (speedtest)\nVault demo PIN: 1234\n", age: 2 },
    ]},
    { id: "dcim", n: "Pictures", k: [
      ...photos,
      { n: "Camera Roll", s: 0, k: [{ n: "IMG_batch_2024.dng", s: 8.4 * GB, count: 2480 }] },
    ]},
    { id: "docs", n: "Documents", k: [
      { n: "library.db", text: sql, note: "sql-script" },
      { n: "verify.js", text: code },
      { n: "nas.html", text: html },
      { n: "settings.json", text: '{\n  "theme": "Liquid Glass Obsidian",\n  "overscan": 4.2,\n  "rtl": false\n}\n' },
      { n: "episode_01.mkv", s: 1.4 * GB, demoVideo: true, artSeed: "episode-01" },
      { n: "episode_02.mkv", s: 1.5 * GB, demoVideo: true, artSeed: "episode-02" },
      { n: "IMG 001 final.txt", text: "a" },
      { n: "IMG 002 final.txt", text: "b" },
      { n: "IMG 003 final.txt", text: "c" },
      { n: "thumbs_locked.db", s: 12 * MB, note: "locked" },
      { n: ".hidden_config", text: "debug=false\n" },
    ]},
    { id: "empty1", n: "Empty Folder", k: [] },
    { id: "empty2", n: "tmp_extract", k: [] },
    { id: "cache", n: ".cache", k: [{ n: "thumbnails.cache", s: 1.3 * GB }, { n: "stream_buffer.tmp", s: 860 * MB }, { n: "http.tmp", s: 340 * MB }] },
  ] }, null);

  build({ id: "usb", n: "USB Drive", k: [
    { n: "Films", k: [
      { n: "Sunshine (2007).mkv", s: 8.8 * GB, demoVideo: true, artSeed: "sunshine-2007" },
      { n: "Solaris (1972).mkv", s: 11.3 * GB, demoVideo: true, artSeed: "solaris-1972" },
      { n: "Contact (1997) 4K.mkv", s: 9.6 * GB, demoVideo: true, artSeed: "contact-1997" },
    ]},
    { n: "Backups", k: [
      { n: "apps_backup.zip", s: 1.2 * GB, archive: true, k: [{ n: "launcher.apk", s: 18 * MB }, { n: "player.apk", s: 44 * MB }] },
      { n: "lecture_recording.mp4", s: 3.3 * GB, seed: "lecture", demoVideo: true, artSeed: "lecture-recording" },
    ]},
    { n: "Photos", k: [{ n: "dolomites.jpg", s: (3.1 + 7 * 0.4) * MB, artSeed: "dolomites", artVariant: 0, seed: "dolomites.jpg" }] },
    { n: "autorun_readme.txt", text: "FAT32 / exFAT / NTFS volumes mount automatically.\n" },
  ] }, null);

  build({ id: "lan", n: "LAN / SMB", k: [
    { n: "NAS-Living (SMB3)", k: [
      { n: "media", k: [
        { n: "Gravity (2013) 1080p.mp4", s: 7.9 * GB, demoVideo: true, artSeed: "gravity-2013" },
        { n: "family_2019.mp4", s: 2.4 * GB, demoVideo: true, artSeed: "family-2019" },
      ]},
      { n: "shared_notes.txt", text: "NAS share. Streams play directly without copying.\n" },
    ]},
    { n: "Office-PC (SFTP)", k: [{ n: "project.tar", s: 88 * MB, archive: true, k: [{ n: "README.md", text: "# Project\nTAR mounted as folder.\n" }, { n: "main.py", text: "print('hello tv')\n" }] }] },
    { n: "Router (DLNA)", k: [{ n: "Morning Radio.mp3", s: 12 * MB }] },
  ] }, null);

  build({ id: "cloud", n: "Cloud Drives", k: [
    { n: "Google Drive", cloudBadge: "Demo", k: [{ n: "Shared Drives", k: [{ n: "Team Roadmap.pdf", text: makePdf([["Team Roadmap", "Q1: Dual pane polish", "Q2: Cloud reconnect"]]) }] }, { n: "scan_receipt.jpg", s: 1.1 * MB, artSeed: "starlit_snow", artVariant: 0 }] },
    { n: "OneDrive", cloudBadge: "Demo", k: [{ n: "budget.csv", text: "item,cost\nUSB drive,18\nHDMI cable,9\n" }] },
    { n: "Dropbox", cloudBadge: "Demo", k: [{ n: "shared_album", k: [{ n: "stars.jpg", s: 2 * MB, artSeed: "zermatt_stars", artVariant: 0 }] }] },
    { n: "Nextcloud", cloudBadge: "Demo", k: [{ n: "todo.md", text: "- [ ] Back up TV\n- [x] Install player\n" }] },
  ] }, null);

  build({ id: "archives", n: "Archives", k: [
    { n: "photos_2022.7z", s: 610 * MB, archive: true, k: [{ n: "snow.jpg", s: 3 * MB, artSeed: "starlit_snow", artVariant: 0 }, { n: "index.txt", text: "7z mounted as folder\n" }] },
    { n: "driver_pack.rar", s: 120 * MB, archive: true, k: [{ n: "setup.inf", text: "[Version]\nSignature=demo\n" }] },
    { n: "firmware.cab", s: 40 * MB, archive: true, k: [{ n: "payload.bin", s: 39 * MB }] },
    { n: "logs.tar.gz", s: 4 * MB, archive: true, k: [{ n: "device.log", text: "I/OmniVault: foreground service started\nI/OmniVault: wakelock acquired\n" }] },
    { n: "dump.bz2", s: 9 * MB, archive: true, k: [{ n: "dump.sql", text: sql }] },
    { n: "series.part1.rar", s: 700 * MB, archive: true, missingPart: "series.part3.rar", k: [{ n: "series_s01.mkv", s: 2.1 * GB, demoVideo: true, artSeed: "series-s01" }] },
    { n: "series.part2.rar", s: 700 * MB, note: "volume" },
  ] }, null);

  build({ id: "vault", n: "Encrypted Vault", k: [
    { n: "passport_scan.jpg", s: 2.4 * MB, artSeed: "night_clouds", artVariant: 0 },
    { n: "recovery_codes.txt", text: "7F3K-99QA\nL2MD-08XZ\nQ1RT-5H6N\n" },
    { n: "tax_2024.pdf", text: makePdf([["Private Tax Summary", "This document is stored encrypted."]]) },
  ] }, null);

  build({ id: "root", n: "Root /", k: [
    { n: "system", k: [{ n: "build.prop", text: "ro.product.model=AFTKA\nro.build.version.sdk=34\n" }, { n: "app", k: [] }] },
    { n: "vendor", k: [] },
    { n: "data", k: [{ n: "local", k: [{ n: "tmp", k: [] }] }] },
  ] }, null);

  build({ id: "trash", n: "Recycle Bin", k: [
    { n: "blurry_photo.jpg", s: 2 * MB, artSeed: "night_clouds", artVariant: 1, trashedFrom: "dcim", trashedAt: now - 3 * 24 * HOUR },
    { n: "old_episode.mkv", s: 1.1 * GB, trashedFrom: "downloads", trashedAt: now - 9 * 24 * HOUR, demoVideo: true, artSeed: "old-episode" },
  ] }, null);
}
seed();

/** Resolve an image preview URL for any VNode (100% offline: blob URL or deterministic Canvas art). */
export function resolveImageUrl(n: VNode, w = 640, h = 360): string {
  if (n.url) return n.url;
  if (n.artSeed) return artUrl(n.artSeed, n.artVariant ?? 0, w, h);
  return artUrl(n.seed ?? n.name, n.artVariant ?? 0, w, h);
}

export const VOLUMES = ["internal", "usb", "lan", "cloud", "archives", "vault", "trash"];

export const get = (id: string) => nodes.get(id);
export const children = (id: string) => [...nodes.values()].filter((n) => n.parent === id);

export function pathOf(id: string): VNode[] {
  const out: VNode[] = [];
  let n = nodes.get(id);
  while (n) {
    out.unshift(n);
    n = n.parent ? nodes.get(n.parent) : undefined;
  }
  return out;
}
export function pathString(id: string) {
  return "/" + pathOf(id).map((n) => n.name).join("/");
}
export const rootOf = (id: string) => pathOf(id)[0]?.id ?? "internal";

export function sizeOf(id: string): number {
  const n = nodes.get(id);
  if (!n) return 0;
  if (!n.dir) return n.size;
  return children(id).reduce((a, c) => a + sizeOf(c.id), 0);
}
export function countOf(id: string): number {
  const n = nodes.get(id);
  if (!n) return 0;
  if (!n.dir) return n.count ?? 1;
  return children(id).reduce((a, c) => a + countOf(c.id), 0);
}
export function filesUnder(id: string): VNode[] {
  return children(id).flatMap((c) => (c.dir ? filesUnder(c.id) : [c]));
}

/* Volume capacity: baseline = system + apps so totals match the hardware */
const CAP: Record<string, { total: number; used: number }> = { internal: { total: 128, used: 78 }, usb: { total: 64, used: 34 } };
const base: Record<string, number> = {};
const trashOn = (vol: string) => children("trash").filter((t) => rootOf(t.trashedFrom ?? "internal") === vol).reduce((a, t) => a + sizeOf(t.id), 0);
for (const v of Object.keys(CAP)) base[v] = CAP[v].used * GB - sizeOf(v) - trashOn(v);

export function volumeStats(v: "internal" | "usb") {
  const used = base[v] + sizeOf(v) + trashOn(v);
  return { total: CAP[v].total * GB, used, free: CAP[v].total * GB - used, system: base[v] };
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
  nodes.set(id, { dir: false, size: partial.blob?.size ?? 0, mtime: Date.now(), seed: partial.name, ...partial, id, parent });
  bump();
  return id;
}
export function update(id: string, patch: Partial<VNode>) {
  const n = nodes.get(id);
  if (n) nodes.set(id, { ...n, ...patch });
  bump();
}
export function copy(id: string, dest: string, name?: string): string {
  const n = nodes.get(id)!;
  const nidNew = add(dest, { ...n, name: name ?? n.name, mtime: Date.now(), trashedAt: undefined, trashedFrom: undefined });
  children(id).forEach((c) => copy(c.id, nidNew, c.name));
  return nidNew;
}
export function moveNode(id: string, dest: string, name?: string) {
  update(id, { parent: dest, ...(name ? { name } : {}) });
}
export function destroy(id: string) {
  children(id).forEach((c) => destroy(c.id));
  nodes.delete(id);
  bump();
}
export function trash(ids: string[]) {
  ids.forEach((id) => {
    const n = nodes.get(id);
    if (!n || !n.parent) return;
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
