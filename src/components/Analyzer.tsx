import { useEffect, useMemo, useState } from "react";
import {
  AppWindow,
  Archive,
  ChevronRight,
  Database,
  Eye,
  File,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Package,
  Power,
  Search,
  Trash2,
} from "lucide-react";
import { Btn, Ltr, Modal, Screen, Seg } from "@/components/ui";
import { dHashFromUrl, dHashOfSeed, hamming } from "@/lib/art";
import { go, toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { children, filesUnder, get, pathString, resolveImageUrl, restore, sizeOf, trash, vfsStore, volumeStats, VNode } from "@/lib/vfs";
import { ext, fmtDate, fmtSize, kindOf, sha256hex, synthBytes } from "@/lib/util";
import { ApkInspector, apps, type AppInfo } from "@/tabs/Apps";

interface Item { id: string; label: string; size: number; dir: boolean }
interface Rect extends Item { x: number; y: number; w: number; h: number }

export function squarify(items: Item[], W: number, H: number): Rect[] {
  const total = items.reduce((a, i) => a + i.size, 0);
  const list = items.filter((i) => i.size > 0).sort((a, b) => b.size - a.size).map((i) => ({ ...i, area: (i.size / total) * W * H }));
  const out: Rect[] = [];
  let x = 0, y = 0, w = W, h = H, i = 0;
  const worst = (row: typeof list, side: number) => {
    const s = row.reduce((a, r) => a + r.area, 0);
    return Math.max(...row.map((r) => Math.max((side * side * r.area) / (s * s), (s * s) / (side * side * r.area))));
  };
  while (i < list.length) {
    const side = Math.min(w, h);
    const row = [list[i++]];
    while (i < list.length && worst([...row, list[i]], side) <= worst(row, side)) row.push(list[i++]);
    const s = row.reduce((a, r) => a + r.area, 0);
    const thick = s / side;
    let o = 0;
    for (const r of row) {
      const len = r.area / thick;
      out.push(w >= h ? { ...r, x, y: y + o, w: thick, h: len } : { ...r, x: x + o, y, w: len, h: thick });
      o += len;
    }
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
  }
  return out;
}

function Treemap({ vol }: { vol: string }) {
  const [dir, setDir] = useState(vol);
  const { units } = theme.use();
  useEffect(() => setDir(vol), [vol]);
  const items: Item[] = children(dir).map((c) => ({ id: c.id, label: c.name, size: sizeOf(c.id), dir: c.dir }));
  if (dir === vol && (vol === "internal" || vol === "usb")) items.push({ id: "sys", label: vol === "usb" ? "Other data" : "System & apps", size: volumeStats(vol).system, dir: false });
  const rects = squarify(items.filter((i) => i.size > Math.max(1, items.reduce((a, b) => a + b.size, 0) * 0.004)), 100, 46);
  const crumbs: VNode[] = [];
  for (let n = get(dir); n; n = n.parent ? get(n.parent) : undefined) crumbs.unshift(n);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex items-center gap-1">
        {crumbs.map((c, i) => (
          <span key={c.id} className="flex items-center gap-1">
            {i > 0 && <ChevronRight size={12} />}
            <Btn sm onClick={() => setDir(c.id)}>{c.name}</Btn>
          </span>
        ))}
      </div>
      <div className="relative min-h-0 flex-1" dir="ltr">
        {rects.map((r, i) => (
          <button
            key={r.id}
            data-autofocus={i === 0 || undefined}
            onClick={() => (r.dir ? setDir(r.id) : toast(`${r.label} · ${fmtSize(r.size, units)}`))}
            className="absolute overflow-hidden border-2 border-canvas p-2 text-start focus:z-10 focus:border-ring"
            style={{ left: `${r.x}%`, top: `${(r.y / 46) * 100}%`, width: `${r.w}%`, height: `${(r.h / 46) * 100}%`, borderRadius: 10, background: r.id === "sys" ? "var(--fill)" : `color-mix(in srgb, var(--accent) ${Math.max(14, 62 - i * 9)}%, var(--solid))` }}
            aria-label={`${r.label} ${fmtSize(r.size)}`}
          >
            {r.w > 7 && r.h > 6 && (
              <>
                <span className="block truncate text-[0.92rem] font-bold">{r.label}</span>
                <span className="mono block text-[0.78rem] opacity-75">{fmtSize(r.size, units)}</span>
              </>
            )}
          </button>
        ))}
        {!rects.length && <div className="p-8 text-center text-muted">Nothing here</div>}
      </div>
    </div>
  );
}

const bytesOf = async (n: VNode) => (n.blob ? new Uint8Array(await n.blob.slice(0, 32e6).arrayBuffer()) : n.text != null ? new TextEncoder().encode(n.text) : synthBytes(n.seed ?? n.name, `x.${ext(n.name)}`, 98304));

type Keep = "Newest" | "Oldest" | "Internal first" | "Shortest path";
interface Group { key: string; items: VNode[] }

async function findDuplicates(vols: string[], log: (s: string) => void) {
  const all = vols.flatMap(filesUnder).filter((f) => f.size > 0 && !f.traversal);
  const by = (list: VNode[], key: (n: VNode) => Promise<string>) =>
    Promise.all(list.map(async (n) => [await key(n), n] as const)).then((pairs) => {
      const m = new Map<string, VNode[]>();
      pairs.forEach(([k, n]) => m.set(k, [...(m.get(k) ?? []), n]));
      return [...m.values()].filter((g) => g.length > 1);
    });
  const s1 = await by(all, async (n) => String(n.size));
  log(`Stage 1 · size: ${s1.flat().length} of ${all.length} candidates`);
  const s2 = (await Promise.all(s1.map((g) => by(g, async (n) => sha256hex((await bytesOf(n)).subarray(0, 65536)))))).flat();
  log(`Stage 2 · 64 KB partial hash: ${s2.flat().length} candidates`);
  const groups: Group[] = [];
  for (const g of s2) {
    const full = await by(g, async (n) => sha256hex(await bytesOf(n)));
    for (const f of full) groups.push({ key: sha256hex(await bytesOf(f[0])).slice(0, 12), items: f });
  }
  log(`Stage 3 · full SHA-256: ${groups.length} duplicate set${groups.length === 1 ? "" : "s"} confirmed`);
  return groups;
}

function PreviewImage({ node }: { node: VNode }) {
  const [url, setUrl] = useState(() => (node.blob ? "" : resolveImageUrl(node, 640, 360)));
  useEffect(() => {
    if (!node.blob) {
      setUrl(resolveImageUrl(node, 640, 360));
      return;
    }
    const u = URL.createObjectURL(node.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [node.id, node.blob]);
  return url ? <img src={url} alt={node.name} className="rounded-xl" /> : null;
}

type Bucket = "Large Files" | "Old Downloads" | "Empty Folders" | "Temp Caches" | "APKs" | "Duplicates" | "Similar Photos";

function Cleanup({ vol }: { vol: string }) {
  vfsStore.use();
  const { units, dateFormat } = theme.use();
  const [bucket, setBucket] = useState<Bucket>("Large Files");
  const [sel, setSel] = useState<string[]>([]);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [keep, setKeep] = useState<Keep>("Newest");
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<VNode | null>(null);
  const [busy, setBusy] = useState(false);

  const allDirs = (id: string): VNode[] => children(id).filter((c) => c.dir).flatMap((c) => [c, ...allDirs(c.id)]);
  const files = filesUnder(vol);
  const lists: Record<string, () => VNode[]> = {
    "Large Files": () => files.filter((f) => f.size >= 1e9).sort((a, b) => b.size - a.size),
    "Old Downloads": () => files.filter((f) => pathString(f.id).includes("/Download/") && Date.now() - f.mtime > 90 * 864e5),
    "Empty Folders": () => allDirs(vol).filter((d) => !children(d.id).length),
    "Temp Caches": () => files.filter((f) => /\.(tmp|cache)$/i.test(f.name) || pathString(f.id).includes("/.cache/")),
    APKs: () => files.filter((f) => kindOf(f.name) === "apk"),
  };
  const grouped = bucket === "Duplicates" || bucket === "Similar Photos";

  const autoSelect = (g: Group[], rule: Keep) =>
    g.flatMap((x) => {
      const sorted = [...x.items].sort((a, b) =>
        rule === "Newest" ? b.mtime - a.mtime : rule === "Oldest" ? a.mtime - b.mtime : rule === "Shortest path" ? pathString(a.id).length - pathString(b.id).length : Number(pathString(b.id).startsWith("/Internal")) - Number(pathString(a.id).startsWith("/Internal")),
      );
      return sorted.slice(1).map((n) => n.id);
    });

  const scan = async (b: Bucket) => {
    setBusy(true);
    setLog([]);
    setGroups(null);
    const vols = vol === "internal" ? ["internal", "usb"] : [vol];
    let out: Group[] = [];
    if (b === "Duplicates") {
      out = await findDuplicates(vols, (s) => setLog((l) => [...l, s]));
    } else {
      const photos = vols.flatMap(filesUnder).filter((f) => kindOf(f.name) === "image");
      setLog([`Computing offline 64-bit dHash for ${photos.length} photos…`]);
      const hashed: { n: VNode; h: string }[] = [];
      let failed = 0;
      for (const n of photos) {
        try {
          if (n.blob) {
            const u = URL.createObjectURL(n.blob);
            hashed.push({ n, h: await dHashFromUrl(u) });
            URL.revokeObjectURL(u);
          } else {
            hashed.push({ n, h: dHashOfSeed(n.artSeed ?? n.seed ?? n.name, n.artVariant ?? 0) });
          }
        } catch {
          failed++;
        }
      }
      const used = new Set<string>();
      for (const a of hashed) {
        if (used.has(a.n.id)) continue;
        const near = hashed.filter((x) => !used.has(x.n.id) && hamming(a.h, x.h) <= 8);
        if (near.length > 1) {
          near.forEach((x) => used.add(x.n.id));
          out.push({ key: `max distance ${Math.max(...near.map((x) => hamming(a.h, x.h)))} bits`, items: near.map((x) => x.n) });
        }
      }
      setLog((l) => [...l, `${out.length} similar group${out.length === 1 ? "" : "s"} (Hamming ≤ 8)${failed ? ` · ${failed} unreadable` : ""}`]);
    }
    setGroups(out);
    setSel(autoSelect(out, keep));
    setBusy(false);
  };

  const pick = (b: Bucket) => {
    setBucket(b);
    setSel([]);
    if (b === "Duplicates" || b === "Similar Photos") scan(b);
  };
  const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const valid = sel.filter((id) => get(id) && get(id)!.parent !== "trash");
  const total = valid.reduce((a, id) => a + sizeOf(id), 0);
  const Row = (n: VNode) => (
    <div key={n.id} className="flex items-center gap-1">
      <button role="checkbox" aria-checked={sel.includes(n.id)} onClick={() => toggle(n.id)} className="f-row flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-1.5 text-start">
        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${sel.includes(n.id) ? "border-accent bg-accent !text-black" : "border-muted"} text-[0.78rem] font-bold`}>{sel.includes(n.id) ? "✓" : ""}</span>
        <span className="min-w-0 flex-1">
          <Ltr className="block truncate text-[0.92rem] font-semibold">{n.name}</Ltr>
          <Ltr className="block truncate text-[0.75rem] text-muted">{pathString(n.parent!)} · {fmtDate(n.mtime, dateFormat)}</Ltr>
        </span>
        <span className="mono text-[0.86rem]">{fmtSize(sizeOf(n.id), units)}</span>
      </button>
      <Btn sm onClick={() => setPreview(n)}>Preview</Btn>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <Seg value={bucket} options={["Large Files", "Old Downloads", "Empty Folders", "Temp Caches", "APKs", "Duplicates", "Similar Photos"] as const} onChange={pick} />
      {grouped && (
        <div className="flex flex-wrap items-center gap-3">
          <Seg label="Smart Keep" value={keep} options={["Newest", "Oldest", "Internal first", "Shortest path"] as const} onChange={(k) => { setKeep(k); if (groups) setSel(autoSelect(groups, k)); }} />
          <span className="mono text-[0.78rem] text-muted">{log.join("  →  ")}</span>
        </div>
      )}
      <div className="card min-h-0 flex-1 overflow-auto p-2">
        {busy && <div className="p-6 text-center text-muted">Scanning…</div>}
        {!grouped && lists[bucket]().map(Row)}
        {!grouped && !lists[bucket]().length && <div className="p-6 text-center text-muted">Nothing to clean in this bucket 🎉</div>}
        {grouped &&
          groups?.map((g, i) => (
            <div key={i} className="mb-2 border-b border-line pb-2">
              <div className="mono px-3 text-[0.78rem] text-accent">{bucket === "Duplicates" ? `SHA-256 ${g.key}…` : g.key}</div>
              {g.items.filter((n) => get(n.id)?.parent !== "trash").map(Row)}
            </div>
          ))}
      </div>
      <div className="flex items-center gap-3">
        <span className="text-[0.92rem] text-ink2">{valid.length} selected · <span className="mono text-accent">{fmtSize(total, units)}</span></span>
        <span className="flex-1" />
        {!grouped && <Btn sm onClick={() => setSel(lists[bucket]().map((n) => n.id))}>Select all</Btn>}
        <Btn sm onClick={() => setSel([])}>Clear</Btn>
        <Btn kind="solid" disabled={!valid.length} onClick={() => setConfirm(true)}><Trash2 size={14} /> Review & delete</Btn>
      </div>
      {confirm && (
        <Modal title={`Move ${valid.length} items to Recycle Bin?`} sub={`${fmtSize(total, units)} · restorable for ${theme.get().trashDays} days`} onClose={() => setConfirm(false)} width={560}
          footer={<><Btn data-autofocus onClick={() => setConfirm(false)}>Cancel</Btn><Btn kind="solid" onClick={() => { const ids = [...valid]; trash(ids); setSel([]); setConfirm(false); toast("Moved to Recycle Bin", [{ label: "Undo", run: () => ids.forEach(restore) }]); }}>Delete</Btn></>}>
          {valid.map((id) => <Ltr key={id} className="mono block truncate text-[0.86rem]">{pathString(id)}</Ltr>)}
        </Modal>
      )}
      {preview && (
        <Modal title={preview.name} sub={<Ltr>{pathString(preview.id)}</Ltr>} onClose={() => setPreview(null)} width={520}>
          {kindOf(preview.name) === "image" ? (
            <PreviewImage node={preview} />
          ) : (
            <div className="mono text-[0.92rem]">{kindOf(preview.name)} · {fmtSize(sizeOf(preview.id), units)} · {preview.dir ? "empty folder" : `.${ext(preview.name)}`}{preview.text ? <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-ink2">{preview.text.slice(0, 600)}</pre> : null}</div>
          )}
        </Modal>
      )}
    </div>
  );
}

type ListFilter = "all" | "files" | "apps" | "caches";

type StorageEntry =
  | { key: string; type: "app"; name: string; size: number; app: AppInfo }
  | { key: string; type: "node"; name: string; size: number; node: VNode; isCache: boolean; isApk: boolean };

const isCacheNode = (n: VNode) => {
  if (n.dir) return false;
  const p = pathString(n.id).toLowerCase();
  return /\.(tmp|cache|log|bak)$/i.test(n.name) || p.includes("/.cache/") || p.includes("/cache/");
};

function EntryIcon({ entry }: { entry: StorageEntry }) {
  if (entry.type === "app") {
    return (
      <span className="flex h-[2.4rem] w-[2.4rem] shrink-0 items-center justify-center rounded-xl bg-accent/15 text-accent">
        <AppWindow size={18} />
      </span>
    );
  }
  if (entry.node.dir) {
    return (
      <span className="flex h-[2.4rem] w-[2.4rem] shrink-0 items-center justify-center rounded-xl bg-fill text-accent">
        <Folder size={18} />
      </span>
    );
  }
  const k = kindOf(entry.node.name);
  const Icon =
    k === "apk"
      ? Package
      : k === "video"
        ? Film
        : k === "audio"
          ? Music
          : k === "image"
            ? ImageIcon
            : k === "archive"
              ? Archive
              : k === "db"
                ? Database
                : k === "pdf" || k === "text"
                  ? FileText
                  : File;
  return (
    <span className={`flex h-[2.4rem] w-[2.4rem] shrink-0 items-center justify-center rounded-xl ${k === "apk" || entry.isCache ? "bg-accent/12 text-accent" : "bg-fill text-ink2"}`}>
      <Icon size={18} />
    </span>
  );
}

function LargestItems({ vol }: { vol: string }) {
  const vfsState = vfsStore.use();
  const { list: appList } = apps.use();
  const { units, dateFormat } = theme.use();
  const [filter, setFilter] = useState<ListFilter>("all");
  const [active, setActive] = useState<StorageEntry | null>(null);
  const [preview, setPreview] = useState<VNode | null>(null);
  const [inspectApp, setInspectApp] = useState<{ name: string; size: number; app?: AppInfo } | null>(null);

  useEffect(() => {
    setFilter("all");
    setActive(null);
  }, [vol]);

  const { allEntries, topLevelBytes, appBytes } = useMemo(() => {
    const topNodes = children(vol).filter((c) => c.id !== "trash" && c.parent !== "trash");
    const topDirs = topNodes.filter((c) => c.dir);
    const files = filesUnder(vol).filter((f) => f.id !== "trash" && f.parent !== "trash");

    const nodeEntries: StorageEntry[] = [
      ...topDirs.map((d) => ({
        key: `dir:${d.id}`,
        type: "node" as const,
        name: d.name,
        size: sizeOf(d.id),
        node: d,
        isCache: false,
        isApk: false,
      })),
      ...files.map((f) => ({
        key: `file:${f.id}`,
        type: "node" as const,
        name: f.name,
        size: f.size,
        node: f,
        isCache: isCacheNode(f),
        isApk: kindOf(f.name) === "apk",
      })),
    ];

    const appEntries: StorageEntry[] =
      vol === "internal"
        ? appList.map((a) => ({
            key: `app:${a.pkg}`,
            type: "app" as const,
            name: a.name,
            size: a.size,
            app: a,
          }))
        : [];

    const combined = [...nodeEntries, ...appEntries].sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
    const topBytes = topNodes.reduce((acc, n) => acc + sizeOf(n.id), 0);
    const aBytes = appEntries.reduce((acc, a) => acc + a.size, 0);
    return { allEntries: combined, topLevelBytes: topBytes, appBytes: aBytes };
  }, [vol, appList, vfsState]);

  const counts = useMemo(
    () => ({
      all: allEntries.length,
      files: allEntries.filter((e) => e.type === "node").length,
      apps: allEntries.filter((e) => e.type === "app").length,
      caches: allEntries.filter((e) => e.type === "node" && (e.isCache || e.isApk)).length,
    }),
    [allEntries],
  );

  const shown = useMemo(() => {
    if (filter === "files") return allEntries.filter((e) => e.type === "node");
    if (filter === "apps") return allEntries.filter((e) => e.type === "app");
    if (filter === "caches") return allEntries.filter((e) => e.type === "node" && (e.isCache || e.isApk));
    return allEntries;
  }, [allEntries, filter]);

  const totalBytes = useMemo(() => {
    if (filter === "all") return topLevelBytes + appBytes;
    if (filter === "files") return topLevelBytes;
    if (filter === "apps") return appBytes;
    return shown.reduce((acc, e) => acc + e.size, 0);
  }, [filter, topLevelBytes, appBytes, shown]);

  const maxSize = Math.max(1, shown[0]?.size ?? 1);

  const liveActive = useMemo<StorageEntry | null>(() => {
    if (!active) return null;
    if (active.type === "app") {
      const a = appList.find((x) => x.pkg === active.app.pkg);
      return a ? { ...active, app: a, size: a.size } : null;
    }
    const n = get(active.node.id);
    if (!n || n.parent === "trash") return null;
    return { ...active, node: n, size: n.dir ? sizeOf(n.id) : n.size };
  }, [active, appList]);

  const barColorFor = (e: StorageEntry) => {
    if (e.type === "app") return "var(--accent)";
    if (e.node.dir) return "color-mix(in srgb, var(--accent) 68%, var(--ink2))";
    if (e.isCache || e.isApk) return "color-mix(in srgb, var(--accent) 82%, #d96b43)";
    return "color-mix(in srgb, var(--accent) 44%, var(--ink2))";
  };

  const handleUninstallApp = (app: AppInfo) => {
    apps.set((s) => ({ list: s.list.filter((a) => a.pkg !== app.pkg) }));
    window.OmniVaultNative?.uninstallApp?.(app.pkg);
    toast(`Uninstalled ${app.name}`);
    setActive(null);
  };

  const handleToggleSystemApp = (app: AppInfo) => {
    const nextDisabled = !app.disabled;
    apps.set((s) => ({
      list: s.list.map((a) => (a.pkg === app.pkg ? { ...a, disabled: nextDisabled } : a)),
    }));
    toast(`${app.name} ${nextDisabled ? "disabled" : "enabled"}${window.OmniVaultNative ? "" : " (system dialog simulated)"}`);
  };

  const handleDeleteNode = (node: VNode) => {
    const id = node.id;
    const label = node.name;
    trash([id]);
    setActive(null);
    toast(`Moved ${label} to Recycle Bin`, [{ label: "Undo", run: () => restore(id) }]);
  };

  const handleShowInFiles = (node: VNode) => {
    const parentId = node.parent && node.parent !== "trash" ? node.parent : vol;
    setActive(null);
    go("Files", { dir: parentId });
  };

  const canPreview = (node: VNode) => {
    if (node.dir) return false;
    const k = kindOf(node.name);
    return k === "image" || k === "text" || node.text != null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <Seg
          value={filter}
          options={[
            ["all", `All · ${counts.all}`],
            ["files", `Files & Folders · ${counts.files}`],
            ["apps", `Apps · ${counts.apps}`],
            ["caches", `Caches & APKs · ${counts.caches}`],
          ] as const}
          onChange={setFilter}
        />
        <span className="flex-1" />
        <span className="mono text-[0.88rem] text-ink2">
          {shown.length} item{shown.length === 1 ? "" : "s"} · <span className="text-accent">{fmtSize(totalBytes, units)}</span>
        </span>
      </div>

      <div className="card min-h-0 flex-1 space-y-1 overflow-auto p-2">
        {shown.map((entry, i) => {
          const pct = entry.size > 0 ? Math.max(2, (entry.size / maxSize) * 100) : 0;
          return (
            <button
              key={entry.key}
              type="button"
              data-autofocus={i === 0 || undefined}
              onClick={() => setActive(entry)}
              className="f-row flex w-full items-center gap-3 rounded-xl px-3 py-2 text-start"
            >
              <EntryIcon entry={entry} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Ltr className="truncate text-[0.98rem] font-semibold">{entry.name}</Ltr>
                  {entry.type === "app" && (
                    <>
                      <span className="rounded-full bg-fill px-1.5 py-px text-[0.68rem] font-medium text-ink2">App · v{entry.app.ver}</span>
                      {entry.app.system && <span className="rounded-full border border-line px-1.5 py-px text-[0.68rem] text-muted">system</span>}
                      {entry.app.sideload && <span className="rounded-full border border-accent/60 px-1.5 py-px text-[0.68rem] text-accent">sideload</span>}
                      {entry.app.disabled && <span className="rounded-full bg-fill px-1.5 py-px text-[0.68rem] text-muted">disabled</span>}
                    </>
                  )}
                  {entry.type === "node" && entry.node.dir && (
                    <span className="rounded-full bg-fill px-1.5 py-px text-[0.68rem] text-ink2">Folder</span>
                  )}
                  {entry.type === "node" && entry.isApk && (
                    <span className="rounded-full border border-accent/50 px-1.5 py-px text-[0.68rem] text-accent">APK</span>
                  )}
                  {entry.type === "node" && entry.isCache && !entry.isApk && (
                    <span className="rounded-full bg-fill px-1.5 py-px text-[0.68rem] text-muted">Cache</span>
                  )}
                </div>
                <div className="mt-0.5 flex items-center gap-3">
                  <Ltr className="mono min-w-0 flex-1 truncate text-[0.76rem] text-muted">
                    {entry.type === "app" ? entry.app.pkg : pathString(entry.node.id)}
                  </Ltr>
                </div>
                <div className="mt-1.5 h-[0.34rem] w-full overflow-hidden rounded-full bg-fill" dir="ltr">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${pct}%`, background: barColorFor(entry), transition: "width .2s ease-out" }}
                  />
                </div>
              </div>
              <div className="shrink-0 text-end">
                <div className="mono text-[0.94rem] font-semibold">{fmtSize(entry.size, units)}</div>
                <div className="mono text-[0.72rem] text-muted">
                  {entry.type === "app" ? `${entry.app.perms.length} perms` : fmtDate(entry.node.mtime, dateFormat)}
                </div>
              </div>
            </button>
          );
        })}
        {!shown.length && (
          <div className="p-8 text-center text-[0.95rem] text-muted">
            {filter === "apps" && vol !== "internal"
              ? "Installed apps live on Internal Storage."
              : "No matching items on this volume."}
          </div>
        )}
      </div>

      {liveActive?.type === "app" && (
        <Modal
          title={liveActive.app.name}
          sub={
            <span className="flex flex-wrap items-center gap-2">
              <Ltr className="mono">{liveActive.app.pkg}</Ltr>
              {liveActive.app.system && <span className="rounded-full border border-line px-1.5 text-[0.7rem] text-muted">system</span>}
              {liveActive.app.sideload && <span className="rounded-full border border-accent/60 px-1.5 text-[0.7rem] text-accent">sideload</span>}
              {liveActive.app.disabled && <span className="rounded-full bg-fill px-1.5 text-[0.7rem]">disabled</span>}
            </span>
          }
          onClose={() => setActive(null)}
          width={560}
          footer={
            <>
              <Btn onClick={() => { setActive(null); go("Apps"); }}>
                <AppWindow size={14} /> Open Apps
              </Btn>
              <Btn onClick={() => setInspectApp({ name: liveActive.app.name, size: liveActive.app.size, app: liveActive.app })}>
                <Search size={14} /> Inspect
              </Btn>
              {liveActive.app.system ? (
                <Btn data-autofocus kind="solid" onClick={() => handleToggleSystemApp(liveActive.app)}>
                  <Power size={14} /> {liveActive.app.disabled ? "Enable" : "Disable"}
                </Btn>
              ) : (
                <Btn data-autofocus kind="solid" onClick={() => handleUninstallApp(liveActive.app)}>
                  <Trash2 size={14} /> Uninstall
                </Btn>
              )}
            </>
          }
        >
          <div className="grid grid-cols-3 gap-2.5 text-[0.88rem]">
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[0.74rem] text-muted">Version</div>
              <div className="mono mt-0.5 font-semibold">v{liveActive.app.ver}</div>
            </div>
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[0.74rem] text-muted">Size</div>
              <div className="mono mt-0.5 font-semibold text-accent">{fmtSize(liveActive.app.size, units)}</div>
            </div>
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[0.74rem] text-muted">Permissions</div>
              <div className="mono mt-0.5 font-semibold">{liveActive.app.perms.length}</div>
            </div>
          </div>
          <div className="mt-3 max-h-[11rem] overflow-auto rounded-xl border border-line p-3">
            {liveActive.app.perms.map((p) => (
              <div key={p} className="mono truncate text-[0.8rem] leading-6 text-ink2" dir="ltr">
                {p.replace("android.permission.", "")}
              </div>
            ))}
          </div>
        </Modal>
      )}

      {liveActive?.type === "node" && (
        <Modal
          title={liveActive.node.name}
          sub={
            <Ltr className="mono break-all text-[0.84rem]">{pathString(liveActive.node.id)}</Ltr>
          }
          onClose={() => setActive(null)}
          width={560}
          footer={
            <>
              {canPreview(liveActive.node) && (
                <Btn onClick={() => setPreview(liveActive.node)}>
                  <Eye size={14} /> Preview
                </Btn>
              )}
              {liveActive.isApk && (
                <Btn onClick={() => setInspectApp({ name: liveActive.node.name, size: liveActive.size })}>
                  <Search size={14} /> Inspect
                </Btn>
              )}
              <Btn onClick={() => handleShowInFiles(liveActive.node)}>
                <FolderOpen size={14} /> Show in Files
              </Btn>
              <Btn data-autofocus kind="solid" onClick={() => handleDeleteNode(liveActive.node)}>
                <Trash2 size={14} /> Delete
              </Btn>
            </>
          }
        >
          <div className="grid grid-cols-3 gap-2.5 text-[0.88rem]">
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[0.74rem] text-muted">Type</div>
              <div className="mt-0.5 font-semibold capitalize">
                {liveActive.node.dir ? "Folder" : liveActive.isApk ? "APK" : liveActive.isCache ? "Cache" : kindOf(liveActive.node.name)}
              </div>
            </div>
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[0.74rem] text-muted">Size</div>
              <div className="mono mt-0.5 font-semibold text-accent">{fmtSize(liveActive.size, units)}</div>
            </div>
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="text-[0.74rem] text-muted">Modified</div>
              <div className="mono mt-0.5 font-semibold">{fmtDate(liveActive.node.mtime, dateFormat)}</div>
            </div>
          </div>
          {liveActive.node.dir && (
            <div className="mt-3 text-[0.84rem] text-muted">
              Contains {filesUnder(liveActive.node.id).length} file{filesUnder(liveActive.node.id).length === 1 ? "" : "s"}. Deleting moves the folder to the Recycle Bin.
            </div>
          )}
        </Modal>
      )}

      {preview && (
        <Modal title={preview.name} sub={<Ltr>{pathString(preview.id)}</Ltr>} onClose={() => setPreview(null)} width={560}>
          {kindOf(preview.name) === "image" ? (
            <PreviewImage node={preview} />
          ) : (
            <div className="mono text-[0.9rem]">
              {kindOf(preview.name)} · {fmtSize(sizeOf(preview.id), units)} · .{ext(preview.name)}
              {preview.text ? (
                <pre className="mt-2 max-h-[16rem] overflow-auto whitespace-pre-wrap rounded-xl border border-line p-3 text-ink2">
                  {preview.text.slice(0, 1200)}
                </pre>
              ) : (
                <div className="mt-2 text-muted">No inline text payload available for this sample file.</div>
              )}
            </div>
          )}
        </Modal>
      )}

      {inspectApp && (
        <Modal
          title={inspectApp.name}
          sub={inspectApp.app ? <Ltr>{inspectApp.app.pkg}</Ltr> : "APK package"}
          onClose={() => setInspectApp(null)}
          width={820}
        >
          <div className="h-[27rem]">
            <ApkInspector name={inspectApp.name} size={inspectApp.size} app={inspectApp.app} />
          </div>
        </Modal>
      )}
    </div>
  );
}

export function AnalyzerBody({ initial }: { initial: string }) {
  const [vol, setVol] = useState(initial);
  const [tab, setTab] = useState<"list" | "map" | "clean">("list");
  const { ejected } = vfsStore.use();
  const { units } = theme.use();
  const activeVol = ejected && vol === "usb" ? "internal" : vol;
  const s = volumeStats(activeVol as "internal");
  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <Seg value={activeVol} options={ejected ? [["internal", "Internal"]] : [["internal", "Internal"], ["usb", "USB Drive"]]} onChange={setVol} />
        <Seg value={tab} options={[["list", "Largest Items"], ["map", "Disk Map"], ["clean", "Clean-up Buckets"]]} onChange={setTab} />
        <span className="flex-1" />
        <span className="mono text-[0.92rem] text-ink2">{fmtSize(s.used, units)} used · {fmtSize(s.free, units)} free of {fmtSize(s.total, units)}</span>
      </div>
      {tab === "list" ? <LargestItems vol={activeVol} /> : tab === "map" ? <Treemap vol={activeVol} /> : <Cleanup key={activeVol} vol={activeVol} />}
      <div className="text-[0.78rem] text-muted">No fake “RAM boost”. Android manages memory; OmniVault only shows real files and lets you inspect them before deleting.</div>
    </div>
  );
}

export function AnalyzerScreen() {
  const { analyzer } = ui.use();
  if (!analyzer) return null;
  const close = () => ui.set({ analyzer: null });
  return (
    <Screen onClose={close}>
      <div className="flex h-full flex-col px-14 py-10">
        <div className="mb-3 flex items-center justify-between">
          <h1 className="text-[1.7rem] font-bold">Storage Analyzer</h1>
          <Btn sm onClick={close}>Back</Btn>
        </div>
        <div className="min-h-0 flex-1"><AnalyzerBody initial={analyzer} /></div>
      </div>
    </Screen>
  );
}
