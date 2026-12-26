import { useEffect, useState } from "react";
import { ChevronRight, Trash2 } from "lucide-react";
import { Btn, Ltr, Modal, Screen, Seg } from "@/components/ui";
import { dHashFromUrl, dHashOfSeed, hamming } from "@/lib/art";
import { toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { children, filesUnder, get, pathString, resolveImageUrl, restore, sizeOf, trash, vfsStore, volumeStats, VNode } from "@/lib/vfs";
import { ext, fmtDate, fmtSize, kindOf, sha256hex, synthBytes } from "@/lib/util";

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

export function AnalyzerBody({ initial }: { initial: string }) {
  const [vol, setVol] = useState(initial);
  const [tab, setTab] = useState<"map" | "clean">("map");
  const { ejected } = vfsStore.use();
  const { units } = theme.use();
  const s = volumeStats(vol as "internal");
  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <Seg value={vol} options={ejected ? [["internal", "Internal"]] : [["internal", "Internal"], ["usb", "USB Drive"]]} onChange={setVol} />
        <Seg value={tab} options={[["map", "Disk Map"], ["clean", "Clean-up Buckets"]]} onChange={setTab} />
        <span className="flex-1" />
        <span className="mono text-[0.92rem] text-ink2">{fmtSize(s.used, units)} used · {fmtSize(s.free, units)} free of {fmtSize(s.total, units)}</span>
      </div>
      {tab === "map" ? <Treemap vol={vol} /> : <Cleanup key={vol} vol={vol} />}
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
