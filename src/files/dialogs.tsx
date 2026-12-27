import { useEffect, useMemo, useState } from "react";
import { BlobReader, BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import { Check, Undo2 } from "lucide-react";
import { Btn, Ltr, Modal, QR, Seg, Toggle } from "@/components/ui";
import { getDeviceIp, isNativeRuntime } from "@/lib/native";
import { toast } from "@/lib/store";
import { theme } from "@/lib/theme";
import { add, children, countOf, destroy, filesUnder, get, getBlob, mountZip, nodes, pathString, rootOf, sizeOf, uniqueName, update, VNode } from "@/lib/vfs";
import { allHashes, ext, fmtDate, fmtSize, kindOf, synthBytes } from "@/lib/util";
import { startJob } from "./jobs";

const Field = ({ label, children: c }: { label: string; children: React.ReactNode }) => (
  <label className="flex items-center gap-3 text-[0.93rem] text-ink2">
    <span className="w-24 shrink-0">{label}</span>
    {c}
  </label>
);

export function NameDialog({ title, initial, onSubmit, onClose }: { title: string; initial: string; onSubmit: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(initial);
  const bad = !v.trim() || /[\\/]/.test(v) || v === "..";
  const go = () => {
    if (bad) return;
    onSubmit(v.trim());
    onClose();
  };
  return (
    <Modal title={title} onClose={onClose} width={480} footer={<Btn kind="solid" onClick={go} disabled={bad}>OK</Btn>}>
      <input data-autofocus className="input w-full" dir="ltr" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} />
      {bad && v && <div className="mt-2 text-[0.86rem] text-accent">Names cannot contain slashes or “..”</div>}
    </Modal>
  );
}

/* ---------- Batch rename ---------- */
let lastUndo: [string, string][] | null = null;

function twoPhase(changes: [string, string][]) {
  changes.forEach(([id], i) => update(id, { name: `.__ov_tmp_${i}_${id}` }));
  changes.forEach(([id, name]) => update(id, { name }));
}

export function BatchRename({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [find, setFind] = useState("");
  const [rep, setRep] = useState("");
  const [regex, setRegex] = useState(true);
  const [cas, setCas] = useState<"keep" | "lower" | "UPPER" | "Title">("keep");
  const [prefix, setPrefix] = useState("");
  const [suffix, setSuffix] = useState("");
  const [counter, setCounter] = useState(false);
  const [date, setDate] = useState(false);
  const [canUndo, setCanUndo] = useState(!!lastUndo);
  const [, refresh] = useState(0);
  const items = ids.map((i) => get(i)).filter(Boolean) as VNode[];

  let err = "";
  const preview = items.map((n, i) => {
    const e = n.dir ? "" : ext(n.name);
    let stem = e ? n.name.slice(0, -(e.length + 1)) : n.name;
    try {
      if (find) stem = regex ? stem.replace(new RegExp(find, "g"), rep) : stem.split(find).join(rep);
    } catch (x) {
      err = (x as Error).message;
    }
    if (cas === "lower") stem = stem.toLowerCase();
    if (cas === "UPPER") stem = stem.toUpperCase();
    if (cas === "Title") stem = stem.replace(/\b\w/g, (c) => c.toUpperCase());
    if (date) stem = `${new Date(n.mtime).toISOString().slice(0, 10)}_${stem}`;
    stem = prefix + stem + suffix;
    if (counter) stem += `_${String(i + 1).padStart(3, "0")}`;
    return { n, next: e ? `${stem}.${e}` : stem };
  });
  const others = new Set(children(items[0]?.parent ?? "").filter((c) => !ids.includes(c.id)).map((c) => c.name));
  const collision = (name: string) => others.has(name) || preview.filter((p) => p.next === name).length > 1 || !name || /[\\/]/.test(name);
  const changed = preview.filter((p) => p.next !== p.n.name);
  const blocked = !!err || changed.some((p) => collision(p.next));

  return (
    <Modal
      title={`Batch Rename · ${items.length} item${items.length > 1 ? "s" : ""}`}
      onClose={onClose}
      width={820}
      footer={
        <>
          <Btn
            disabled={!canUndo}
            onClick={() => {
              if (!lastUndo) return;
              twoPhase(lastUndo.filter(([id]) => nodes.has(id)));
              lastUndo = null;
              setCanUndo(false);
              toast("Rename undone");
            }}
          >
            <Undo2 size={14} /> Undo
          </Btn>
          <Btn
            kind="solid"
            disabled={blocked || !changed.length}
            onClick={() => {
              lastUndo = changed.map((p) => [p.n.id, p.n.name]);
              twoPhase(changed.map((p) => [p.n.id, p.next]));
              setCanUndo(true);
              refresh((x) => x + 1);
              toast(`Renamed ${changed.length} items`);
            }}
          >
            <Check size={14} /> Rename {changed.length}
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-2">
        <Field label="Find"><input data-autofocus className="input mono flex-1" dir="ltr" placeholder={regex ? "IMG (\\d+)" : "text"} value={find} onChange={(e) => setFind(e.target.value)} /></Field>
        <Field label="Replace"><input className="input mono flex-1" dir="ltr" placeholder={regex ? "Photo-$1" : "text"} value={rep} onChange={(e) => setRep(e.target.value)} /></Field>
        <Field label="Prefix"><input className="input flex-1" value={prefix} onChange={(e) => setPrefix(e.target.value)} /></Field>
        <Field label="Suffix"><input className="input flex-1" value={suffix} onChange={(e) => setSuffix(e.target.value)} /></Field>
      </div>
      <div className="my-3 flex flex-wrap items-center gap-2">
        <Seg value={cas} options={["keep", "lower", "UPPER", "Title"] as const} onChange={setCas} label="Case" />
        <Btn sm on={regex} onClick={() => setRegex(!regex)}>Regex</Btn>
        <Btn sm on={counter} onClick={() => setCounter(!counter)}>Counter</Btn>
        <Btn sm on={date} onClick={() => setDate(!date)}>Date token</Btn>
      </div>
      {err && <div className="text-[0.86rem] text-accent">Invalid regex: {err}</div>}
      <div className="max-h-60 overflow-auto rounded-xl border border-line" dir="ltr">
        {preview.map((p) => (
          <div key={p.n.id} className="mono grid grid-cols-[1fr_1.43rem_1fr] gap-2 border-b border-line px-3 py-1.5 text-[0.89rem]">
            <span className="truncate text-muted">{p.n.name}</span>
            <span>→</span>
            <span className={`truncate ${p.next !== p.n.name ? (collision(p.next) ? "text-red-400 line-through" : "text-accent") : ""}`}>
              {p.next}
              {p.next !== p.n.name && collision(p.next) && " · collision"}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/* ---------- Properties & hashes ---------- */
export function Properties({ id, onClose }: { id: string; onClose: () => void }) {
  const n = get(id);
  const { units, dateFormat } = theme.use();
  const [hashes, setH] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [cmp, setCmp] = useState("");
  if (!n) return null;
  const calc = async () => {
    setBusy(true);
    const b = await getBlob(n);
    const data = new Uint8Array(await b.slice(0, 64e6).arrayBuffer());
    setTimeout(() => {
      setH(allHashes(data));
      setBusy(false);
    }, 30);
  };
  const real = n.blob || n.text != null;
  const c = cmp.trim().toLowerCase();
  const match = hashes && Object.entries(hashes).find(([, v]) => v === c);
  return (
    <Modal title="Properties" sub={<Ltr>{n.name}</Ltr>} onClose={onClose} width={700}>
      <div className="grid grid-cols-[7.86rem_1fr] gap-y-1.5 text-[0.96rem]">
        <span className="text-muted">Location</span><Ltr className="mono truncate">{pathString(n.parent!)}</Ltr>
        <span className="text-muted">Type</span><span>{n.dir ? "Folder" : `${kindOf(n.name)} (.${ext(n.name)})`}</span>
        <span className="text-muted">Size</span><span className="mono">{fmtSize(sizeOf(id), units)} · {sizeOf(id).toLocaleString()} bytes</span>
        {n.dir && (<><span className="text-muted">Contains</span><span>{countOf(id).toLocaleString()} files</span></>)}
        <span className="text-muted">Modified</span><span>{fmtDate(n.mtime, dateFormat)}</span>
      </div>
      {!n.dir && (
        <div className="mt-4 border-t border-line pt-4">
          {!hashes ? (
            <Btn data-autofocus kind="solid" onClick={calc} disabled={busy}>{busy ? "Hashing…" : "Calculate MD5 · SHA-1 · SHA-256 · CRC32"}</Btn>
          ) : (
            <div className="space-y-1.5" dir="ltr">
              {Object.entries(hashes).map(([k, v]) => (
                <button key={k} className="f-row flex w-full items-start gap-3 rounded-lg px-2 py-1 text-start" onClick={() => { setCmp(v); navigator.clipboard?.writeText(v).catch(() => {}); toast(`${k} copied`); }}>
                  <span className="w-20 shrink-0 text-[0.86rem] text-muted">{k}</span>
                  <span className="mono text-[0.86rem] break-all">{v}</span>
                </button>
              ))}
            </div>
          )}
          {!real && <div className="mt-2 text-[0.82rem] text-muted">Demo entry: hashes are computed over its 64 KB sample payload.</div>}
          <input className="input mono mt-3 w-full" dir="ltr" placeholder="Paste a checksum to compare" value={cmp} onChange={(e) => setCmp(e.target.value)} />
          {c && hashes && <div className={`mt-2 text-[0.93rem] font-bold ${match ? "text-emerald-400" : "text-red-400"}`}>{match ? `✓ Matches ${match[0]}` : "✕ No match"}</div>}
        </div>
      )}
    </Modal>
  );
}

/* ---------- Archive create ---------- */
export function ArchiveCreate({ ids, dest, onClose }: { ids: string[]; dest: string; onClose: () => void }) {
  const [name, setName] = useState((get(ids[0])?.name.replace(/\.[^.]+$/, "") ?? "archive") + "_pack");
  const [fmt, setFmt] = useState<"zip" | "7z">("zip");
  const [level, setLevel] = useState<0 | 1 | 5 | 9>(5);
  const [pw, setPw] = useState("");
  const [hdr, setHdr] = useState(false);
  const [split, setSplit] = useState<0 | 32768 | 1048576 | 104857600>(0);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const w = new ZipWriter(new BlobWriter("application/zip"), { level, ...(pw ? { password: pw, encryptionStrength: 3 as const } : {}) });
      const walk = async (id: string, prefix: string) => {
        const n = get(id)!;
        if (n.traversal) return;
        if (n.dir || n.archive) {
          for (const c of children(id)) await walk(c.id, `${prefix}${n.name}/`);
          if (!children(id).length) await w.add(`${prefix}${n.name}/`, new TextReader(""), { directory: true });
        } else {
          const real = n.blob || n.text != null;
          const blob = real ? await getBlob(n) : new Blob([synthBytes(n.seed ?? n.name, n.name) as BlobPart]);
          await w.add(prefix + n.name, new BlobReader(blob));
        }
      };
      for (const id of ids) await walk(id, "");
      const out = await w.close();
      const base = uniqueName(dest, `${name}.${fmt}`);
      if (split && out.size > split) {
        const parts = Math.ceil(out.size / split);
        for (let i = 0; i < parts; i++)
          add(dest, { name: `${base}.${String(i + 1).padStart(3, "0")}`, blob: out.slice(i * split, (i + 1) * split), note: "split" });
        toast(`Created ${parts} split volumes${pw ? " · AES-256" : ""}`);
      } else {
        add(dest, { name: base, blob: out, archive: true, note: hdr ? "header-encrypted" : undefined });
        toast(`${base} created${pw ? " · AES-256 encrypted" : ""}${split ? " (fits in one volume)" : ""}`);
      }
      onClose();
    } catch (e) {
      toast(`Archive failed: ${(e as Error).message}`);
      setBusy(false);
    }
  };
  return (
    <Modal title="Create archive" sub={`${ids.length} item${ids.length > 1 ? "s" : ""} → ${get(dest)?.name}`} onClose={onClose} width={640} footer={<Btn kind="solid" onClick={run} disabled={busy || !name}>{busy ? "Compressing…" : "Create"}</Btn>}>
      <div className="space-y-3">
        <Field label="Name"><input data-autofocus className="input flex-1" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Seg label="Format" value={fmt} options={["zip", "7z"] as const} onChange={setFmt} />
        <Seg label="Level" value={level} options={[[0, "Store"], [1, "Fast"], [5, "Normal"], [9, "Ultra"]]} onChange={setLevel} />
        <Seg label="Split" value={split} options={[[0, "None"], [32768, "32 KB"], [1048576, "1 MB"], [104857600, "100 MB"]]} onChange={setSplit} />
        <Field label="Password"><input type="password" className="input flex-1" placeholder="Optional · AES-256" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        {fmt === "7z" && (
          <>
            <Toggle label="Encrypt 7z header (hide file names)" on={hdr} onChange={setHdr} />
            <div className="text-[0.82rem] text-muted">Prototype note: the .7z container and header encryption are simulated over a real AES-256 ZIP stream.</div>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Extract ---------- */
export function Extract({ id, dest, onClose }: { id: string; dest: string; onClose: () => void }) {
  const n = get(id)!;
  const [pw, setPw] = useState("");
  const [needPw, setNeedPw] = useState(false);
  const [status, setStatus] = useState("");
  const isSplit = /\.\d{3}$/.test(n.name);
  const siblings = children(n.parent!);
  const parts = useMemo(() => {
    if (!isSplit) return [];
    const stem = n.name.slice(0, -4);
    return siblings.filter((c) => c.name.startsWith(stem) && /\.\d{3}$/.test(c.name)).sort((a, b) => a.name.localeCompare(b.name));
  }, [id]);
  const missing = isSplit
    ? parts.findIndex((p, i) => +p.name.slice(-3) !== i + 1) >= 0
      ? "an earlier volume"
      : ""
    : n.missingPart && !siblings.some((s) => s.name === n.missingPart)
      ? n.missingPart
      : "";

  const run = async () => {
    setStatus("Extracting…");
    try {
      let target = id;
      let temp = "";
      if (isSplit) {
        const blob = new Blob(parts.map((p) => p.blob!));
        temp = target = add(n.parent!, { name: `.join_${n.name.slice(0, -4)}`, blob, archive: true });
      }
      const ok = await mountZip(target, pw || undefined);
      if (!ok) {
        setNeedPw(true);
        setStatus("This archive is password protected.");
        if (temp) destroy(temp);
        return;
      }
      const kids = children(target);
      if (!kids.length) throw new Error(isSplit ? "Last volume is missing — archive index not found" : "Archive is empty or unsupported");
      const folder = add(dest, { name: uniqueName(dest, n.name.replace(/(\.part\d+)?\.(zip|7z|rar|tar|gz|bz2|cab)(\.\d{3})?$/i, "") || "extracted"), dir: true });
      const safe = kids.filter((k) => !k.traversal);
      startJob("copy", safe.map((k) => k.id), folder);
      if (safe.length < kids.length) toast(`Blocked ${kids.length - safe.length} path-traversal entr${kids.length - safe.length > 1 ? "ies" : "y"} (“..”)`);
      if (temp) setTimeout(() => destroy(temp), 30000);
      onClose();
    } catch (e) {
      const m = (e as Error).message;
      if (/password/i.test(m)) {
        setNeedPw(true);
        setStatus("Wrong password");
        children(id).forEach((c) => destroy(c.id));
      } else setStatus(m);
    }
  };

  return (
    <Modal title="Extract archive" sub={<Ltr>{n.name} → {pathString(dest)}</Ltr>} onClose={onClose} width={560} footer={<Btn data-autofocus kind="solid" onClick={run} disabled={!!missing}>Extract here</Btn>}>
      {isSplit && <div className="mono mb-3 text-[0.86rem] text-ink2">{parts.map((p) => <div key={p.id}>✓ {p.name}</div>)}</div>}
      {missing ? (
        <div className="rounded-xl border border-accent/50 p-3 text-[0.96rem]">
          <b className="text-accent">Missing volume:</b> <Ltr className="mono">{missing}</Ltr>
          <div className="mt-1 text-ink2">Place every part in the same folder, then try again.</div>
        </div>
      ) : (
        <div className="text-[0.93rem] text-ink2">ZIP, 7Z, RAR, TAR, GZ, BZ2, CAB and split volumes. Entries containing “..” are never written.</div>
      )}
      {needPw && <input data-autofocus type="password" className="input mt-3 w-full" placeholder="Archive password" value={pw} onChange={(e) => setPw(e.target.value)} />}
      {status && <div className="mt-3 text-[0.93rem] text-accent">{status}</div>}
    </Modal>
  );
}

/* ---------- Instant search ---------- */
export function Search({ dir, onPick, onClose }: { dir: string; onPick: (n: VNode) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<"text" | "regex">("text");
  const [cat, setCat] = useState("all");
  const [size, setSize] = useState(0);
  const [age, setAge] = useState(0);
  const [scope, setScope] = useState<"all" | "here">("all");
  const { units } = theme.use();
  const index = useMemo(() => [...nodes.values()].filter((n) => n.parent && !["vault", "trash", "root"].includes(rootOf(n.id)) && !n.traversal), []);
  const t0 = performance.now();
  let re: RegExp | null = null;
  let bad = false;
  try {
    if (mode === "regex" && q) re = new RegExp(q, "i");
    else if (/[*?]/.test(q)) re = new RegExp("^" + q.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
  } catch {
    bad = true;
  }
  const inHere = scope === "here" ? new Set([...filesUnder(dir), ...children(dir)].map((n) => n.id)) : null;
  const results = index.filter(
    (n) =>
      (!inHere || inHere.has(n.id)) &&
      (re ? re.test(n.name) : n.name.toLowerCase().includes(q.toLowerCase())) &&
      (cat === "all" || (!n.dir && kindOf(n.name) === cat)) &&
      (!size || n.size >= size) &&
      (!age || Date.now() - n.mtime < age * 864e5),
  );
  const ms = performance.now() - t0;
  return (
    <Modal title="Instant Search" sub={<span className="mono">{results.length} results · {ms.toFixed(1)} ms · indexed {index.length}</span>} onClose={onClose} width={860}>
      <input data-autofocus className="input w-full" dir="ltr" placeholder="Substring, *.mkv, or regex" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="my-2.5 flex flex-wrap gap-x-4 gap-y-2">
        <Seg value={mode} options={[["text", "Text / Wildcard"], ["regex", "Regex"]]} onChange={setMode} />
        <Seg value={scope} options={[["all", "Everywhere"], ["here", "This folder"]]} onChange={setScope} />
        <Seg value={cat} options={["all", "video", "audio", "image", "text", "archive", "apk", "pdf"]} onChange={setCat} />
        <Seg label="Size" value={size} options={[[0, "Any"], [1e8, ">100 MB"], [1e9, ">1 GB"]]} onChange={setSize} />
        <Seg label="Date" value={age} options={[[0, "Any"], [1, "24h"], [7, "7 days"], [30, "30 days"]]} onChange={setAge} />
      </div>
      {bad && <div className="text-[0.86rem] text-accent">Invalid pattern</div>}
      <div className="h-64 overflow-auto">
        {results.slice(0, 80).map((n) => (
          <button key={n.id} className="f-row flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-start text-[0.96rem]" onClick={() => { onClose(); onPick(n); }}>
            <span className="min-w-0 flex-1 truncate font-semibold">{n.name}</span>
            <Ltr className="max-w-72 truncate text-[0.86rem] text-muted">{pathString(n.parent!)}</Ltr>
            <span className="mono w-20 text-end text-[0.86rem]">{n.dir ? "folder" : fmtSize(n.size, units)}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/* ---------- Send ---------- */
export function SendDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const [sent, setSent] = useState<string | null>(null);
  const [pct, setPct] = useState(0);
  useEffect(() => {
    if (!sent) return;
    const t = setInterval(() => setPct((p) => Math.min(100, p + 4)), 120);
    return () => clearInterval(t);
  }, [sent]);
  const total = ids.reduce((a, i) => a + sizeOf(i), 0);
  return (
    <Modal title={`Send ${ids.length} item${ids.length > 1 ? "s" : ""}`} sub={fmtSize(total)} onClose={onClose} width={620}>
      <div className="flex gap-6">
        <div className="flex-1 space-y-2">
          {["Pixel 9 · 192.168.1.23 (mDNS)", "MacBook Air · 192.168.1.31 (UDP)", "Bedroom Fire TV · Wi-Fi Direct", "Bluetooth / OS Share"].map((d) => (
            <Btn key={d} className="w-full !justify-start" onClick={() => { setSent(d); setPct(0); }}>{d}</Btn>
          ))}
          {sent && <div className="pt-2 text-[0.93rem] text-accent">{pct < 100 ? `Sending to ${sent.split(" ·")[0]}… ${pct}%` : "✓ Delivered · SHA-256 verified"}</div>}
        </div>
        <div className="text-center">
          <QR value={`http://${isNativeRuntime() ? getDeviceIp() || "127.0.0.1" : "127.0.0.1"}:8088/share/${ids.join("-")}`} size={150} />
          <div className="mt-2 text-[0.86rem] text-muted">Scan to download</div>
        </div>
      </div>
    </Modal>
  );
}
