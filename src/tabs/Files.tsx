import { memo, useEffect, useRef, useState, type PointerEvent as RPE } from "react";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { gcm } from "@noble/ciphers/aes.js";
import {
  Archive, ArchiveRestore, AppWindow, Check, ClipboardPaste, Cloud, Columns2, Copy, CornerLeftUp, Database, Download, EyeOff, File, FileText, Film, Folder, FolderInput, FolderPlus, HardDrive, Image, Info, Lock, MoreHorizontal, Music, Network, Package, PencilLine, Plus, RefreshCw, RotateCcw, Rows2, Search as SearchIcon, Send, Shield, SquareTerminal, Trash2, Usb, X, Eye, ListChecks, Regex,
} from "lucide-react";
import { ActionMenu, Btn, Ltr, PinPad, Seg } from "@/components/ui";
import { overlayOpen, useRemote } from "@/lib/dpad";
import { createStore, go, toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import * as vfs from "@/lib/vfs";
import { VNode } from "@/lib/vfs";
import { getCloudDisplayName, resolveCloudDownloadTarget, type OAuthProvider } from "@/lib/cloud";
import { callNativeAsync, isNativeRuntime, nativeOpenWith, nativeShareFile } from "@/lib/native";
import { fmtDate, fmtSize, kindOf, toHex } from "@/lib/util";
import { openItem, quickLook } from "@/media/engine";
import { startJob } from "@/files/jobs";
import { ArchiveCreate, BatchRename, Extract, NameDialog, Properties, Search, SendDialog } from "@/files/dialogs";

type View = "Grid" | "Large" | "Detail" | "Tree";
type SortKey = "Name" | "Size" | "Date" | "Type" | "Extension";
interface PaneState { tabs: string[]; active: number }

export const files = createStore({
  panes: [{ tabs: ["internal", "downloads"], active: 0 }, { tabs: ["usb"], active: 0 }] as PaneState[],
  focusPane: 0,
  dual: theme.get().layout === "commander",
  split: "side" as "side" | "stack",
  ratio: 50,
  views: {} as Record<string, View>,
  view: "Detail" as View,
  sort: "Name" as SortKey,
  desc: false,
  foldersFirst: true,
  selection: [] as string[],
  selectMode: false,
  cursor: "" as string,
  expanded: [] as string[],
  clip: null as null | { op: "copy" | "move"; ids: string[] },
  autoLock: 60,
  privacy: false,
  cloudLoading: "" as string,
});

let liveCursor = "";

const dirOf = (i: number) => {
  const p = files.get().panes[i];
  const id = p.tabs[p.active];
  return vfs.get(id) ? id : "internal";
};

function fetchCloudFolder(dir: string, force = false) {
  const n = vfs.get(dir);
  if (!n || !n.dir || !n.cloudProvider || !n.cloudId) return;
  if (!force && n.cloudLoaded) return;
  const label = getCloudDisplayName(n.cloudProvider);
  files.set({ cloudLoading: dir });
  vfs
    .loadCloudDir(dir)
    .catch((err) => {
      toast(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => {
      if (files.get().cloudLoading === dir) files.set({ cloudLoading: "" });
    });
}

function setDir(i: number, dir: string) {
  files.set((s) => ({ panes: s.panes.map((p, k) => (k === i ? { ...p, tabs: p.tabs.map((t, n) => (n === p.active ? dir : t)) } : p)), selection: [], cursor: "", focusPane: i }));
  const target = vfs.get(dir);
  if (target?.realPath && !target.realLoaded) void vfs.loadNativeDirAsync(dir);
  if (target?.archive) vfs.mountZip(dir).then((ok) => !ok && toast("Password protected — use Extract to unlock"));
  if (target?.cloudProvider && target.dir && !target.cloudLoaded) fetchCloudFolder(dir);
}

let cloudDlSeq = 1;
async function downloadCloudToDevice(n: VNode) {
  if (!n.cloudProvider || !n.cloudId || n.dir) return;
  const label = getCloudDisplayName(n.cloudProvider);
  if (isNativeRuntime() && n.cloudProvider !== "webdav" && window.OmniVaultNative?.downloadCloudToDisk) {
    try {
      const target = await resolveCloudDownloadTarget(n.cloudProvider as OAuthProvider, n.cloudId, n.cloudPath || n.cloudHref || "", n.cloudHref);
      const jobId = `cdl-${cloudDlSeq++}`;
      const prevProg = window.__onCloudProgress;
      let lastPct = -1;
      window.__onCloudProgress = (id, done, total) => {
        if (id === jobId && total > 0) {
          const pct = Math.floor((done / total) * 100);
          if (pct >= lastPct + 20) {
            lastPct = pct;
            toast(`Downloading ${n.name}… ${pct}%`, undefined, 2000);
          }
        }
        prevProg?.(id, done, total);
      };
      toast(`Downloading ${n.name} to /Download…`);
      try {
        const res = await callNativeAsync<{ path: string; name: string; size: number }>(
          (reqId) => window.OmniVaultNative!.downloadCloudToDisk!(reqId, jobId, target.url, JSON.stringify(target.headers), n.name),
          { path: "", name: n.name, size: 0 },
        );
        if (res.path) {
          vfs.update(n.id, {
            realPath: res.path,
            size: res.size || n.size,
            ...(/\.zip$/i.test(n.name) ? { archive: true } : {}),
          });
        }
        await vfs.loadNativeDirAsync("downloads");
        toast(`Saved ${res.name || n.name} to /Download`);
      } finally {
        window.__onCloudProgress = prevProg;
      }
      return;
    } catch (err) {
      toast(`${label} download failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
  }
  toast(`Downloading ${n.name} from ${label}…`);
  try {
    await vfs.fetchCloudFileBlob(n.id);
    toast(`Downloaded ${n.name}`);
  } catch (err) {
    toast(`${label} download failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function listing(dir: string): VNode[] {
  const s = files.get();
  const t = theme.get();
  const val = (n: VNode): string | number => (s.sort === "Size" ? vfs.sizeOf(n.id) : s.sort === "Date" ? n.mtime : s.sort === "Type" ? kindOf(n.name) : s.sort === "Extension" ? (n.name.split(".").pop() ?? "") : n.name.toLowerCase());
  return vfs
    .children(dir)
    .filter((n) => t.showHidden || !n.name.startsWith(".") || n.traversal)
    .sort((a, b) => {
      if (s.foldersFirst && a.dir !== b.dir) return a.dir ? -1 : 1;
      const x = val(a);
      const y = val(b);
      const r = typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y), undefined, { numeric: true });
      return s.desc ? -r : r;
    });
}

export function FileIcon({ n, size = 18 }: { n: VNode; size?: number }) {
  if (n.dir) return <Folder size={size} fill="currentColor" fillOpacity={0.15} />;
  if (n.traversal) return <Shield size={size} />;
  const k = kindOf(n.name);
  const I = { video: Film, audio: Music, image: Image, pdf: FileText, text: FileText, archive: Archive, apk: Package, db: Database, other: File }[k];
  return <I size={size} />;
}

/* ---------- Vault crypto ---------- */
let vaultKey: Uint8Array | null = null;
let lastActive = Date.now();
const salt = new TextEncoder().encode("omnivault-salt-v1");
async function unlockVault(pin: string) {
  if (pin !== "1234") return false;
  vaultKey = await argon2idAsync(pin, salt, { t: 2, m: 4096, p: 1, dkLen: 32 });
  lastActive = Date.now();
  vfs.vfsStore.set({ vaultOpen: true });
  return true;
}
export function lockVault() {
  vaultKey = null;
  vfs.vfsStore.set({ vaultOpen: false });
}
function cipherName(n: VNode) {
  if (!vaultKey) return "";
  const iv = new TextEncoder().encode(n.id.padEnd(12, "0")).slice(0, 12);
  return toHex(gcm(vaultKey, iv).encrypt(new TextEncoder().encode(n.name))).slice(0, 26) + ".ovlt";
}
setInterval(() => {
  if (vaultKey && Date.now() - lastActive > files.get().autoLock * 1000) {
    lockVault();
    toast("Vault auto-locked");
  }
}, 2000);

function VaultGate() {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <Lock size={34} />
      <div className="text-[1.43rem] font-bold">Encrypted Vault</div>
      <div className="text-[0.89rem] text-muted">{busy ? "Deriving key with Argon2id…" : "Enter PIN (demo 1234) · AES-256-GCM"}</div>
      <PinPad error={err} onSubmit={async (p) => { setBusy(true); const ok = await unlockVault(p); setBusy(false); setErr(ok ? "" : "Wrong PIN"); }} />
      <Btn sm onClick={async () => { toast("Simulated fingerprint / device biometric accepted"); setBusy(true); await unlockVault("1234"); }}><Shield size={13} /> Use biometric</Btn>
    </div>
  );
}

function GridThumb({ n }: { n: VNode }) {
  const [url, setUrl] = useState(() => (n.blob ? "" : vfs.resolveImageUrl(n, 240, 144)));
  useEffect(() => {
    if (!n.blob) {
      setUrl(vfs.resolveImageUrl(n, 240, 144));
      return;
    }
    const u = URL.createObjectURL(n.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [n.id, n.blob]);
  return url ? <img src={url} alt="" loading="lazy" className="h-12 w-20 rounded-md object-cover" /> : null;
}

/* ---------- Rows ---------- */
const Row = memo(function Row({ n, pane, view, prefix, onOpen, siblings, autofocus }: { n: VNode; pane: number; view: View; prefix?: string; onOpen: (n: VNode, siblings: string[]) => void; siblings: string[]; autofocus?: boolean }) {
  const sel = files.useSelect((s) => s.selection.includes(n.id));
  const dual = files.useSelect((s) => s.dual);
  const t = theme.get();
  const fresh = Date.now() - n.mtime < 864e5;
  const inVault = vfs.rootOf(n.id) === "vault";
  const onTreeKey = (e: React.KeyboardEvent) => {
    if (view !== "Tree") return;
    const expanded = files.get().expanded;
    if (e.key === "ArrowRight" && (n.dir || n.archive)) {
      if (!expanded.includes(n.id)) {
        e.preventDefault();
        e.stopPropagation();
        if (n.archive) vfs.mountZip(n.id);
        if (n.cloudProvider && n.dir && !n.cloudLoaded) fetchCloudFolder(n.id);
        files.set((st) => ({ expanded: [...st.expanded, n.id] }));
      }
    } else if (e.key === "ArrowLeft") {
      if ((n.dir || n.archive) && expanded.includes(n.id)) {
        e.preventDefault();
        e.stopPropagation();
        files.set((st) => ({ expanded: st.expanded.filter((x) => x !== n.id) }));
      } else if (n.parent) {
        const parentBtn = e.currentTarget.closest("section")?.querySelector<HTMLElement>(`[data-row="${n.parent}"]`);
        if (parentBtn) {
          e.preventDefault();
          e.stopPropagation();
          parentBtn.focus({ preventScroll: true });
          parentBtn.scrollIntoView({ block: "nearest" });
        }
      }
    }
  };
  const props = {
    "data-row": n.id,
    "data-pane": pane,
    "data-autofocus": autofocus || undefined,
    onClick: () => {
      const st = files.get();
      if (st.selectMode) {
        files.set({
          selection: sel ? st.selection.filter((x) => x !== n.id) : [...st.selection, n.id],
          focusPane: pane,
          cursor: n.id,
        });
        return;
      }
      onOpen(n, siblings);
    },
    onFocus: () => {
      liveCursor = n.id;
      if (files.get().focusPane !== pane) files.set({ focusPane: pane });
    },
    onKeyDown: onTreeKey,
  };
  const check = (
    <span
      role="checkbox"
      aria-checked={sel}
      aria-label={`Select ${n.name}`}
      onClick={(e) => {
        e.stopPropagation();
        const st = files.get();
        files.set({ selection: sel ? st.selection.filter((x) => x !== n.id) : [...st.selection, n.id], focusPane: pane, cursor: n.id });
      }}
      className={`flex shrink-0 items-center justify-center rounded-md ${view === "Large" ? "h-10 w-10" : "h-6 w-6"} ${sel ? "bg-accent !text-[#0a0b0e]" : "text-ink2"}`}
    >
      {sel ? <Check size={15} strokeWidth={3} /> : <FileIcon n={n} size={view === "Large" ? 24 : 17} />}
    </span>
  );
  const dot = fresh && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" title="New in the last 24 hours" />;
  const cloudTag = n.parent === "cloud" && n.cloudBadge && (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.68rem] font-semibold uppercase tracking-wide ${n.cloudBadge === "Live" ? "bg-emerald-500/20 text-emerald-300" : "bg-fill text-muted"}`}>
      {n.cloudBadge}
    </span>
  );
  const dirCount = n.realLoaded ? vfs.children(n.id).length : (n.count ?? vfs.children(n.id).length);
  const size = n.dir ? (n.cloudProvider && !n.cloudLoaded ? "Cloud" : `${dirCount} item${dirCount === 1 ? "" : "s"}`) : fmtSize(n.size, t.units);

  if (view === "Grid")
    return (
      <button {...props} className={`f-card card flex h-[7.4rem] flex-col items-center justify-center gap-1.5 px-2 ${sel ? "!border-accent" : ""}`}>
        {kindOf(n.name) === "image" ? <GridThumb n={n} /> : check}
        <span className="flex w-full items-center justify-center gap-1.5"><Ltr className="truncate text-[0.9rem] font-semibold">{n.name}</Ltr>{cloudTag}{dot}</span>
        <span className="mono text-[0.75rem] text-muted">{size}</span>
      </button>
    );
  return (
    <button {...props} className={`f-row flex w-full items-center gap-3 rounded-xl px-3 text-start ${view === "Large" ? "py-2.5" : view === "Tree" ? "py-[0.22rem]" : "py-[0.5rem]"} ${sel ? "bg-fill" : ""}`}>
      {prefix != null && <span className="mono text-[1rem] whitespace-pre text-muted" dir="ltr">{prefix}</span>}
      {check}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <Ltr className={`truncate font-semibold ${view === "Large" ? "text-[1.14rem]" : "text-[0.96rem]"} ${n.traversal ? "line-through opacity-60" : ""}`}>{n.name}</Ltr>
          {cloudTag}
          {dot}
        </span>
        {view === "Large" && <span className="block text-[0.86rem] text-muted">{size} · {fmtDate(n.mtime, t.dateFormat)}</span>}
        {inVault && vaultKey && view !== "Tree" && <span className="mono block truncate text-[0.75rem] text-muted" dir="ltr">on disk: {cipherName(n)}</span>}
        {n.traversal && <span className="block text-[0.78rem] text-accent">Blocked: path traversal</span>}
      </span>
      {view !== "Large" && <span className="mono w-[5.4rem] shrink-0 text-end text-[0.82rem] text-ink2">{size}</span>}
      {view === "Detail" && !dual && (
        <>
          <span className="w-[4.6rem] shrink-0 text-[0.82rem] text-muted uppercase">{n.dir ? "folder" : kindOf(n.name)}</span>
          <span className="w-[7.7rem] shrink-0 text-end text-[0.82rem] text-muted">{fmtDate(n.mtime, t.dateFormat)}</span>
        </>
      )}
    </button>
  );
});

function treeRows(dir: string, expanded: string[], prefix = "", out: { n: VNode; prefix: string; siblings: string[] }[] = []) {
  const list = listing(dir);
  const siblings = list.map((x) => x.id);
  list.forEach((n, i) => {
    const last = i === list.length - 1;
    out.push({ n, prefix: prefix + (last ? "└─" : "├─"), siblings });
    if (expanded.includes(n.id)) treeRows(n.id, expanded, prefix + (last ? "  " : "│ "), out);
  });
  return out;
}

function Pane({ idx, onOpen }: { idx: number; onOpen: (pane: number, n: VNode, siblings: string[]) => void }) {
  const s = files.use();
  const { vaultOpen } = vfs.vfsStore.use();
  const t = theme.use();
  const p = s.panes[idx];
  const dir = dirOf(idx);
  const path = vfs.pathOf(dir);
  const view = s.views[dir] ?? s.view;
  const locked = path[0]?.id === "vault" && !vaultOpen;
  const list = locked ? [] : listing(dir);
  const siblings = list.map((n) => n.id);
  const open = (n: VNode, sib: string[]) => onOpen(idx, n, sib);
  const isTrash = dir === "trash";
  const [scrollTop, setScrollTop] = useState(0);
  const rafRef = useRef(0);
  useEffect(() => { setScrollTop(0); }, [dir]);
  const windowing = view !== "Tree" && view !== "Grid" && list.length > 40;
  const gridWindowing = view === "Grid" && list.length > 40;
  const treeFlat = view === "Tree" ? treeRows(dir, s.expanded) : [];
  const treeWindowing = view === "Tree" && treeFlat.length > 40;
  const ROW_PX = view === "Large" ? 66 : view === "Tree" ? 32 : 42;
  const GRID_COLS = s.dual && s.split === "side" ? 3 : 6;
  const GRID_ROW_PX = 114;
  const activeWin = windowing || treeWindowing;
  const totalRows = treeWindowing ? treeFlat.length : list.length;
  const startIdx = activeWin ? Math.max(0, Math.floor(scrollTop / ROW_PX) - 8) : 0;
  const endIdx = activeWin ? Math.min(totalRows, startIdx + 30) : totalRows;
  const visibleList = windowing ? list.slice(startIdx, endIdx) : list;
  const visibleTree = treeWindowing ? treeFlat.slice(startIdx, endIdx) : treeFlat;
  const gStartRow = gridWindowing ? Math.max(0, Math.floor(scrollTop / GRID_ROW_PX) - 2) : 0;
  const gEndRow = gridWindowing ? Math.min(Math.ceil(list.length / GRID_COLS), gStartRow + 10) : Math.ceil(list.length / GRID_COLS);
  const gStartIdx = gStartRow * GRID_COLS;
  const gEndIdx = Math.min(list.length, gEndRow * GRID_COLS);
  const visibleGrid = gridWindowing ? list.slice(gStartIdx, gEndIdx) : list;
  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!activeWin && !gridWindowing) return;
    const st = e.currentTarget.scrollTop;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => setScrollTop(st));
  };
  return (
    <section className={`card flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${s.dual && s.focusPane === idx ? "!border-ink/35" : ""}`} aria-label={`Pane ${idx + 1}`}>
      <div className="flex items-center gap-1.5 border-b border-line px-2 py-1.5">
        {p.tabs.map((tb, i) => (
          <button key={i} className={`f-row flex max-w-40 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[0.86rem] font-semibold ${i === p.active ? "bg-fill text-ink" : "text-muted"}`} onClick={() => files.set((st) => ({ panes: st.panes.map((q, k) => (k === idx ? { ...q, active: i } : q)), focusPane: idx, selection: [] }))}>
            <span className="truncate">{vfs.get(tb)?.name ?? "—"}</span>
          </button>
        ))}
        <button className="f-row rounded-lg p-1" aria-label="New tab" onClick={() => files.set((st) => ({ panes: st.panes.map((q, k) => (k === idx ? { tabs: [...q.tabs, dir], active: q.tabs.length } : q)) }))}><Plus size={14} /></button>
        {p.tabs.length > 1 && (
          <button className="f-row rounded-lg p-1" aria-label="Close tab" onClick={() => files.set((st) => ({ panes: st.panes.map((q, k) => (k === idx ? { tabs: q.tabs.filter((_, i) => i !== q.active), active: Math.max(0, q.active - 1) } : q)) }))}><X size={14} /></button>
        )}
        <Ltr className="mono ms-2 min-w-0 flex-1 truncate text-end text-[0.82rem] text-muted">{vfs.pathString(dir)}</Ltr>
      </div>

      {locked ? (
        <VaultGate />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-1.5" onScroll={onListScroll}>
          {path[0]?.id === "vault" && (
            <div className="mb-1 flex flex-wrap items-center gap-2 px-2 py-1">
              <span className="text-[0.82rem] text-muted">Names encrypted · content encryption and FLAG_SECURE simulated</span>
              <span className="flex-1" />
              <Seg label="Auto-lock" value={s.autoLock} options={[[30, "30s"], [60, "1m"], [300, "5m"]]} onChange={(v) => files.set({ autoLock: v })} />
              <Btn sm on={s.privacy} onClick={() => files.set({ privacy: !s.privacy })}><EyeOff size={13} /> Privacy blur</Btn>
              <Btn sm onClick={lockVault}><Lock size={13} /> Lock</Btn>
            </div>
          )}
          {isTrash && (
            <div className="mb-1 flex flex-wrap items-center gap-2 px-2 py-1">
              <Seg label="Auto-purge" value={t.trashDays} options={[[7, "7d"], [15, "15d"], [30, "30d"]]} onChange={(v) => { theme.set({ trashDays: v }); vfs.purgeTrash(v); }} />
              <span className="flex-1" />
              <Btn sm disabled={!list.length} onClick={() => { list.forEach((n) => vfs.destroy(n.id)); toast("Recycle Bin emptied"); }}><Trash2 size={13} /> Empty Trash</Btn>
            </div>
          )}
          {path.length > 1 && (
            <button data-autofocus={idx === s.focusPane || undefined} className="f-row flex w-full items-center gap-3 rounded-xl px-3 py-1.5 text-start text-[0.93rem] text-ink2" data-pane={idx} onClick={() => setDir(idx, path[path.length - 2].id)}>
              <CornerLeftUp size={16} /> .. {path[path.length - 2].name}
            </button>
          )}
          <div className={`${view === "Grid" ? `grid gap-2.5 p-1.5 ${s.dual && s.split === "side" ? "grid-cols-3" : "grid-cols-6"}` : ""} ${s.privacy && path[0]?.id === "vault" ? "blur-md select-none" : ""}`}>
            {activeWin && startIdx > 0 && <div style={{ height: startIdx * ROW_PX }} aria-hidden />}
            {gridWindowing && gStartRow > 0 && <div className="col-span-full" style={{ height: gStartRow * GRID_ROW_PX }} aria-hidden />}
            {view === "Tree"
              ? visibleTree.map((r, ri) => (
                  <div key={r.n.id} className="flex items-center">
                    <div className="min-w-0 flex-1">
                      <Row n={r.n} pane={idx} view={view} prefix={r.prefix} siblings={r.siblings} onOpen={open} autofocus={idx === s.focusPane && path.length <= 1 && startIdx + ri === 0} />
                    </div>
                  </div>
                ))
              : (view === "Grid" ? visibleGrid : visibleList).map((n, li) => (
                  <div key={n.id} className={view === "Grid" ? "" : "flex items-center gap-1"}>
                    <div className="min-w-0 flex-1">
                      <Row n={n} pane={idx} view={view} siblings={siblings} onOpen={open} autofocus={idx === s.focusPane && path.length <= 1 && (view === "Grid" ? gStartIdx + li : startIdx + li) === 0} />
                    </div>
                    {isTrash && view !== "Grid" && (
                      <>
                        <Btn sm onClick={() => { vfs.restore(n.id); toast(`Restored ${n.name}`); }}><RotateCcw size={13} /> Restore</Btn>
                        <Btn sm aria-label="Delete forever" onClick={() => vfs.destroy(n.id)}><X size={13} /></Btn>
                      </>
                    )}
                  </div>
                ))}
            {activeWin && endIdx < totalRows && <div style={{ height: (totalRows - endIdx) * ROW_PX }} aria-hidden />}
            {gridWindowing && gEndIdx < list.length && <div className="col-span-full" style={{ height: Math.ceil((list.length - gEndIdx) / GRID_COLS) * GRID_ROW_PX }} aria-hidden />}
          </div>
          {!list.length && (
            <div className="py-10 text-center text-[0.93rem] text-muted">
              {s.cloudLoading === dir
                ? `Loading live files from ${getCloudDisplayName(vfs.get(dir)?.cloudProvider ?? "webdav")}…`
                : "This folder is empty"}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

const VOLS = [
  ["internal", "Internal", HardDrive], ["usb", "USB", Usb], ["lan", "LAN / SMB", Network], ["cloud", "Cloud", Cloud], ["archives", "Archives", Archive], ["vault", "Vault", Lock], ["trash", "Recycle Bin", Trash2], ["apps", "Apps", AppWindow], ["root", "Root", SquareTerminal],
] as const;

type Dlg = null | { t: "batch" | "props" | "archive" | "extract" | "rename" | "newfolder" | "newfile" | "search" | "send" | "menu"; ids: string[] };

export default function Files() {
  const s = files.use();
  const t = theme.use();
  const { ejected } = vfs.vfsStore.use();
  const { params, nonce, tab } = ui.use();
  const isActive = tab === "Files";
  const [dlg, setDlg] = useState<Dlg>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (params.dir) {
      files.set((st) => ({ focusPane: 0, panes: st.panes }));
      setDir(0, params.dir);
    }
    if (params.dual) files.set({ dual: true });
    vfs.purgeTrash(theme.get().trashDays);
  }, [nonce]);
  useEffect(() => {
    const touch = () => (lastActive = Date.now());
    const blur = () => vaultKey && files.set({ privacy: true });
    window.addEventListener("keydown", touch);
    window.addEventListener("pointerdown", touch);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", touch);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const fp = s.dual ? s.focusPane : 0;
  const dir = dirOf(fp);
  const other = dirOf(1 - fp);
  const activeCursor = liveCursor || s.cursor;
  const targets = (s.selection.length ? s.selection : activeCursor ? [activeCursor] : []).filter((i) => vfs.get(i)?.parent && (s.selection.length ? true : vfs.get(i)?.parent === dir || s.expanded.length > 0));
  const view = s.views[dir] ?? s.view;
  const focusRow = (pane: number, preferredId?: string) =>
    setTimeout(() => {
      const target =
        (preferredId ? box.current?.querySelector<HTMLElement>(`[data-row="${preferredId}"][data-pane="${pane}"]`) : null) ??
        box.current?.querySelector<HTMLElement>(`[data-row][data-pane="${pane}"]`) ??
        box.current?.querySelector<HTMLElement>(`[data-pane="${pane}"]`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    }, 40);

  const open = (pane: number, n: VNode, siblings: string[]) => {
    files.set({ focusPane: pane, cursor: n.id });
    if (n.traversal) return toast("Blocked: entry tries to escape the archive with “..”");
    if (n.note === "locked") return quickLook(n.id, siblings);
    if (files.get().views[dirOf(pane)] === "Tree" || (!files.get().views[dirOf(pane)] && files.get().view === "Tree")) {
      if (n.dir || n.archive) {
        if (n.realPath && !n.realLoaded) void vfs.loadNativeDirAsync(n.id);
        if (n.archive) vfs.mountZip(n.id);
        if (n.cloudProvider && n.dir && !n.cloudLoaded) fetchCloudFolder(n.id);
        files.set((st) => ({ expanded: st.expanded.includes(n.id) ? st.expanded.filter((x) => x !== n.id) : [...st.expanded, n.id] }));
        return;
      }
    }
    if (n.dir || n.archive) {
      setDir(pane, n.id);
      return void focusRow(pane);
    }
    if (/\.\d{3}$/.test(n.name)) return setDlg({ t: "extract", ids: [n.id] });
    if (!n.blob && !n.realPath && n.cloudProvider && n.cloudId) {
      const label = getCloudDisplayName(n.cloudProvider);
      const fk = kindOf(n.name);
      // Instant video/audio streaming via direct CDN URL or WebConnectServer /cloud-stream proxy
      if (n.cloudProvider !== "webdav" && (fk === "video" || fk === "audio")) {
        toast(`Streaming ${n.name} from ${label}…`);
        void resolveCloudDownloadTarget(n.cloudProvider as OAuthProvider, n.cloudId, n.cloudPath || n.cloudHref || "", n.cloudHref)
          .then((target) => {
            let playUrl = target.url;
            const auth = target.headers.Authorization ?? "";
            if (auth && isNativeRuntime() && window.OmniVaultNative?.registerCloudStream) {
              const proxied = window.OmniVaultNative.registerCloudStream(target.url, auth);
              if (proxied) playUrl = proxied;
            }
            vfs.update(n.id, { url: playUrl });
            openItem(n.id, siblings);
          })
          .catch((err) => toast(`${label} stream failed: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      void downloadCloudToDevice(n).then(() => {
        const freshNode = vfs.get(n.id);
        if (freshNode?.blob || freshNode?.realPath) {
          if (freshNode.archive) {
            setDir(pane, n.id);
            focusRow(pane);
          } else {
            openItem(n.id, siblings);
          }
        }
      });
      return;
    }
    openItem(n.id, siblings);
  };

  const writable = (d: string) => {
    if (vfs.rootOf(d) === "vault" && !vfs.vfsStore.get().vaultOpen) return toast("Unlock the Vault first"), false;
    if (!vfs.isWritable(d)) return toast(`${vfs.get(d)?.name} is read-only here — open a folder inside it`), false;
    return true;
  };
  const transfer = (op: "copy" | "move") => {
    if (!targets.length) return toast("Focus or select a file first");
    if (s.dual) {
      if (writable(other)) startJob(op, targets, other);
      files.set({ selection: [] });
    } else {
      files.set({ clip: { op, ids: targets }, selection: [] });
      toast(`${targets.length} item${targets.length > 1 ? "s" : ""} ready — open the destination and press Paste`);
    }
  };
  const paste = () => {
    if (!s.clip || !writable(dir)) return;
    startJob(s.clip.op, s.clip.ids, dir);
    files.set({ clip: null });
  };
  const need = (fn: () => void) => (targets.length ? fn() : toast("Focus or select a file first"));
  const rename = () => need(() => setDlg({ t: targets.length > 1 ? "batch" : "rename", ids: targets }));
  const extract = () =>
    need(() => {
      const n = vfs.get(targets[0])!;
      if (kindOf(n.name) === "archive" || n.archive) setDlg({ t: "extract", ids: [n.id] });
      else toast("Focus an archive (.zip, .7z, .rar, .tar…) to extract");
    });

  useRemote(
    "back",
    () => {
      const path = vfs.pathOf(dir);
      if (s.selection.length || s.selectMode) return files.set({ selection: [], selectMode: false });
      if (path.length > 1) {
        const exitedId = dir;
        setDir(fp, path[path.length - 2].id);
        focusRow(fp, exitedId);
      } else {
        // Lift focus cleanly up to the active top nav pill (matches Pillar 1 Back contract)
        document.querySelector<HTMLElement>('[data-nav="Files"]')?.focus({ preventScroll: true });
      }
    },
    isActive,
  );
  useRemote(
    "menu",
    () => {
      if (overlayOpen()) return;
      const row = (document.activeElement as HTMLElement | null)?.dataset.row;
      if (row) liveCursor = row;
      const st = files.get();
      const curDir = dirOf(st.dual ? st.focusPane : 0);
      const cId = liveCursor || st.cursor;
      const curTargets = (st.selection.length ? st.selection : cId ? [cId] : []).filter(
        (i) => vfs.get(i)?.parent && (st.selection.length ? true : vfs.get(i)?.parent === curDir || st.expanded.length > 0),
      );
      setDlg({
        t: "menu",
        ids: row && !st.selection.includes(row) ? [row] : curTargets.length ? curTargets : row ? [row] : [],
      });
    },
    isActive,
  );
  useRemote(
    "play",
    () => {
      const el = document.activeElement as HTMLElement | null;
      const row = el?.dataset.row;
      if (!row) return el?.click();
      const n = vfs.get(row)!;
      if (n.dir) return void setDlg({ t: "props", ids: [row] });
      const sib = listing(n.parent!).filter((x) => !x.dir).map((x) => x.id);
      if (!n.blob && !n.realPath && n.cloudProvider && n.cloudId) {
        const label = getCloudDisplayName(n.cloudProvider);
        toast(`Fetching ${n.name} from ${label}…`);
        void vfs
          .fetchCloudFileBlob(n.id)
          .then(() => quickLook(row, sib))
          .catch((err) => toast(`${label}: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      quickLook(row, sib);
    },
    isActive,
  );
  useRemote(
    "pane",
    () => {
      if (overlayOpen()) return;
      if (!s.dual) files.set({ dual: true });
      const next = s.dual ? 1 - s.focusPane : 1;
      files.set({ focusPane: next, selection: [], cursor: "" });
      focusRow(next);
    },
    isActive,
  );

  const drag = (e: RPE<HTMLDivElement>) => {
    if (!e.buttons) return;
    const r = e.currentTarget.parentElement!.getBoundingClientRect();
    const v = s.split === "side" ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
    files.set({ ratio: Math.max(25, Math.min(75, (t.rtl && s.split === "side" ? 1 - v : v) * 100)) });
  };

  const cycleRatio = () => {
    const steps = [35, 50, 65];
    const next = steps[(steps.indexOf(s.ratio) + 1) % steps.length];
    files.set({ ratio: next });
    toast(`Split ratio: ${next}% / ${100 - next}%`);
  };

  useEffect(() => {
    const onFsChanged = () => {
      const st = files.get();
      const visiblePanes = st.dual ? [0, 1] : [0];
      const seen = new Set<string>();
      for (const p of visiblePanes) {
        const d = st.panes[p].tabs[st.panes[p].active];
        if (!d || seen.has(d)) continue;
        seen.add(d);
        if (vfs.get(d)?.realPath) void vfs.loadNativeDirAsync(d);
      }
    };
    window.addEventListener("omnivault-fs-changed", onFsChanged);
    return () => window.removeEventListener("omnivault-fs-changed", onFsChanged);
  }, []);
  const menuTargets = dlg?.t === "menu" && dlg.ids.length ? dlg.ids : targets;
  const m0 = menuTargets[0] ? vfs.get(menuTargets[0]) : null;
  return (
    <div ref={box} className="relative flex h-full flex-col gap-2.5 pt-4">
      <div className="flex items-center gap-1.5">
        {VOLS.filter((v) => v[0] !== "root" || t.rootExplorer).map(([id, label, I]) => (
          <Btn
            key={id}
            sm
            kind={vfs.rootOf(dir) === id ? "solid" : undefined}
            onClick={() => {
              if (id === "apps") return go("Apps");
              if (id === "usb" && ejected) return toast("USB Drive is ejected — remount it from Home");
              setDir(fp, id);
            }}
          >
            <I size={13} /> {label}
          </Btn>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Seg value={view} options={[["Grid", "Grid"], ["Large", "Large List"], ["Detail", "Detailed"], ["Tree", "Tree"]]} onChange={(v) => files.set({ view: v, views: { ...s.views, [dir]: v } })} />
        <span className="flex-1" />
        <Btn sm onClick={() => { const k: SortKey[] = ["Name", "Size", "Date", "Type", "Extension"]; files.set({ sort: k[(k.indexOf(s.sort) + 1) % k.length] }); }}>Sort: {s.sort}</Btn>
        <Btn sm onClick={() => files.set({ desc: !s.desc })} aria-label="Sort direction">{s.desc ? "↓" : "↑"}</Btn>
        <Btn sm on={s.foldersFirst} onClick={() => files.set({ foldersFirst: !s.foldersFirst })}>Folders first</Btn>
        <Btn sm on={t.showHidden} onClick={() => theme.set({ showHidden: !t.showHidden })}><Eye size={13} /> Hidden</Btn>
        <Btn sm on={s.selectMode} onClick={() => files.set((st) => ({ selectMode: !st.selectMode, selection: st.selectMode ? [] : st.selection }))}>
          <ListChecks size={13} /> {s.selectMode ? `Done (${s.selection.length})` : "Select"}
        </Btn>
        <Btn sm on={s.dual} onClick={() => files.set({ dual: !s.dual, focusPane: 0 })}><Columns2 size={13} /> Dual</Btn>
        {s.dual && (
          <>
            <Btn sm onClick={() => files.set({ split: s.split === "side" ? "stack" : "side" })}><Rows2 size={13} /> {s.split === "side" ? "Stack" : "Side"}</Btn>
            <Btn sm onClick={cycleRatio} title="Cycle dual-pane split ratio">Split {s.ratio}%</Btn>
          </>
        )}
        <Btn sm onClick={() => setDlg({ t: "search", ids: [] })}><SearchIcon size={13} /> Search</Btn>
        {vfs.get(dir)?.cloudProvider && vfs.get(dir)?.dir && (
          <Btn sm onClick={() => fetchCloudFolder(dir, true)} title="Refresh live cloud directory">
            <RefreshCw size={13} className={s.cloudLoading === dir ? "animate-spin" : ""} /> Refresh
          </Btn>
        )}
        <Btn sm onClick={() => writable(dir) && setDlg({ t: "newfolder", ids: [] })}><FolderPlus size={13} /> New</Btn>
      </div>

      <div className={`flex min-h-0 flex-1 ${s.dual && s.split === "stack" ? "flex-col" : ""}`}>
        <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: s.dual ? s.ratio : 1 }}>
          <Pane idx={0} onOpen={open} />
        </div>
        {s.dual && (
          <>
            <div
              role="separator"
              aria-label="Resize panes"
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={drag}
              onClick={() => files.set({ ratio: 50 })}
              className={`group flex shrink-0 touch-none items-center justify-center ${s.split === "side" ? "w-3 cursor-col-resize" : "h-3 cursor-row-resize"}`}
            >
              <div className={`rounded-full bg-fill ${s.split === "side" ? "h-16 w-1" : "h-1 w-16"}`} />
            </div>
            <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: 100 - s.ratio }}>
              <Pane idx={1} onOpen={open} />
            </div>
          </>
        )}
      </div>

      {/* D-pad-accessible action dock directly below the file list */}
      <div className="flex shrink-0 justify-center pt-0.5">
        <div className="glass flex flex-wrap items-center gap-1 rounded-full p-1" style={{ background: "color-mix(in srgb, var(--solid) 86%, transparent)" }}>
          <Btn sm on={s.selectMode} onClick={() => files.set((st) => ({ selectMode: !st.selectMode, selection: st.selectMode ? [] : st.selection }))}>
            <ListChecks size={14} /> {s.selectMode ? `Done (${s.selection.length})` : "Select"}
          </Btn>
          {s.selectMode && (
            <>
              <Btn sm onClick={() => files.set({ selection: listing(dir).filter((x) => !x.traversal).map((x) => x.id), selectMode: true })}>All</Btn>
              {s.selection.length > 0 && <Btn sm onClick={() => files.set({ selection: [] })}>Clear</Btn>}
            </>
          )}
          {!s.selectMode && s.selection.length > 0 && <span className="mono px-3 text-[0.86rem] text-accent">{s.selection.length} selected</span>}
          {s.clip && (
            <>
              <Btn sm kind="primary" onClick={paste}><ClipboardPaste size={14} /> Paste {s.clip.ids.length}</Btn>
              <Btn sm onClick={() => files.set({ clip: null })} aria-label="Clear clipboard"><X size={14} /></Btn>
            </>
          )}
          <Btn sm onClick={() => transfer("copy")}><Copy size={14} /> Copy{s.dual ? " →" : ""}</Btn>
          <Btn sm onClick={() => transfer("move")}><FolderInput size={14} /> Move{s.dual ? " →" : ""}</Btn>
          <Btn sm onClick={rename}><PencilLine size={14} /> Rename</Btn>
          <Btn sm onClick={extract}><ArchiveRestore size={14} /> Extract</Btn>
          <Btn sm onClick={() => need(() => setDlg({ t: "send", ids: targets }))}><Send size={14} /> Send</Btn>
          <Btn sm onClick={() => setDlg({ t: "menu", ids: targets })}><MoreHorizontal size={14} /> More</Btn>
        </div>
      </div>

      {dlg?.t === "menu" && (
        <ActionMenu
          title={m0 ? (menuTargets.length > 1 ? `${menuTargets.length} items` : m0.name) : vfs.get(dir)!.name}
          onClose={() => setDlg(null)}
          items={[
            { label: "QuickLook", icon: <Eye size={16} />, disabled: !m0 || m0.dir, run: () => quickLook(m0!.id, listing(m0!.parent!).filter((x) => !x.dir).map((x) => x.id)) },
            {
              label: "Open With…",
              icon: <AppWindow size={16} />,
              disabled: !m0 || m0.dir,
              run: () => {
                if (!m0) return;
                if (isNativeRuntime()) {
                  if (m0.realPath) {
                    if (!nativeOpenWith(m0.realPath)) toast("No compatible external app found");
                  } else if (m0.cloudProvider && m0.cloudId) {
                    void downloadCloudToDevice(m0).then(() => {
                      const fresh = vfs.get(m0.id);
                      if (fresh?.realPath) nativeOpenWith(fresh.realPath);
                    });
                  }
                } else {
                  openItem(m0.id, [m0.id]);
                }
              },
            },
            ...(isNativeRuntime() && m0?.realPath && !m0.dir
              ? [{ label: "Share", icon: <Send size={16} />, run: () => { if (!nativeShareFile(m0.realPath!)) toast("Could not open share dialog"); } }]
              : []),
            ...(m0?.cloudProvider && !m0.dir
              ? [{ label: "Download to /Download", icon: <Download size={16} />, run: () => void downloadCloudToDevice(m0) }]
              : []),
            {
              label: s.selection.includes(menuTargets[0] ?? activeCursor) ? "Deselect" : "Multi-Select",
              icon: <Check size={16} />,
              disabled: !m0,
              run: () => {
                const id = menuTargets[0];
                if (!id) return;
                files.set((st) => ({
                  selectMode: true,
                  selection: st.selection.includes(id) ? st.selection.filter((x) => x !== id) : [...st.selection, id],
                }));
              },
            },
            { label: "Select all", icon: <ListChecks size={16} />, run: () => files.set({ selectMode: true, selection: listing(dir).filter((x) => !x.traversal).map((x) => x.id) }) },
            { label: "Copy", icon: <Copy size={16} />, disabled: !m0, run: () => { if (s.dual) { if (writable(other)) startJob("copy", menuTargets, other); files.set({ selection: [] }); } else { files.set({ clip: { op: "copy", ids: menuTargets }, selection: [] }); toast(`${menuTargets.length} item${menuTargets.length > 1 ? "s" : ""} ready — press Paste`); } } },
            { label: "Move", icon: <FolderInput size={16} />, disabled: !m0, run: () => { if (s.dual) { if (writable(other)) startJob("move", menuTargets, other); files.set({ selection: [] }); } else { files.set({ clip: { op: "move", ids: menuTargets }, selection: [] }); toast(`${menuTargets.length} item${menuTargets.length > 1 ? "s" : ""} ready — press Paste`); } } },
            { label: "Rename", icon: <PencilLine size={16} />, disabled: !m0, run: () => setDlg({ t: menuTargets.length > 1 ? "batch" : "rename", ids: menuTargets }) },
            { label: "Batch regex rename", icon: <Regex size={16} />, run: () => setDlg({ t: "batch", ids: menuTargets.length > 1 ? menuTargets : listing(dir).filter((x) => !x.dir).map((x) => x.id) }) },
            { label: "Compress…", icon: <Archive size={16} />, disabled: !m0, run: () => setDlg({ t: "archive", ids: menuTargets }) },
            { label: "Properties & hashes", icon: <Info size={16} />, disabled: !m0, run: () => setDlg({ t: "props", ids: menuTargets }) },
            { label: "Send to Phone/TV", icon: <Send size={16} />, disabled: !m0, run: () => setDlg({ t: "send", ids: menuTargets }) },
            { label: "Move to Vault", icon: <Lock size={16} />, disabled: !m0, run: () => { if (writable("vault")) { startJob("move", menuTargets, "vault"); toast("Moved into Vault (content encryption simulated)"); } } },
            { label: "Delete to Trash", icon: <Trash2 size={16} />, disabled: !m0, run: () => { const perm = vfs.rootOf(menuTargets[0]) === "trash"; const ids = [...menuTargets]; vfs.trash(ids); files.set({ selection: [], cursor: "" }); toast(perm ? "Deleted permanently" : `Moved ${ids.length} to Recycle Bin`, perm ? undefined : [{ label: "Undo", run: () => ids.forEach(vfs.restore) }]); } },
            ...(s.dual ? [{ label: `Split Ratio (${s.ratio}%)`, icon: <Columns2 size={16} />, run: cycleRatio }] : []),
            { label: "New text file", icon: <FileText size={16} />, run: () => writable(dir) && setDlg({ t: "newfile", ids: [] }) },
            { label: t.rootExplorer ? "Hide Root Explorer" : "Root Explorer", icon: <SquareTerminal size={16} />, run: () => { theme.set({ rootExplorer: !t.rootExplorer }); if (!t.rootExplorer) toast("Root not granted — browsing read-only, UI stays responsive"); } },
            { label: vfs.rootOf(dir) === "usb" ? "Safe Eject USB" : "Storage Analyzer", icon: <Usb size={16} />, run: () => { if (vfs.rootOf(dir) === "usb") { vfs.vfsStore.set({ ejected: true }); setDir(fp, "internal"); toast("USB Drive is safe to remove"); } else ui.set({ analyzer: "internal" }); } },
          ]}
        />
      )}
      {dlg?.t === "batch" && <BatchRename ids={dlg.ids} onClose={() => setDlg(null)} />}
      {dlg?.t === "rename" && <NameDialog title="Rename" initial={vfs.get(dlg.ids[0])!.name} onClose={() => setDlg(null)} onSubmit={(v) => { const n = vfs.get(dlg.ids[0])!; if (v !== n.name) vfs.update(n.id, { name: vfs.uniqueName(n.parent!, v) }); }} />}
      {dlg?.t === "newfolder" && <NameDialog title="New folder" initial="New Folder" onClose={() => setDlg(null)} onSubmit={(v) => vfs.add(dir, { name: vfs.uniqueName(dir, v), dir: true })} />}
      {dlg?.t === "newfile" && <NameDialog title="New text file" initial="untitled.txt" onClose={() => setDlg(null)} onSubmit={(v) => vfs.add(dir, { name: vfs.uniqueName(dir, v), text: "", size: 0 })} />}
      {dlg?.t === "props" && <Properties id={dlg.ids[0]} onClose={() => setDlg(null)} />}
      {dlg?.t === "archive" && <ArchiveCreate ids={dlg.ids} dest={vfs.isWritable(dir) ? dir : "downloads"} onClose={() => { setDlg(null); files.set({ selection: [] }); }} />}
      {dlg?.t === "extract" && <Extract id={dlg.ids[0]} dest={s.dual && vfs.isWritable(other) ? other : vfs.isWritable(vfs.get(dlg.ids[0])!.parent!) ? vfs.get(dlg.ids[0])!.parent! : "downloads"} onClose={() => setDlg(null)} />}
      {dlg?.t === "send" && <SendDialog ids={dlg.ids} onClose={() => setDlg(null)} />}
      {dlg?.t === "search" && <Search dir={dir} onClose={() => setDlg(null)} onPick={(n) => { setDir(fp, n.dir ? n.id : n.parent!); if (!n.dir) setTimeout(() => box.current?.querySelector<HTMLElement>(`[data-row="${n.id}"]`)?.focus(), 80); }} />}
    </div>
  );
}
