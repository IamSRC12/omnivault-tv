import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Delete, ExternalLink, FileVideo, Globe, Home, MousePointer2, PackagePlus, Pause, Play, Plus, RefreshCw, Shield, ShieldOff, Trash2, VenetianMask, X } from "lucide-react";
import { isNativeApk } from "@/components/Chrome";
import { ActionMenu, Bar, Btn, Ltr, Seg, Toggle } from "@/components/ui";
import { overlayOpen, useRemote } from "@/lib/dpad";
import { createStore, load, save, toast, ui } from "@/lib/store";
import { artUrl } from "@/lib/art";
import { add, get, uniqueName } from "@/lib/vfs";
import { fmtSize, fmtTime, kindOf, seeded } from "@/lib/util";
import { installApk } from "./Apps";

interface Seg_ { start: number; end: number; pos: number; speed: number }
interface DL {
  id: number; name: string; url: string; size: number; segs: Seg_[]; n: number; status: "active" | "paused" | "expired" | "done" | "scheduled";
  folder: string; expireAt?: number; steals: number; speed: number; page: string; resumedAt?: number; fileId?: string; redirects: string[]; handoff?: boolean;
}

const opts = createStore(load("ov.dlopts", { segments: 16, throttle: 0, wifiOnly: false, window: "Any time" as "Any time" | "01:00–07:00", categorize: true, advanced: false, adblock: true, ua: "Fire TV (Silk)", network: "Wi-Fi" as "Wi-Fi" | "Metered hotspot" }));
opts.subscribe(() => save("ov.dlopts", opts.get()));

function split(size: number, n: number, filled = 0, seed = "x"): Seg_[] {
  const r = seeded(seed);
  return Array.from({ length: n }, (_, i) => {
    const start = Math.floor((size / n) * i);
    const end = i === n - 1 ? size : Math.floor((size / n) * (i + 1));
    return { start, end, pos: start + (end - start) * filled * (0.5 + r()), speed: 0.35 + r() * 1.3 };
  }).map((s) => ({ ...s, pos: Math.min(s.end - 1, s.pos) }));
}
const done = (d: DL) => d.segs.reduce((a, s) => a + (s.pos - s.start), 0);

let did = 3;
const engine = createStore<{ list: DL[]; selected: number }>({
  selected: 0,
  list: [],
});
const patch = (id: number, p: Partial<DL>) => engine.set((s) => ({ list: s.list.map((d) => (d.id === id ? { ...d, ...p } : d)) }));

const folderFor = (name: string) => {
  if (!opts.get().categorize) return "downloads";
  const k = kindOf(name);
  return k === "video" ? "movies" : k === "audio" ? "music" : k === "image" ? "dcim" : k === "pdf" || k === "text" ? "docs" : "downloads";
};
const blocked = () => {
  const o = opts.get();
  if (o.wifiOnly && o.network !== "Wi-Fi") return true;
  const h = new Date().getHours();
  return o.window !== "Any time" && !(h >= 1 && h < 7);
};

let dlTimer: number | null = null;
function ensureDlTimer() {
  if (dlTimer !== null) return;
  dlTimer = window.setInterval(tickDownloads, 150);
}
function stopDlTimer() {
  if (dlTimer !== null) {
    window.clearInterval(dlTimer);
    dlTimer = null;
  }
}

export function enqueue(name: string, size: number, page: string, redirects: string[] = [], folder?: string, handoff = false) {
  const n = opts.get().segments;
  const id = did++;
  engine.set((s) => ({ selected: id, list: [{ id, name, url: redirects.at(-1) ?? `https://${page}/${name}`, size, segs: split(size, n, 0, name + id), n, status: blocked() ? "scheduled" : "active", folder: folder ?? folderFor(name), steals: 0, speed: 0, page, redirects, handoff }, ...s.list] }));
  ensureDlTimer();
  toast(blocked() ? `${name} scheduled — waiting for window / Wi-Fi` : `Downloading ${name}`);
}

function tickDownloads() {
  const o = opts.get();
  const list = engine.get().list;
  const active = list.filter((d) => d.status === "active").length;
  if (!list.some((d) => d.status === "active" || d.status === "scheduled")) {
    stopDlTimer();
    return;
  }
  for (const d of list) {
    if (d.status === "scheduled") {
      if (!blocked()) patch(d.id, { status: "active" });
      continue;
    }
    if (d.status !== "active") continue;
    if (blocked()) {
      patch(d.id, { status: "scheduled", speed: 0 });
      continue;
    }
    const segs = d.segs.map((s) => ({ ...s }));
    const live = segs.filter((s) => s.pos < s.end);
    let budget = Math.max(16e6, Math.min(70e6, d.size / 16)) * (0.35 + 0.65 * Math.min(1, d.n / 12));
    if (o.throttle) budget = Math.min(budget, (o.throttle * 1e6) / active);
    const weight = live.reduce((a, s) => a + s.speed, 0) || 1;
    let got = 0;
    for (const s of live) {
      const step = Math.min(s.end - s.pos, ((budget * 0.15) / weight) * s.speed * (0.6 + Math.random() * 0.8));
      s.pos += step;
      got += step;
    }
    let steals = d.steals;
    let free = d.n - segs.filter((s) => s.pos < s.end).length;
    while (free > 0) {
      const big = segs.reduce<Seg_ | null>((a, s) => (s.end - s.pos > (a ? a.end - a.pos : d.size / 150) ? s : a), null);
      if (!big) break;
      const mid = Math.floor(big.pos + (big.end - big.pos) / 2);
      segs.push({ start: mid, end: big.end, pos: mid, speed: 0.6 + Math.random() });
      big.end = mid;
      steals++;
      free--;
    }
    const total = segs.reduce((a, s) => a + (s.pos - s.start), 0);
    if (d.expireAt && total / d.size >= d.expireAt) {
      patch(d.id, { segs, steals, status: "expired", speed: 0, expireAt: undefined });
      toast(`${d.name}: HTTP 403 — link expired. Downloaded bytes are kept.`);
    } else if (segs.every((s) => s.pos >= s.end - 1)) {
      const name = uniqueName(d.folder, d.name);
      const fileId = add(d.folder, {
        name,
        size: d.size,
        demoVideo: kindOf(name) === "video" || undefined,
        artSeed: kindOf(name) === "video" ? name : undefined,
        archive: /\.zip$/.test(name) || undefined,
      });
      patch(d.id, { segs, steals, status: "done", speed: 0, fileId });
      if (name.endsWith(".apk")) {
        if (d.handoff) installApk(name, d.size, fileId);
        else toast(`${name} ready`, [{ label: "Install APK", run: () => installApk(name, d.size, fileId) }]);
      } else toast(`${name} saved to ${get(d.folder)?.name}`);
    } else patch(d.id, { segs, steals, speed: got / 0.15 });
  }
}

engine.subscribe(() => {
  if (engine.get().list.some((d) => d.status === "active" || d.status === "scheduled")) ensureDlTimer();
});

const normalizeUrl = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "start") return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
};

const isExternalUrl = (url: string): boolean => {
  const trimmed = url.trim().toLowerCase();
  if (!trimmed || trimmed === "start") return false;
  const host = trimmed.replace(/^https?:\/\//, "").split(/[/?#]/)[0].split(":")[0];
  if (!host || host === "example" || host.endsWith(".example")) return false;
  return host === "localhost" || host.includes(".");
};

const openLiveBrowser = (rawUrl: string): "native" | "popup" | "invalid" => {
  const fullUrl = normalizeUrl(rawUrl);
  if (!fullUrl) return "invalid";
  if (isNativeApk() && window.OmniVaultNative?.openBrowser) {
    window.OmniVaultNative.openBrowser(fullUrl);
    return "native";
  }
  const w = 1060;
  const h = 700;
  const left = Math.max(0, Math.round((window.screen.availWidth - w) / 2));
  const top = Math.max(0, Math.round((window.screen.availHeight - h) / 2));
  window.open(fullUrl, "ov-browser", `width=${w},height=${h},left=${left},top=${top},noopener,noreferrer`);
  return "popup";
};

function recordCompletedDownload(name: string, size: number, dlUrl: string, blob?: Blob, page?: string) {
  const safeSize = Math.max(1, size);
  const folder = folderFor(name);
  const savedName = uniqueName(folder, name);
  const fileId = add(folder, {
    name: savedName,
    size: safeSize,
    blob,
    demoVideo: !blob && kindOf(savedName) === "video" ? true : undefined,
    artSeed: !blob && kindOf(savedName) === "video" ? savedName : undefined,
    archive: /\.zip$/i.test(savedName) || undefined,
  });
  let host = page ?? "direct";
  if (!page) {
    try { host = new URL(dlUrl).host || host; } catch { /* ignore */ }
  }
  const id = did++;
  engine.set((s) => ({
    selected: id,
    list: [
      {
        id,
        name: savedName,
        url: dlUrl,
        size: safeSize,
        segs: [{ start: 0, end: safeSize, pos: safeSize, speed: 1 }],
        n: 1,
        status: "done",
        folder,
        steals: 0,
        speed: 0,
        page: host,
        redirects: [],
        fileId,
      },
      ...s.list,
    ],
  }));
  if (savedName.toLowerCase().endsWith(".apk")) {
    toast(`${savedName} ready`, [{ label: "Install APK", run: () => installApk(savedName, safeSize, fileId) }]);
  } else {
    toast(`${savedName} saved to ${get(folder)?.name}`);
  }
  return { savedName, folder, fileId };
}

const CODES: Record<string, [string, number]> = { "78421": ["StreamPlayer_universal.apk", 86e6], "12345": ["TVLauncher_2.8.apk", 22e6], "55010": ["SpeedTest_tv.apk", 18e6] };

function ShortcodeBar({ onBrowse }: { onBrowse: (url: string) => void }) {
  const [code, setCode] = useState("");
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState<"code" | "url">("url");
  const [chain, setChain] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(true);
  const press = (d: string) => {
    setCode((c) => (d === "⌫" ? c.slice(0, -1) : fresh && c.length === 5 ? d : (c + d).slice(0, 6)));
    setFresh(false);
  };
  const fetchDirectUrl = async (fullUrl: string, fileName: string) => {
    setBusy(true);
    setChain([`Checking ${fullUrl}…`]);
    try {
      let headOk = false;
      let contentLen = 0;
      try {
        const headRes = await fetch(fullUrl, { method: "HEAD" });
        if (headRes.ok) {
          headOk = true;
          contentLen = Number(headRes.headers.get("content-length") || 0);
          setChain((c) => [...c, `HEAD ${headRes.status} OK${contentLen ? ` · ${fmtSize(contentLen)}` : ""}`]);
        } else if (headRes.status !== 405 && headRes.status !== 501) {
          setChain((c) => [...c, `HTTP ${headRes.status} ${headRes.statusText}`.trim()]);
          toast(`Download failed: HTTP ${headRes.status}`);
          return;
        }
      } catch (err) {
        // HEAD may be blocked by CORS or method policies; let GET verify honestly.
        if (err instanceof TypeError) throw err;
      }

      if (headOk && contentLen > 100 * 1024 * 1024) {
        setChain((c) => [...c, "File > 100 MB — handing off to browser download"]);
        openLiveBrowser(fullUrl);
        toast("Large file — opened in browser to download directly");
        return;
      }

      setChain((c) => [...c, "GET fetching file…"]);
      const res = await fetch(fullUrl);
      if (!res.ok) {
        setChain((c) => [...c, `HTTP ${res.status} ${res.statusText}`.trim()]);
        toast(`Download failed: HTTP ${res.status}`);
        return;
      }
      const blob = await res.blob();
      const saved = recordCompletedDownload(fileName, blob.size, fullUrl, blob);
      setChain((c) => [...c, `200 OK · ${fmtSize(blob.size)} saved to ${get(saved.folder)?.name}`]);
    } catch {
      const modeRes = openLiveBrowser(fullUrl);
      setChain((c) => [
        ...c,
        modeRes === "native"
          ? "Direct fetch blocked (CORS) — handed off to native WebView download"
          : "CORS / network blocked direct fetch — opened in browser window",
      ]);
      toast(
        modeRes === "native"
          ? "Direct fetch blocked — handed off to native browser"
          : "CORS blocked direct fetch — opened URL in browser window",
      );
    } finally {
      setBusy(false);
    }
  };
  const run = () => {
    if (busy) return;
    if (mode === "url") {
      const raw = url.trim();
      if (!raw) return;
      const fullUrl = normalizeUrl(raw);
      const clean = fullUrl.replace(/^https?:\/\//i, "");
      const last = clean.split(/[?#]/)[0].split("/").pop() ?? "";
      const isFileUrl = /\.[a-z0-9]{2,5}$/i.test(last) && clean.includes("/");
      if (isFileUrl) {
        if (isExternalUrl(fullUrl)) {
          void fetchDirectUrl(fullUrl, last);
        } else {
          enqueue(last, 40e6 + last.length * 3e6, clean.split("/")[0], [], undefined, last.endsWith(".apk"));
        }
      } else {
        onBrowse(isExternalUrl(fullUrl) ? fullUrl : clean);
      }
      return;
    }
    if (code.length < 4) return toast("Enter a 4–6 digit shortcode");
    setBusy(true);
    const [name, size] = CODES[code] ?? [`app_${code}.apk`, 30e6 + (+code % 50) * 1e6];
    const hops = [`https://go.shortcode.example/${code}`, `302 → https://dl.shortcode.example/r/${code}`, `302 → https://cdn.files.example/${name}`, "200 OK · Accept-Ranges: bytes"];
    setChain([]);
    hops.forEach((h, i) => setTimeout(() => setChain((c) => [...c, h]), 300 * (i + 1)));
    setTimeout(() => {
      setBusy(false);
      enqueue(name, size, "cdn.files.example", [hops[0], `https://cdn.files.example/${name}`], undefined, true);
    }, 1500);
  };
  return (
    <div className="card flex items-center gap-4 p-3.5">
      <Seg value={mode} options={[["code", "Code"], ["url", "URL"]]} onChange={setMode} />
      {mode === "code" ? (
        <>
          <div
            data-focus
            tabIndex={0}
            aria-label={`Shortcode ${code}. Type digits`}
            dir="ltr"
            className="flex gap-1.5 rounded-xl p-1 focus:ring-2 focus:ring-ring"
            onClick={run}
            onKeyDown={(e) => {
              if (/^\d$/.test(e.key)) press(e.key);
              else if (e.key === "Backspace" && code) {
                e.preventDefault();
                press("⌫");
              }
            }}
          >
            {Array.from({ length: Math.max(5, code.length) }, (_, i) => (
              <div key={i} className="mono flex h-12 w-10 items-center justify-center rounded-lg bg-black/40 text-[1.71rem] font-bold text-white shadow-[inset_0_2px_8px_rgba(0,0,0,.7)]">{code[i] ?? ""}</div>
            ))}
          </div>
          <Btn kind="primary" data-autofocus className="!px-6 !py-3 !text-[1.14rem]" onClick={run}>GO <ArrowRight size={17} /></Btn>
          <div className="grid grid-cols-6 gap-1" dir="ltr">
            {["1", "2", "3", "4", "5", "⌫", "6", "7", "8", "9", "0"].map((d) => (
              <button key={d} className="btn sm mono !w-9 !rounded-lg !px-0 !py-0.5" onClick={() => press(d)} aria-label={d === "⌫" ? "Delete digit" : d}>{d === "⌫" ? <Delete size={13} /> : d}</button>
            ))}
          </div>
        </>
      ) : (
        <>
          <input className="input mono flex-1" dir="ltr" placeholder="https://example.org/video.mp4 or website URL" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} />
          <Btn kind="primary" className="!px-6 !py-3" onClick={run}>GO <ArrowRight size={17} /></Btn>
        </>
      )}
      <div className="mono min-w-0 flex-1 text-[0.75rem] leading-[1rem] text-muted" dir="ltr">
        {chain.length ? chain.map((c) => <div key={c} className="truncate">{c}</div>) : mode === "code" && <div>Try 78421 · 12345 · 55010<br />Redirects are tracked; APKs hand off to the installer.</div>}
      </div>
    </div>
  );
}

function SegmentBar({ d }: { d: DL }) {
  return (
    <div className="relative h-7 w-full overflow-hidden rounded-lg bg-fill" dir="ltr" role="img" aria-label={`${d.n} segment progress`}>
      {d.segs.map((s, i) => (
        <div key={i}>
          <div className="absolute inset-y-1" style={{ left: `${(s.start / d.size) * 100}%`, width: `${((s.pos - s.start) / d.size) * 100}%`, background: i % 2 ? "var(--ink)" : "var(--accent)", opacity: d.status === "done" ? 0.9 : 1 }} />
          <div className="absolute inset-y-0 w-px bg-canvas" style={{ left: `${(s.start / d.size) * 100}%` }} />
        </div>
      ))}
    </div>
  );
}

function DownloadList({ onRefresh }: { onRefresh: (d: DL) => void }) {
  const { list, selected } = engine.use();
  const o = opts.use();
  const d = list.find((x) => x.id === selected) ?? list[0];
  const cycleFolder = () => {
    const f = ["downloads", "movies", "music", "docs", "usb"];
    patch(d.id, { folder: f[(f.indexOf(d.folder) + 1) % f.length] });
  };
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.15fr] gap-4">
      <div className="card min-h-0 space-y-0.5 overflow-auto p-2">
        {list.map((x) => (
          <button key={x.id} onFocus={() => engine.set({ selected: x.id })} onClick={() => engine.set({ selected: x.id })} className={`f-row block w-full rounded-xl px-3 py-2 text-start ${x.id === d?.id ? "bg-fill" : ""}`}>
            <div className="flex justify-between gap-3">
              <Ltr className="truncate text-[0.96rem] font-semibold">{x.name}</Ltr>
              <span className="mono text-[0.86rem] text-accent">{Math.floor((done(x) / x.size) * 100)}%</span>
            </div>
            <Bar height={3} className="my-1.5" segments={[{ pct: (done(x) / x.size) * 100 }]} />
            <div className={`mono text-[0.79rem] ${x.status === "expired" ? "text-accent" : "text-muted"}`}>
              {x.status === "active" ? `${fmtSize(x.speed)}/s · ETA ${fmtTime((x.size - done(x)) / Math.max(1, x.speed))}` : x.status === "expired" ? "403 · link expired" : x.status}
              {" · "}{get(x.folder)?.name}
            </div>
          </button>
        ))}
        {!list.length && <div className="p-6 text-center text-muted">No downloads</div>}
      </div>
      {d && (
        <div className="card flex min-h-0 flex-col gap-2.5 overflow-auto p-4">
          <Ltr className="truncate text-[1.21rem] font-bold">{d.name}</Ltr>
          <Ltr className="mono truncate text-[0.79rem] text-muted">{d.url}</Ltr>
          <SegmentBar d={d} />
          <div className="mono flex justify-between text-[0.82rem] text-ink2">
            <span>{fmtSize(done(d))} / {fmtSize(d.size)}</span>
            <span>{d.status === "active" ? d.segs.filter((s) => s.pos < s.end).length : 0}/{d.n} connections · {d.steals} work-steals</span>
          </div>
          {d.resumedAt != null && <div className="mono text-[0.82rem] text-accent">↻ Resumed from byte offset {Math.floor(d.resumedAt).toLocaleString()} with fresh link</div>}
          {d.status === "expired" && <div className="rounded-xl border border-accent/50 p-2.5 text-[0.89rem]">The server answered <b>403 Forbidden</b>. Re-open the source page (same cookies) to fetch a new URL.</div>}
          <div className="flex flex-wrap gap-2">
            {d.status === "active" && <Btn sm onClick={() => patch(d.id, { status: "paused", speed: 0 })}><Pause size={13} /> Pause</Btn>}
            {(d.status === "paused" || d.status === "scheduled") && <Btn sm onClick={() => (blocked() ? toast("Blocked by Wi-Fi only / time window") : patch(d.id, { status: "active" }))}><Play size={13} /> Resume</Btn>}
            {d.status === "expired" && <Btn sm kind="primary" onClick={() => onRefresh(d)}><RefreshCw size={13} /> Refresh Expired Link</Btn>}
            {d.status === "done" && d.name.endsWith(".apk") && <Btn sm kind="primary" onClick={() => installApk(d.name, d.size, d.fileId)}><PackagePlus size={13} /> Install APK</Btn>}
            {d.status !== "done" && <Btn sm onClick={cycleFolder}>Save to: {get(d.folder)?.name}</Btn>}
            <Btn sm onClick={() => engine.set((s) => ({ list: s.list.filter((x) => x.id !== d.id) }))}><Trash2 size={13} /> Remove</Btn>
          </div>
          {o.throttle > 0 && <div className="text-[0.82rem] text-muted">Throttled to {o.throttle} MB/s total</div>}
        </div>
      )}
    </div>
  );
}

/* ---------- Browser ---------- */
interface BTab { url: string; incog: boolean }
const browser = createStore({ tabs: [{ url: "start", incog: false }] as BTab[], active: 0, blocked: 0, refreshing: 0 });
const navigate = (rawUrl: string, launch = true) => {
  const trimmed = rawUrl.trim() || "start";
  if (isExternalUrl(trimmed)) {
    const fullUrl = normalizeUrl(trimmed);
    browser.set((s) => ({ tabs: s.tabs.map((t, i) => (i === s.active ? { ...t, url: fullUrl } : t)) }));
    if (launch) {
      const mode = openLiveBrowser(fullUrl);
      toast(mode === "native" ? "Opened in native TV WebView browser" : "Opened in browser window");
    }
    return;
  }
  const url = trimmed === "start" ? "start" : trimmed.replace(/^https?:\/\//i, "");
  const ads = url.startsWith("news") ? 7 : url.startsWith("video") ? 4 : url.startsWith("files") ? 3 : 0;
  browser.set((s) => ({ tabs: s.tabs.map((t, i) => (i === s.active ? { ...t, url } : t)), blocked: s.blocked + (opts.get().adblock ? ads : 0) }));
};

function Sniffer() {
  const [open, setOpen] = useState(true);
  const [res, setRes] = useState<"2160p" | "1080p" | "720p">("1080p");
  const [aud, setAud] = useState("English");
  const [sub, setSub] = useState("Off");
  const [type, setType] = useState<"HLS .m3u8" | "DASH .mpd">("HLS .m3u8");
  if (!open) return <Btn kind="primary" className="absolute end-3 bottom-3" onClick={() => setOpen(true)}><FileVideo size={14} /> 2 streams</Btn>;
  const size = { "2160p": 1.9e9, "1080p": 720e6, "720p": 380e6 }[res];
  return (
    <div className="absolute end-3 bottom-3 w-[27.86rem] space-y-2 rounded-2xl border border-line bg-solid p-3 text-ink shadow-2xl">
      <div className="flex items-center justify-between text-[0.93rem] font-bold">
        <span>Stream Sniffer · {type === "HLS .m3u8" ? "master.m3u8" : "manifest.mpd"}</span>
        <Btn sm onClick={() => setOpen(false)} aria-label="Hide sniffer"><X size={12} /></Btn>
      </div>
      <Seg value={type} options={["HLS .m3u8", "DASH .mpd"] as const} onChange={setType} />
      <Seg label="Video" value={res} options={["2160p", "1080p", "720p"] as const} onChange={setRes} />
      <Seg label="Audio" value={aud} options={["English", "Español"]} onChange={setAud} />
      <Seg label="Subs" value={sub} options={["Off", "EN", "ES"]} onChange={setSub} />
      <div className="text-[0.79rem] text-muted">Segments are remuxed to MP4 (no re-encode). DRM (Widevine) streams are detected and never downloaded.</div>
      <div className="flex items-center gap-2">
        <Btn kind="primary" sm onClick={() => enqueue(`Expedition_${res}_${aud.slice(0, 2)}${sub !== "Off" ? "_" + sub : ""}.mp4`, size, "video.example")}>Download MP4 · {fmtSize(size)}</Btn>
        <Btn sm disabled>🔒 DRM stream</Btn>
      </div>
    </div>
  );
}

function Page({ url }: { url: string }) {
  const o = opts.use();
  const { refreshing } = browser.use();
  const { list } = engine.use();
  const link = (to: string, label: ReactNode) => (
    <button className="f-row block w-full rounded-xl border border-white/10 px-4 py-2.5 text-start text-[1rem] font-semibold" onClick={() => navigate(to)}>{label}</button>
  );
  const Ad = () =>
    o.adblock ? <div className="rounded-lg border border-dashed border-white/15 py-1 text-center text-[0.79rem] text-white/35">Ad blocked by host filter</div> : <div className="rounded-lg bg-gradient-to-r from-yellow-500 to-red-500 py-3 text-center text-[1rem] font-black text-black">★ WIN A FREE TV NOW ★</div>;
  if (url === "start")
    return (
      <div className="space-y-3 p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="text-[1.57rem] font-bold">Private start page</div>
          <Btn sm kind="primary" data-autofocus onClick={() => navigate("https://duckduckgo.com")}>
            <ExternalLink size={13} /> Open Live Browser
          </Btn>
        </div>
        <div className="grid grid-cols-3 gap-3">
          {link("video.example/expedition", "▶ Video page (HLS/DASH)")}
          {link("files.example", "⬇ File mirror")}
          {link("news.example", "📰 News (ad-heavy)")}
        </div>
        <Ltr className="mono block text-[0.79rem] text-white/45">User-Agent: {o.ua}</Ltr>
      </div>
    );
  if (url.startsWith("video")) {
    const d = list.find((x) => x.id === refreshing);
    return (
      <div className="space-y-3 p-6">
        {d && (
          <div className="rounded-xl border border-[#E5A952] p-3">
            <div className="text-[0.96rem]">Session cookies restored. Fresh signed link found for <b>{d.name}</b>.</div>
            <Btn kind="primary" data-autofocus className="mt-2" onClick={() => { patch(d.id, { status: "active", resumedAt: done(d), url: `https://cdn.files.example/r/8842?sig=${Math.random().toString(16).slice(2, 8)}` }); browser.set({ refreshing: 0 }); toast("Link refreshed — resumed from exact byte offset"); navigate("start"); }}>Use fresh link & resume</Btn>
          </div>
        )}
        <Ad />
        <div className="relative h-44 overflow-hidden rounded-xl bg-black">
          <img src={artUrl("expedition-open-water", 0, 960, 420)} alt="Expedition: Open Water" className="h-full w-full object-cover opacity-85" />
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent" />
          <span className="mono absolute right-3 bottom-2 text-[0.79rem] text-white/75">4K HDR · OFFLINE PREVIEW</span>
        </div>
        <div className="text-[1.29rem] font-bold">Expedition: Open Water</div>
      </div>
    );
  }
  if (url.startsWith("files"))
    return (
      <div className="space-y-2 p-6">
        <div className="text-[1.43rem] font-bold">File mirror</div>
        <Ad />
        {([["StreamPlayer_universal.apk", 86e6], ["Wallpapers_4K.zip", 240e6], ["Field_Recording.flac", 74e6], ["User_Manual.pdf", 3e6]] as const).map(([n, s]) => (
          <button key={n} className="f-row flex w-full justify-between rounded-xl border border-white/10 px-4 py-2 text-start text-[0.96rem]" onClick={() => enqueue(n, s, "files.example")}>
            <span>{n}</span>
            <span className="mono">{fmtSize(s)} ⬇</span>
          </button>
        ))}
      </div>
    );
  if (url.startsWith("news"))
    return (
      <div className="space-y-3 p-6">
        <Ad />
        <div className="text-[1.43rem] font-bold">Local headlines</div>
        <p className="text-[1rem] text-white/70">Community library extends weekend hours. Volunteers restore the old cinema marquee.</p>
        <Ad />
        {link("start", "← Back to start page")}
      </div>
    );
  const fullUrl = normalizeUrl(url);
  const native = isNativeApk() && Boolean(window.OmniVaultNative?.openBrowser);
  return (
    <div className="mx-auto max-w-xl p-10 text-center">
      <Globe size={40} className="mx-auto mb-3 text-accent" />
      <Ltr className="mono block truncate text-[0.96rem] font-semibold">{fullUrl || url}</Ltr>
      <div className="mt-2.5 text-[0.93rem] leading-relaxed text-white/65">
        {native
          ? "Launched in OmniVault’s embedded Android TV WebView browser with D-pad cursor, ad-blocker, and download handoff."
          : "Opened in browser window — full embedded D-Pad WebView runs natively on the OmniVault APK."}
      </div>
      <div className="mt-5 flex flex-wrap justify-center gap-2.5">
        <Btn kind="primary" data-autofocus onClick={() => openLiveBrowser(fullUrl)}>
          <ExternalLink size={14} /> Open again
        </Btn>
        <Btn onClick={() => navigate("start")}>
          <Home size={14} /> Back to start page
        </Btn>
      </div>
    </div>
  );
}

function Browser() {
  const b = browser.use();
  const o = opts.use();
  const tab = b.tabs[b.active] ?? b.tabs[0];
  const [addr, setAddr] = useState("");
  const [cursor, setCursor] = useState(false);
  const [pos, setPos] = useState({ x: 300, y: 150 });
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => setAddr(tab.url === "start" ? "" : tab.url), [tab.url, b.active]);
  const key = (e: React.KeyboardEvent) => {
    if (!cursor || e.target !== area.current) return;
    const step = e.repeat ? 40 : 22;
    const el = area.current!;
    const move: Record<string, [number, number]> = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] };
    if (move[e.key]) {
      e.preventDefault();
      const scroller = el.querySelector("[data-scroll]")!;
      const ny = pos.y + move[e.key][1];
      if (ny > el.clientHeight - 8 || ny < 8) scroller.scrollTop += move[e.key][1] * 2;
      setPos({ x: Math.max(4, Math.min(el.clientWidth - 8, pos.x + move[e.key][0])), y: Math.max(4, Math.min(el.clientHeight - 8, ny)) });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const k = r.width / el.offsetWidth;
      const hit = document.elementFromPoint(r.left + pos.x * k, r.top + pos.y * k)?.closest("button");
      if (hit && el.contains(hit)) (hit as HTMLButtonElement).click();
    } else if (e.key === "Escape" || e.key === "Backspace") {
      e.preventDefault();
      setCursor(false);
    }
  };
  return (
    <div className="card flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-1.5 border-b border-line px-2 py-1.5">
        {b.tabs.map((t, i) => (
          <button key={i} className={`f-row flex max-w-44 items-center gap-1.5 rounded-lg px-3 py-1 text-[0.86rem] ${i === b.active ? "bg-fill" : "text-muted"}`} onClick={() => browser.set({ active: i })}>
            {t.incog && <VenetianMask size={12} />}
            <span className="truncate">{t.url === "start" ? "Start" : t.url}</span>
          </button>
        ))}
        <Btn sm aria-label="New tab" onClick={() => browser.set((s) => ({ tabs: [...s.tabs, { url: "start", incog: false }], active: s.tabs.length }))}><Plus size={13} /></Btn>
        <Btn sm onClick={() => browser.set((s) => ({ tabs: [...s.tabs, { url: "start", incog: true }], active: s.tabs.length }))}><VenetianMask size={13} /> Incognito</Btn>
        {b.tabs.length > 1 && <Btn sm aria-label="Close tab" onClick={() => browser.set((s) => ({ tabs: s.tabs.filter((_, i) => i !== s.active), active: Math.max(0, s.active - 1) }))}><X size={13} /></Btn>}
      </div>
      <div className="flex items-center gap-2 px-2 py-1.5">
        <Btn sm aria-label="Start page" onClick={() => navigate("start")}><Home size={13} /></Btn>
        <input className="input mono flex-1 !py-1 !text-[0.89rem]" dir="ltr" placeholder={tab.incog ? "Incognito — nothing is saved" : "Enter address (e.g. duckduckgo.com)"} value={addr} onChange={(e) => setAddr(e.target.value)} onKeyDown={(e) => e.key === "Enter" && navigate(addr.trim() || "start")} />
        <Btn
          sm
          kind="primary"
          onClick={() => {
            const target = addr.trim() || (tab.url !== "start" ? tab.url : "https://duckduckgo.com");
            navigate(isExternalUrl(target) ? target : "https://duckduckgo.com");
          }}
        >
          <ExternalLink size={13} /> Open Live Browser
        </Btn>
        <Btn sm on={cursor} onClick={() => { setCursor(!cursor); if (!cursor) setTimeout(() => area.current?.focus(), 30); }}><MousePointer2 size={13} /> Cursor</Btn>
        <Btn sm on={o.adblock} onClick={() => opts.set({ adblock: !o.adblock })}>{o.adblock ? <Shield size={13} /> : <ShieldOff size={13} />} {b.blocked} blocked</Btn>
        <Btn sm onClick={() => { const u = ["Fire TV (Silk)", "Chrome Desktop 131", "iPhone Safari 18"]; opts.set({ ua: u[(u.indexOf(o.ua) + 1) % u.length] }); }}>UA: {o.ua.split(" ")[0]}</Btn>
      </div>
      <div ref={area} data-focus data-native-enter={cursor || undefined} tabIndex={0} onKeyDown={key} onClick={(e) => e.target === area.current && setCursor(true)} aria-label="Web page" className="relative min-h-0 flex-1 overflow-hidden bg-[#101116] text-white focus:ring-2 focus:ring-ring focus:ring-inset">
        <div data-scroll className="h-full overflow-auto">
          <Page url={tab.url} />
        </div>
        {tab.url.startsWith("video") && <Sniffer />}
        {cursor && (
          <>
            <MousePointer2 size={26} fill="#fff" color="#000" className="pointer-events-none absolute z-10 drop-shadow-lg" style={{ left: pos.x - 4, top: pos.y - 3 }} />
            <div className="pointer-events-none absolute start-3 bottom-3 rounded-full bg-black/80 px-3 py-1 text-[0.79rem]">Cursor mode · arrows move · OK click · Back exit</div>
          </>
        )}
      </div>
    </div>
  );
}

function DlSettings() {
  const o = opts.use();
  return (
    <div className="card min-h-0 flex-1 overflow-auto p-5">
      <Seg value={o.advanced ? "adv" : "simple"} options={[["simple", "Simple"], ["adv", "Advanced"]]} onChange={(v) => opts.set({ advanced: v === "adv" })} />
      <div className="mt-3 max-w-2xl space-y-1">
        <Toggle label="Auto-categorized save folders" desc="Video → Movies · Audio → Music · Docs → Documents" on={o.categorize} onChange={(v) => opts.set({ categorize: v })} />
        <Toggle label="Wi-Fi only" desc="Pause on metered connections" on={o.wifiOnly} onChange={(v) => opts.set({ wifiOnly: v })} />
        {o.advanced && (
          <div className="space-y-4 px-3 pt-3">
            <label className="flex items-center gap-4 text-[0.96rem]">
              <span className="w-44">Parallel segments</span>
              <input type="range" min={1} max={32} value={o.segments} onChange={(e) => opts.set({ segments: +e.target.value })} className="flex-1" />
              <span className="mono w-10">{o.segments}</span>
            </label>
            <Seg label="Bandwidth throttle" value={o.throttle} options={[[0, "Unlimited"], [2, "2 MB/s"], [8, "8 MB/s"], [25, "25 MB/s"]]} onChange={(v) => opts.set({ throttle: v })} />
            <Seg label="Scheduler window" value={o.window} options={["Any time", "01:00–07:00"] as const} onChange={(v) => opts.set({ window: v })} />
            <Seg label="Simulated network" value={o.network} options={["Wi-Fi", "Metered hotspot"] as const} onChange={(v) => opts.set({ network: v })} />
            <Seg label="User-Agent" value={o.ua} options={["Fire TV (Silk)", "Chrome Desktop 131", "iPhone Safari 18"]} onChange={(v) => opts.set({ ua: v })} />
          </div>
        )}
      </div>
    </div>
  );
}

export default function Downloader() {
  const { params, nonce, tab } = ui.use();
  const isActive = tab === "Downloader";
  const { list, selected } = engine.use();
  const [view, setView] = useState<"dl" | "browser" | "set">("dl");
  const [menuDl, setMenuDl] = useState<DL | null>(null);
  useEffect(() => {
    if (params.view) setView(params.view as "browser");
  }, [nonce, params.view]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const prev = window.__onNativeDownload;
    window.__onNativeDownload = (name, size, dlUrl) => {
      recordCompletedDownload(name, size, dlUrl);
      prev?.(name, size, dlUrl);
    };
    const onSendToTv = (ev: Event) => {
      const d = (ev as CustomEvent<{ url?: string; resolvedType?: string; title?: string }>).detail;
      if (!d?.url || d.resolvedType === "video") return;
      // On native Android, MainActivity downloads the real file and fires __onNativeDownload on completion.
      if (isNativeApk()) return;
      let host = "send-to-tv";
      try { host = new URL(d.url).host || host; } catch { /* ignore */ }
      enqueue(d.title || "sent-file", 12e6, host, [d.url], undefined, d.resolvedType === "apk");
    };
    window.addEventListener("omnivault-send-to-tv", onSendToTv);
    return () => {
      window.__onNativeDownload = prev;
      window.removeEventListener("omnivault-send-to-tv", onSendToTv);
    };
  }, []);
  const currentDl = list.find((x) => x.id === selected) ?? list[0];
  useRemote(
    "menu",
    () => {
      if (!overlayOpen() && view === "dl" && currentDl) setMenuDl(currentDl);
    },
    isActive,
  );
  const refreshDl = (d: DL) => {
    browser.set({ refreshing: d.id });
    navigate("video.example/expedition");
    setView("browser");
  };
  const cycleFolder = (d: DL) => {
    const f = ["downloads", "movies", "music", "docs", "usb"];
    const next = f[(f.indexOf(d.folder) + 1) % f.length];
    patch(d.id, { folder: next });
    toast(`Save folder → ${get(next)?.name}`);
  };
  return (
    <div className="flex h-full flex-col gap-3 pt-4">
      <Seg value={view} options={[["dl", "Downloads"], ["browser", "Privacy Browser"], ["set", "Download Settings"]]} onChange={setView} />
      {view === "dl" && (
        <>
          <ShortcodeBar onBrowse={(u) => { navigate(u); setView("browser"); }} />
          <DownloadList onRefresh={refreshDl} />
        </>
      )}
      {view === "browser" && <Browser />}
      {view === "set" && <DlSettings />}
      {menuDl && (
        <ActionMenu
          title={menuDl.name}
          onClose={() => setMenuDl(null)}
          items={[
            menuDl.status === "active"
              ? { label: "Pause", icon: <Pause size={16} />, run: () => patch(menuDl.id, { status: "paused", speed: 0 }) }
              : {
                  label: "Resume",
                  icon: <Play size={16} />,
                  disabled: menuDl.status === "done" || menuDl.status === "expired",
                  run: () => (blocked() ? toast("Blocked by Wi-Fi only / time window") : patch(menuDl.id, { status: "active" })),
                },
            { label: "Refresh Expired Link", icon: <RefreshCw size={16} />, disabled: menuDl.status !== "expired", run: () => refreshDl(menuDl) },
            { label: "Change Save Folder", icon: <ArrowRight size={16} />, disabled: menuDl.status === "done", run: () => cycleFolder(menuDl) },
            { label: "Install APK", icon: <PackagePlus size={16} />, disabled: !(menuDl.status === "done" && menuDl.name.endsWith(".apk")), run: () => installApk(menuDl.name, menuDl.size, menuDl.fileId) },
            { label: "Remove", icon: <Trash2 size={16} />, run: () => engine.set((s) => ({ list: s.list.filter((x) => x.id !== menuDl.id) })) },
          ]}
        />
      )}
    </div>
  );
}
