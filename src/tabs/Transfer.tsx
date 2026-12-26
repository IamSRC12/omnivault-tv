import { useEffect, useRef, useState } from "react";
import { Bluetooth, Check, Cloud, Copy, ExternalLink, FolderOpen, Globe, HardDriveDownload, Lock, LogOut, Network, PackagePlus, Plus, Radio, RefreshCw, Send, Server, Trash2, Upload, Wifi, WifiOff } from "lucide-react";
import { Bar, Btn, Ltr, Modal, PinPad, QR, Seg, Toggle } from "@/components/ui";
import { createStore, go, toast, ui } from "@/lib/store";
import { add, children, ensureCloudMount, get, ingestFiles, removeCloudMount, uniqueName, vfsStore } from "@/lib/vfs";
import {
  clearOAuthToken,
  cloudStore,
  connectWebDav,
  getOAuthClientId,
  getOAuthClientSource,
  getOAuthRedirectUri,
  getOAuthToken,
  isNativeCloudEnv,
  OAUTH_META,
  OAUTH_PROVIDERS,
  openOAuthPopup,
  removeWebDav,
  setOAuthClientId,
  type OAuthProvider,
} from "@/lib/cloud";
import { fmtSize, sha256hex, synthBytes } from "@/lib/util";
import { installApk } from "./Apps";

const getNativeBridge = () => (typeof window !== "undefined" ? window.OmniVaultNative : undefined);
const isNativeEnv = () => isNativeCloudEnv();
const getLanIp = (): string => {
  const ip = getNativeBridge()?.getDeviceIp?.();
  if (ip && ip !== "0.0.0.0") return ip;
  return "127.0.0.1";
};

const xfer = createStore({
  state: "idle" as "idle" | "discovering" | "live" | "hiccup" | "done",
  tier: 0,
  chunk: 0,
  hiccups: 0,
  savePath: "downloads",
  file: { name: "StreamPlayer_universal.apk", size: 86e6 },
  savedId: "",
  server: false,
  serverUrl: "",
  pin: "4821",
  idle: 300,
  autoStop: 300,
  p2p: false,
  ftp: false,
  bt: false,
});

let loop: number | null = null;
let ticks = 0;
function startReceive() {
  xfer.set({ state: "discovering", tier: 0, chunk: 0, hiccups: 0, savedId: "" });
  ticks = 0;
  if (loop) clearInterval(loop);
  loop = window.setInterval(() => {
    const s = xfer.get();
    ticks++;
    if (s.state === "discovering") {
      if (ticks % 7 === 0) {
        if (s.tier >= 1) xfer.set({ state: "live" });
        else xfer.set({ tier: s.tier + 1 });
      }
    } else if (s.state === "live") {
      if (s.chunk >= 100) {
        clearInterval(loop!);
        const id = add(s.savePath, { name: uniqueName(s.savePath, s.file.name), size: s.file.size });
        xfer.set({ state: "done", savedId: id });
        toast(`${s.file.name} received · SHA-256 verified`);
      } else xfer.set({ chunk: s.chunk + 1 });
    } else if (s.state === "hiccup" && ticks >= 11) {
      xfer.set({ state: "live" });
      toast(`Auto-resumed from chunk ${s.chunk}/100 (SHA-256 verified)`);
    }
  }, 140);
}
function triggerHiccup() {
  const s = xfer.get();
  if (s.state !== "live") return;
  ticks = 0;
  xfer.set({ state: "hiccup", hiccups: s.hiccups + 1 });
  toast(`Wi-Fi hiccup simulated — holding offset at chunk ${s.chunk}/100`);
}
const genPin = () => String(1000 + Math.floor(Math.random() * 9000));
const stopReceive = () => {
  if (loop) clearInterval(loop);
  xfer.set({ state: "idle", chunk: 0 });
};

setInterval(() => {
  const s = xfer.get();
  if (!s.server) return;
  if (s.idle <= 1) {
    getNativeBridge()?.stopWebConnect?.();
    xfer.set({ server: false, serverUrl: "" });
    toast("Web Connect stopped after being idle");
  } else xfer.set({ idle: s.idle - 1 });
}, 1000);

function TransferCard() {
  const s = xfer.use();
  const native = isNativeEnv();
  const displayIp = native ? getLanIp() : "127.0.0.1";
  const digest = sha256hex(synthBytes(s.file.name + s.chunk, "c", 64)).slice(0, 16);
  if (s.state === "idle")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-between gap-5">
        <div className="space-y-2 text-[0.93rem] text-ink2">
          {["mDNS / NSD discovery", "UDP broadcast fallback (Android 15+ safe)", "Manual IP:Port or QR code"].map((t, i) => (
            <div key={t} className="flex items-center gap-2.5">
              <span className="mono flex h-5 w-5 items-center justify-center rounded-full bg-fill text-[0.79rem]">{i + 1}</span>
              {t}
            </div>
          ))}
          <Ltr className="mono block pt-2 text-[1.43rem] font-bold text-ink">
            {native ? `${displayIp}:53317` : "Preview mode (laptop)"}
          </Ltr>
          {!native && (
            <div className="text-[0.8rem] text-muted">Install the Android TV / Fire TV APK for live LAN discovery.</div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <span className="text-[0.86rem] text-muted">Save to</span>
            <Btn sm onClick={() => { const o = ["downloads", "movies", "usb"]; xfer.set({ savePath: o[(o.indexOf(s.savePath) + 1) % o.length] }); }}>
              <FolderOpen size={13} /> {get(s.savePath)?.name}
            </Btn>
          </div>
        </div>
        <div className="text-center">
          <QR value={`omnivault://${displayIp}:53317?n=LivingRoomTV`} size={132} />
          <div className="mt-1.5 text-[0.82rem] text-muted">{native ? "Scan to pair" : "Demo pair QR"}</div>
        </div>
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end" role="status">
      {s.state === "discovering" ? (
        <div className="space-y-2.5">
          {["Listening on mDNS _omnivault._tcp…", "UDP broadcast to 192.168.1.255…", "Manual IP / QR"].map((t, i) => (
            <div key={t} className={`flex items-center gap-3 text-[1rem] ${i > s.tier ? "text-muted" : ""}`}>
              <Radio size={15} className={i === s.tier ? "animate-pulse text-accent" : ""} />
              {t}
              {i < s.tier && <span className="text-[0.86rem] text-muted">no reply</span>}
            </div>
          ))}
        </div>
      ) : (
        <div>
          <div className="flex items-baseline justify-between">
            <Ltr className="truncate text-[1.21rem] font-bold">{s.file.name}</Ltr>
            <span className="mono text-[1.57rem] font-bold text-accent">{s.chunk}%</span>
          </div>
          <div className="mt-0.5 text-[0.89rem] text-ink2">
            From Pixel 9 via {s.tier ? "UDP broadcast" : "mDNS"} · {fmtSize((s.file.size * s.chunk) / 100)} / {fmtSize(s.file.size)}
          </div>
          <Bar height={8} className="my-3" segments={[{ pct: s.chunk }]} />
          <div className="flex flex-wrap items-center gap-2 text-[0.82rem]">
            <span className={`inline-flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 ${s.state === "live" || s.state === "hiccup" ? "text-ink" : "text-muted"}`}>
              <span className={`h-2 w-2 rounded-full bg-accent ${s.state === "live" || s.state === "hiccup" ? "animate-pulse" : "opacity-40"}`} />
              Foreground Service
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 ${s.state === "live" || s.state === "hiccup" ? "text-ink" : "text-muted"}`}>
              <span className={`h-2 w-2 rounded-full bg-emerald-400 ${s.state === "live" || s.state === "hiccup" ? "animate-pulse" : "opacity-40"}`} />
              WakeLock {s.state === "done" ? "released" : "active"}
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 ${s.state === "live" || s.state === "hiccup" ? "text-ink" : "text-muted"}`}>
              <span className={`h-2 w-2 rounded-full bg-amber-300 ${s.state === "live" || s.state === "hiccup" ? "animate-pulse" : "opacity-40"}`} />
              WifiLock {s.state === "done" ? "released" : "HIGH_PERF"}
            </span>
            <span className="mono text-muted">chunk {s.chunk}/100 · {digest}…</span>
          </div>
          <div className={`mt-2 flex items-center gap-2 text-[0.93rem] ${s.state === "hiccup" ? "text-accent" : "text-muted"}`}>
            {s.state === "hiccup" ? <><WifiOff size={14} /> Wi-Fi hiccup — reconnecting (1.5s), resuming from SHA-256 offset chunk {s.chunk}</> : s.state === "done" ? "✓ All chunks verified" : s.hiccups ? `↻ Auto-resumed (${s.hiccups}×), no bytes re-sent` : "Screen-off safe transfer"}
          </div>
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {s.state === "done" ? (
          <>
            {s.file.name.endsWith(".apk") && <Btn autoFocus kind="primary" onClick={() => installApk(s.file.name, s.file.size, s.savedId)}><PackagePlus size={15} /> Install APK</Btn>}
            <Btn onClick={() => go("Files", { dir: s.savePath })}>Show file</Btn>
            <Btn onClick={stopReceive}>Done</Btn>
          </>
        ) : (
          <>
            {s.state === "live" && (
              <Btn sm onClick={triggerHiccup}>
                <WifiOff size={14} /> Simulate Wi-Fi Hiccup
              </Btn>
            )}
            <Btn onClick={stopReceive}>Cancel</Btn>
          </>
        )}
      </div>
    </div>
  );
}

function SendPanel({ onClose }: { onClose: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [pct, setPct] = useState(-1);
  const list = children("downloads").filter((c) => !c.dir);
  useEffect(() => {
    if (pct < 0 || pct >= 100) return;
    const t = setTimeout(() => setPct(pct + 3), 100);
    return () => clearTimeout(t);
  }, [pct]);
  return (
    <Modal title="Send from this TV" sub="Choose files, then a nearby device" onClose={onClose} width={720}>
      <div className="grid grid-cols-[1.3fr_1fr] gap-4">
        <div className="max-h-64 overflow-auto">
          {list.map((f) => (
            <button key={f.id} role="checkbox" aria-checked={picked.includes(f.id)} className={`f-row flex w-full gap-2 rounded-lg px-3 py-1.5 text-start text-[0.93rem] ${picked.includes(f.id) ? "bg-fill text-accent" : ""}`} onClick={() => setPicked(picked.includes(f.id) ? picked.filter((x) => x !== f.id) : [...picked, f.id])}>
              <span>{picked.includes(f.id) ? "✓" : "○"}</span>
              <Ltr className="min-w-0 flex-1 truncate">{f.name}</Ltr>
              <span className="mono text-[0.79rem]">{fmtSize(f.size)}</span>
            </button>
          ))}
        </div>
        <div className="space-y-2">
          {["Pixel 9", "MacBook Air", "Bedroom Fire TV"].map((d) => (
            <Btn key={d} className="w-full" disabled={!picked.length} onClick={() => setPct(0)}>{d}</Btn>
          ))}
          {pct >= 0 && (
            <>
              <Bar segments={[{ pct: Math.min(100, pct) }]} />
              <div className="mono text-[0.86rem] text-ink2">{pct >= 100 ? "✓ Delivered & verified" : `${Math.min(100, pct)}% · 42 MB/s`}</div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

function WebConnect() {
  const s = xfer.use();
  const [auth, setAuth] = useState(false);
  const [err, setErr] = useState("");
  const [up, setUp] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nativeBridge = getNativeBridge();
  const hasRealServer = Boolean(nativeBridge?.startWebConnect);
  const previewUrl = "http://127.0.0.1:4173";
  const realUrl = s.serverUrl || `http://${getLanIp()}:8080`;
  const url = hasRealServer ? realUrl : previewUrl;

  useEffect(() => {
    window.__onNativeUpload = (name: string, size: number, path?: string) => {
      add("downloads", {
        name: uniqueName("downloads", name),
        size: size || 0,
        mtime: Date.now(),
        note: path ? `Received via Web Connect (${path})` : "Received via Web Connect",
      });
      setUp((u) => [`${name} · ${fmtSize(size || 0)} (phone)`, ...u]);
      xfer.set({ idle: xfer.get().autoStop });
      toast(`Received ${name} in Download`);
    };
    return () => {
      delete window.__onNativeUpload;
    };
  }, []);

  const toggleServer = (on: boolean) => {
    const newPin = genPin();
    if (on) {
      let startedUrl = "";
      if (nativeBridge?.startWebConnect) {
        try {
          const ret = nativeBridge.startWebConnect(newPin, 8080, s.autoStop);
          startedUrl = ret && /^https?:\/\//i.test(ret) ? ret : `http://${getLanIp()}:8080`;
          toast(`Web Connect live at ${startedUrl}`);
        } catch (e) {
          toast(`Could not start Web Connect: ${e instanceof Error ? e.message : String(e)}`);
          return;
        }
      }
      xfer.set({ server: true, serverUrl: startedUrl, idle: s.autoStop, pin: newPin });
      setAuth(false);
      setUp([]);
    } else {
      nativeBridge?.stopWebConnect?.();
      xfer.set({ server: false, serverUrl: "" });
      setAuth(false);
    }
  };

  const regeneratePin = () => {
    const p = genPin();
    if (hasRealServer && s.server && nativeBridge?.startWebConnect) {
      try {
        const ret = nativeBridge.startWebConnect(p, 8080, s.autoStop);
        if (ret && /^https?:\/\//i.test(ret)) xfer.set({ serverUrl: ret });
      } catch {
        /* ignore */
      }
    }
    xfer.set({ pin: p, idle: s.autoStop });
    setAuth(false);
    setErr("");
    toast(`New Web Connect PIN: ${p}`);
  };

  const receive = (files: FileList | File[]) => {
    const list = Array.from(files);
    ingestFiles(list, "downloads");
    setUp((u) => [...list.map((f) => `${f.name} · ${fmtSize(f.size)}`), ...u]);
    xfer.set({ idle: s.autoStop });
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.15fr] gap-5">
      <div className="card flex flex-col p-6">
        <Toggle
          label="Local HTTP server"
          desc={hasRealServer ? "Embedded LAN server on port 8080 — scan from your phone" : "Live preview mode (laptop) — real LAN server runs inside the APK"}
          on={s.server}
          onChange={toggleServer}
        />
        {s.server ? (
          <div className="mt-4 flex flex-1 items-center gap-6">
            <QR value={`${url}/?pin=${s.pin}`} size={168} />
            <div className="min-w-0">
              {hasRealServer ? (
                <>
                  <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[0.75rem] font-semibold text-emerald-300">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" /> Live LAN Server
                  </div>
                  <Ltr className="mono block truncate text-[1.35rem] font-bold">{url}</Ltr>
                </>
              ) : (
                <>
                  <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[0.75rem] font-semibold text-accent">
                    Live preview mode (laptop)
                  </div>
                  <Ltr className="mono block truncate text-[1.1rem] font-bold text-ink">{previewUrl}</Ltr>
                  <div className="mt-1 text-[0.8rem] leading-snug text-muted">
                    Browser mode cannot bind a raw LAN socket. The real LAN HTTP server (<span className="mono">:8080</span>) starts automatically inside the OmniVault APK on Fire TV / Android TV.
                  </div>
                </>
              )}
              <div className="mt-3 flex items-center gap-2 text-[0.86rem] text-muted">
                <span>Session PIN</span>
                <Btn sm onClick={regeneratePin}>
                  <RefreshCw size={12} /> Regenerate PIN
                </Btn>
              </div>
              <div className="mono text-[3rem] leading-none font-bold tracking-[0.18em] text-accent" dir="ltr">{s.pin}</div>
              <div className="mono mt-2.5 text-[0.84rem] text-ink2">Idle auto-stop in {Math.floor(s.idle / 60)}:{String(s.idle % 60).padStart(2, "0")}</div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-[0.94rem] text-muted">
            <div>Server is off. Nothing is listening on the network.</div>
            {!hasRealServer && (
              <div className="text-[0.82rem]">Turn on to test the interactive phone upload flow right here in laptop preview mode.</div>
            )}
          </div>
        )}
        <Seg label="Idle auto-stop" value={s.autoStop} options={[[300, "5m"], [900, "15m"], [1800, "30m"]]} onChange={(v) => xfer.set({ autoStop: v, idle: v })} />
      </div>
      <div className="card flex min-h-0 flex-col overflow-hidden" dir="ltr">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[0.86rem] text-muted">
          <Globe size={13} /> <span className="mono">{hasRealServer ? url : previewUrl}</span>
          <span className="ms-auto">{hasRealServer ? "Phone upload preview" : "Live preview mode (laptop)"}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-4">
          {!s.server ? (
            <div className="text-center text-muted">
              <div>Server is stopped</div>
              <div className="mt-1 text-[0.82rem]">Toggle “Local HTTP server” on the left to {hasRealServer ? "listen on port 8080" : "try the local dropzone"}.</div>
            </div>
          ) : !auth ? (
            <>
              <div className="mb-2 text-[1rem] font-bold">Enter the PIN shown on {hasRealServer ? "your TV" : "the left"}</div>
              <div className="origin-top scale-[.82] -mb-12">
                <PinPad auto={false} error={err} onSubmit={(p) => { if (p === xfer.get().pin) { setAuth(true); setErr(""); } else setErr("Incorrect PIN"); }} />
              </div>
            </>
          ) : (
            <>
              <button
                onClick={() => input.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(true); }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); receive(e.dataTransfer.files); }}
                className={`f-row flex w-full flex-1 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed ${over ? "border-accent" : "border-line"}`}
              >
                <Upload size={32} />
                <span className="text-[1.07rem] font-bold">Drop files here to import into Download</span>
                <span className="text-[0.86rem] text-muted">{hasRealServer ? "or scan the QR on your phone to upload over Wi-Fi" : "or click to browse local files"}</span>
              </button>
              <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && receive(e.target.files)} />
              <div className="mt-2 max-h-20 w-full overflow-auto">
                {up.map((u, i) => <div key={i} className="mono text-[0.86rem] text-ink2">✓ {u}</div>)}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

interface Conn { id: string; name: string; proto: string; host: string; fp?: string }
const DEMO_CLOUDS = ["Box", "MEGA", "pCloud", "Yandex"] as const;

const conns = createStore<{ list: Conn[] }>({
  list: [
    { id: "NAS-Living (SMB3)", name: "NAS-Living", proto: "SMB v3", host: "192.168.1.10" },
    { id: "Office-PC (SFTP)", name: "Office-PC", proto: "SFTP", host: "192.168.1.31:22" },
    { id: "Router (DLNA)", name: "Router", proto: "DLNA / UPnP", host: "192.168.1.1" },
  ],
});

function openRemote(root: "lan" | "cloud", name: string) {
  const n = children(root).find((c) => c.name === name);
  go("Files", { dir: n?.id ?? root });
}

function WebDavModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("My Nextcloud");
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [rememberPw, setRememberPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      const { conn, entries } = await connectWebDav({
        name,
        url,
        username,
        password,
        persistPassword: rememberPw,
      });
      const mountId = ensureCloudMount({
        cloudProvider: "webdav",
        cloudId: conn.id,
        name: `${conn.name} (WebDAV)`,
        rootPath: conn.url,
        rootHref: conn.url,
        entries,
      });
      toast(`Connected to ${conn.name} · ${entries.length} item${entries.length === 1 ? "" : "s"}`);
      onClose();
      go("Files", { dir: mountId });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Connect WebDAV / Nextcloud / ownCloud"
      sub="Real HTTP PROPFIND — zero API keys required"
      onClose={onClose}
      width={600}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="solid" disabled={busy || !url.trim()} onClick={() => void submit()}>
            {busy ? <RefreshCw size={14} className="animate-spin" /> : <Cloud size={14} />}
            {busy ? "Connecting…" : "Connect & browse"}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-muted">Display name</span>
            <input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="Home Nextcloud" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-muted">Username</span>
            <input className="input w-full" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="user" autoComplete="username" />
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">WebDAV Server URL</span>
          <input
            className="input mono w-full"
            dir="ltr"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://cloud.example.com/remote.php/dav/files/user/"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">Password / App password</span>
          <input
            className="input w-full"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="App password recommended"
            autoComplete="current-password"
          />
        </label>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-fill/50 px-3 py-2 text-[0.82rem] text-ink2">
          <input
            type="checkbox"
            className="mt-0.5 accent-amber-400"
            checked={rememberPw}
            onChange={(e) => setRememberPw(e.target.checked)}
          />
          <span>
            Remember password in browser storage on this device. Leave unchecked to keep the password in session memory only.
          </span>
        </label>
        {err && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[0.84rem] text-accent">
            {err}
          </div>
        )}
      </div>
    </Modal>
  );
}

function OAuthModal({ provider, onClose }: { provider: OAuthProvider; onClose: () => void }) {
  const meta = OAUTH_META[provider];
  const native = isNativeEnv();
  const [clientId, setClientId] = useState(() => getOAuthClientId(provider));
  const [copied, setCopied] = useState(false);
  const [launchState, setLaunchState] = useState<null | { mode: "popup" | "native"; url: string; blocked?: boolean }>(null);
  const [err, setErr] = useState("");
  const redirectUri = getOAuthRedirectUri(provider);
  const source = getOAuthClientSource(provider);

  const saveId = () => {
    setOAuthClientId(provider, clientId);
    toast(`Saved ${meta.label} Client ID locally`);
  };

  const signIn = () => {
    const trimmed = clientId.trim();
    if (!trimmed) {
      setErr(`Paste your ${meta.label} OAuth Client ID first.`);
      return;
    }
    setErr("");
    setOAuthClientId(provider, trimmed);
    try {
      const res = openOAuthPopup(provider, trimmed);
      setLaunchState(res);
      if (res.mode === "popup" && res.blocked) {
        setErr("Browser blocked the popup window. Allow popups for this site and click Sign in again.");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const copyUri = () => {
    void navigator.clipboard?.writeText(redirectUri).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <Modal
      title={`${clientId.trim() ? "Sign in to" : "Setup"} ${meta.label}`}
      sub="Bring your own OAuth 2.0 Client ID — zero hardcoded secrets"
      onClose={onClose}
      width={620}
      footer={
        <>
          <Btn onClick={onClose}>Close</Btn>
          <Btn onClick={saveId} disabled={!clientId.trim()}>Save Client ID</Btn>
          <Btn kind="solid" disabled={!clientId.trim()} onClick={signIn}>
            <ExternalLink size={14} /> Sign in with {meta.shortLabel}
          </Btn>
        </>
      }
    >
      <div className="space-y-3 text-[0.88rem]">
        <div className="rounded-xl bg-fill/50 px-3.5 py-2.5 text-ink2">
          <div>{meta.setupHint}</div>
          <div className="mt-1.5 text-[0.8rem] text-muted">
            Env variable option: <span className="mono text-ink">{meta.envKey}</span> (source: <span className="mono text-ink">{source}</span>).
          </div>
        </div>

        <div>
          <span className="mb-1 block text-[0.8rem] text-muted">Authorized Redirect URI (copy into your OAuth app)</span>
          <div className="flex items-center gap-2">
            <input className="input mono min-w-0 flex-1 text-[0.8rem]" dir="ltr" readOnly value={redirectUri} />
            <Btn sm onClick={copyUri}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</Btn>
          </div>
        </div>

        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">{meta.label} OAuth Client ID</span>
          <input
            className="input mono w-full"
            dir="ltr"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Paste your OAuth Client ID (stored in localStorage)"
          />
        </label>

        {launchState && launchState.mode === "popup" && !launchState.blocked && (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-emerald-200">
            <RefreshCw size={15} className="shrink-0 animate-spin" />
            <span>Waiting for sign-in inside the centered popup window… It will close automatically when approved.</span>
          </div>
        )}

        {launchState && launchState.mode === "native" && (
          <div className="flex items-center gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
            <QR value={launchState.url} size={110} />
            <div className="text-[0.84rem] text-ink2">
              <div className="font-semibold text-emerald-300">Loopback Sign-In Bridge Active</div>
              <div className="mt-1">
                Opened securely outside the WebView to avoid Google’s <span className="mono">disallowed_useragent</span> block. Complete sign-in in the browser or scan the QR code on your phone.
              </div>
            </div>
          </div>
        )}

        {native && !launchState && (
          <div className="text-[0.8rem] text-muted">
            On Android TV / Fire TV, OmniVault uses its local loopback callback bridge (<span className="mono">127.0.0.1:8080</span>) so OAuth never triggers WebView blocks.
          </div>
        )}

        {err && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[0.84rem] text-accent">
            {err}
          </div>
        )}

        <div className="text-[0.8rem] text-muted">
          Developer console:{" "}
          <button
            type="button"
            className="underline decoration-dotted hover:text-ink"
            onClick={() => {
              if (native && getNativeBridge()?.openBrowser) getNativeBridge()!.openBrowser(meta.docsUrl);
              else window.open(meta.docsUrl, "_blank", "noopener,noreferrer");
            }}
          >
            {meta.docsUrl}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function LanCloud() {
  const { list } = conns.use();
  const cs = cloudStore.use();
  vfsStore.use();
  const [addOpen, setAdd] = useState(false);
  const [proto, setProto] = useState("SMB v3");
  const [host, setHost] = useState("192.168.1.50");
  const [name, setName] = useState("Media-Box");
  const [tofu, setTofu] = useState(false);
  const [webdavOpen, setWebdavOpen] = useState(false);
  const [oauthOpen, setOauthOpen] = useState<OAuthProvider | null>(null);
  const fp = "SHA256:" + btoa(sha256hex(synthBytes(host, "k", 64)).slice(0, 32)).slice(0, 43);

  useEffect(() => {
    const onDone = () => setOauthOpen(null);
    window.addEventListener("omnivault-oauth-done", onDone);
    return () => window.removeEventListener("omnivault-oauth-done", onDone);
  }, []);

  const commit = () => {
    if (proto === "WebDAV") {
      setAdd(false);
      setWebdavOpen(true);
      return;
    }
    const id = `${name} (${proto})`;
    if (!children("lan").some((c) => c.name === id)) add("lan", { name: id, dir: true });
    conns.set((s) => ({ list: [...s.list.filter((c) => c.id !== id), { id, name, proto, host, fp: proto === "SFTP" ? fp : undefined }] }));
    setAdd(false);
    setTofu(false);
    toast(`Connected to ${name} (Demo)`);
  };

  const openOAuthDrive = (p: OAuthProvider) => {
    const label = OAUTH_META[p].label;
    const mountId = ensureCloudMount({
      cloudProvider: p,
      cloudId: `oauth:${p}`,
      name: `${label} (Live)`,
      rootPath: p === "dropbox" ? "" : "root",
    });
    go("Files", { dir: mountId });
  };

  const openWebDavMount = (id: string, displayName: string, url: string) => {
    const mountId = ensureCloudMount({
      cloudProvider: "webdav",
      cloudId: id,
      name: `${displayName} (WebDAV)`,
      rootPath: url,
      rootHref: url,
    });
    go("Files", { dir: mountId });
  };

  const signOutOAuth = (p: OAuthProvider) => {
    clearOAuthToken(p);
    removeCloudMount(`oauth:${p}`);
    toast(`Signed out of ${OAUTH_META[p].label}`);
  };

  const deleteWebDav = (id: string, displayName: string) => {
    removeWebDav(id);
    removeCloudMount(id);
    toast(`Removed ${displayName}`);
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-2 gap-5">
      <div className="card flex min-h-0 flex-col p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[1.21rem] font-bold"><Network size={18} /> LAN servers</div>
          <Btn sm data-autofocus onClick={() => setAdd(true)}><Plus size={13} /> Add</Btn>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {list.map((c) => (
            <button key={c.id} className="f-row flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start" onClick={() => openRemote("lan", c.id)}>
              <Server size={18} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[1rem] font-semibold">
                  <span>{c.name}</span>
                  <span className="rounded-full bg-fill px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-muted">Demo</span>
                </span>
                <Ltr className="mono block truncate text-[0.79rem] text-muted">{c.proto} · {c.host}{c.fp ? " · key pinned" : ""}</Ltr>
              </span>
              <span className="text-[0.86rem] text-muted">Open ›</span>
            </button>
          ))}
        </div>
      </div>

      <div className="card flex min-h-0 flex-col p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[1.21rem] font-bold"><Cloud size={18} /> Cloud Drives</div>
          <Btn sm kind="primary" onClick={() => setWebdavOpen(true)}><Plus size={13} /> Add WebDAV</Btn>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-auto">
          {/* Real WebDAV / Nextcloud / ownCloud mounts */}
          {cs.webdavs.map((w) => (
            <div key={w.id} className="flex items-center gap-1.5">
              <button className="f-row flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-start" onClick={() => openWebDavMount(w.id, w.name, w.url)}>
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[0.98rem] font-semibold">
                    <span className="truncate">{w.name}</span>
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-emerald-300">Live</span>
                  </span>
                  <Ltr className="mono block truncate text-[0.76rem] text-muted">WebDAV · {w.url}</Ltr>
                </span>
                <span className="text-[0.84rem] text-emerald-300">Open ›</span>
              </button>
              <Btn sm aria-label={`Remove ${w.name}`} onClick={() => deleteWebDav(w.id, w.name)}><Trash2 size={12} /></Btn>
            </div>
          ))}

          {/* Real BYO OAuth 2.0 Providers */}
          {OAUTH_PROVIDERS.map((p) => {
            const meta = OAUTH_META[p];
            const authed = Boolean(getOAuthToken(p));
            const configured = Boolean(getOAuthClientId(p));
            return (
              <div key={p} className="flex items-center gap-1.5">
                <button
                  className="f-row flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-start"
                  onClick={() => (authed ? openOAuthDrive(p) : setOauthOpen(p))}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${authed ? "bg-emerald-400" : "bg-muted"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[0.98rem] font-semibold">
                      <span>{meta.label}</span>
                      {authed ? (
                        <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-emerald-300">Live</span>
                      ) : (
                        <span className="rounded-full bg-fill px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-muted">
                          {configured ? "Ready" : "OAuth"}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[0.76rem] text-muted">
                      {authed ? "Authenticated — click to browse live files" : configured ? "Client ID configured — click to sign in" : "BYO OAuth Client ID (zero hardcoded secrets)"}
                    </span>
                  </span>
                  <span className="shrink-0 text-[0.84rem] text-muted">
                    {authed ? "Open ›" : configured ? "Sign in" : "Setup OAuth"}
                  </span>
                </button>
                {authed && (
                  <Btn sm aria-label={`Sign out ${meta.label}`} title="Sign out" onClick={() => signOutOAuth(p)}>
                    <LogOut size={12} />
                  </Btn>
                )}
              </div>
            );
          })}

          <div className="px-3 pt-2 text-[0.74rem] font-semibold uppercase tracking-wide text-muted">Sample Demo Folders</div>
          {DEMO_CLOUDS.map((p) => (
            <div key={p} className="flex items-center gap-2">
              <button
                className="f-row flex flex-1 items-center gap-3 rounded-xl px-3 py-1.5 text-start opacity-75"
                onClick={() => toast(`${p} is a demo placeholder — connect WebDAV/Nextcloud, Google Drive, OneDrive, or Dropbox above for live cloud access.`)}
              >
                <span className="h-2 w-2 rounded-full bg-muted" />
                <span className="flex items-center gap-2 text-[0.94rem] font-semibold">
                  <span>{p}</span>
                  <span className="rounded-full bg-fill px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-muted">Demo</span>
                </span>
                <span className="ms-auto text-[0.8rem] text-muted">Not connected</span>
              </button>
            </div>
          ))}
        </div>
      </div>

      {addOpen && !tofu && (
        <Modal
          title="New connection"
          onClose={() => setAdd(false)}
          width={620}
          footer={<Btn kind="solid" disabled={proto !== "WebDAV" && (!host || !name)} onClick={() => (proto === "SFTP" ? setTofu(true) : commit())}>{proto === "WebDAV" ? "Open WebDAV setup" : "Connect (Demo)"}</Btn>}
        >
          <Seg value={proto} options={["SMB v1", "SMB v2", "SMB v3", "FTP", "FTPS", "SFTP", "WebDAV", "DLNA"]} onChange={setProto} />
          {proto === "SMB v1" && <div className="mt-2 text-[0.86rem] text-accent">SMB v1 is insecure — use only for legacy routers.</div>}
          {proto === "WebDAV" ? (
            <div className="mt-3 text-[0.9rem] text-ink2">WebDAV / Nextcloud / ownCloud connects live using real HTTP PROPFIND. Click below to enter your server URL & credentials.</div>
          ) : (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <input className="input" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
              <input className="input mono" aria-label="Host" dir="ltr" value={host} onChange={(e) => setHost(e.target.value)} />
              <input className="input" aria-label="Username" placeholder="Username (optional)" />
              <input className="input" aria-label="Password" type="password" placeholder="Password" />
            </div>
          )}
        </Modal>
      )}
      {tofu && (
        <Modal title="Trust this host?" sub="First connection (trust on first use)" onClose={() => setTofu(false)} width={560} footer={<><Btn data-autofocus onClick={() => setTofu(false)}>Reject</Btn><Btn kind="solid" onClick={commit}><Lock size={14} /> Trust & connect</Btn></>}>
          <Ltr className="mono block text-[0.93rem]">{host}<br />ED25519 {fp}</Ltr>
          <div className="mt-3 text-[0.93rem] text-ink2">If this fingerprint ever changes, OmniVault blocks the connection.</div>
        </Modal>
      )}
      {webdavOpen && <WebDavModal onClose={() => setWebdavOpen(false)} />}
      {oauthOpen && <OAuthModal provider={oauthOpen} onClose={() => setOauthOpen(null)} />}
    </div>
  );
}

export default function Transfer() {
  const s = xfer.use();
  const { params, nonce } = ui.use();
  const [view, setView] = useState<"hub" | "web" | "lan">((params.view as "lan") ?? "hub");
  const [send, setSend] = useState(false);
  useEffect(() => {
    if (params.view) setView(params.view as "lan");
  }, [nonce]);
  const tile = "f-card card flex min-h-0 flex-col justify-between p-5 text-start";
  return (
    <div className="flex h-full flex-col gap-4 pt-5">
      <Seg value={view} options={[["hub", "Transfer Hub"], ["web", "Web Connect"], ["lan", "LAN & Cloud"]]} onChange={setView} />
      {view === "hub" && (
        <div className="grid min-h-0 flex-1 gap-5" style={{ gridTemplateColumns: "1.75fr 1fr" }}>
          <div className="card flex min-h-0 flex-col p-6">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-[1.64rem] font-bold">Send files to TV</div>
                <div className="text-[0.93rem] text-ink2">Zero internet · same Wi-Fi or hotspot</div>
              </div>
              <div className="flex gap-2">
                <Btn data-autofocus kind="solid" className="!px-6 !py-2.5" onClick={startReceive}><HardDriveDownload size={16} /> Receive</Btn>
                <Btn className="!px-6 !py-2.5" onClick={() => setSend(true)}><Send size={16} /> Send</Btn>
              </div>
            </div>
            <div className="mt-4 flex min-h-0 flex-1 flex-col"><TransferCard /></div>
          </div>
          <div className="grid min-h-0 grid-rows-[auto_1fr_auto] gap-5">
            <button className={tile} onClick={() => setView("web")}>
              <div className="flex items-center gap-3 text-[1.21rem] font-bold"><Globe size={20} /> Web Connect</div>
              <div className="mt-1 text-[0.89rem] text-ink2">
                {s.server
                  ? isNativeEnv()
                    ? `Live · ${s.serverUrl || `http://${getLanIp()}:8080`} · PIN ${s.pin}`
                    : `Preview mode (laptop) · PIN ${s.pin}`
                  : isNativeEnv()
                    ? "Browser upload · QR + 4-digit PIN"
                    : "Live preview mode (laptop) · QR + PIN"}
              </div>
            </button>
            <div className="card flex min-h-0 flex-col justify-center gap-1 p-3">
              <Toggle label="Wi-Fi P2P Direct" desc={s.p2p ? "Group DIRECT-ov-TV · pass 7Gk2-91xa" : "Offline, no router needed"} on={s.p2p} onChange={(v) => xfer.set({ p2p: v })} />
              <Toggle label="Built-in FTP server" desc={s.ftp ? (isNativeEnv() ? `ftp://${getLanIp()}:2121 · user: tv` : "Simulated in browser preview") : "Access TV storage from a PC"} on={s.ftp} onChange={(v) => xfer.set({ ftp: v })} />
              <Toggle label="Bluetooth / OS Share" desc={s.bt ? "Discoverable for 120 s" : "Fallback for small files"} on={s.bt} onChange={(v) => { xfer.set({ bt: v }); if (v) toast("System share sheet ready"); }} />
              <div className="flex justify-center gap-4 pt-1 text-muted"><Wifi size={14} /><Server size={14} /><Bluetooth size={14} /></div>
            </div>
            <button className={tile} onClick={() => setView("lan")}>
              <div className="flex items-center gap-3 text-[1.21rem] font-bold"><Network size={20} /> LAN & Cloud Manager</div>
              <div className="mt-1 text-[0.89rem] text-ink2">WebDAV / Nextcloud (live) · Google Drive · OneDrive · Dropbox</div>
            </button>
          </div>
        </div>
      )}
      {view === "web" && <WebConnect />}
      {view === "lan" && <LanCloud />}
      {send && <SendPanel onClose={() => setSend(false)} />}
    </div>
  );
}
