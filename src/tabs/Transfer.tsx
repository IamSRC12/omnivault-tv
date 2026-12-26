import { useEffect, useRef, useState } from "react";
import { Bluetooth, Cloud, FolderOpen, Globe, HardDriveDownload, Lock, Network, PackagePlus, Plus, Radio, RefreshCw, Send, Server, Upload, Wifi, WifiOff } from "lucide-react";
import { Bar, Btn, Ltr, Modal, PinPad, QR, Seg, Toggle } from "@/components/ui";
import { createStore, go, toast, ui } from "@/lib/store";
import { add, children, get, ingestFiles, uniqueName, vfsStore } from "@/lib/vfs";
import { fmtSize, sha256hex, synthBytes } from "@/lib/util";
import { installApk } from "./Apps";

const IP = "192.168.1.42";

const xfer = createStore({
  state: "idle" as "idle" | "discovering" | "live" | "hiccup" | "done",
  tier: 0,
  chunk: 0,
  hiccups: 0,
  savePath: "downloads",
  file: { name: "StreamPlayer_universal.apk", size: 86e6 },
  savedId: "",
  server: false,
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
    xfer.set({ server: false });
    toast("Web Connect stopped after being idle");
  } else xfer.set({ idle: s.idle - 1 });
}, 1000);

function TransferCard() {
  const s = xfer.use();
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
          <Ltr className="mono block pt-2 text-[1.43rem] font-bold text-ink">{IP}:53317</Ltr>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-[0.86rem] text-muted">Save to</span>
            <Btn sm onClick={() => { const o = ["downloads", "movies", "usb"]; xfer.set({ savePath: o[(o.indexOf(s.savePath) + 1) % o.length] }); }}>
              <FolderOpen size={13} /> {get(s.savePath)?.name}
            </Btn>
          </div>
        </div>
        <div className="text-center">
          <QR value={`omnivault://${IP}:53317?n=LivingRoomTV`} size={132} />
          <div className="mt-1.5 text-[0.82rem] text-muted">Scan to pair</div>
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
  const url = `http://${IP}:8080`;
  const receive = (files: FileList | File[]) => {
    const list = Array.from(files);
    ingestFiles(list, "downloads");
    setUp((u) => [...list.map((f) => `${f.name} · ${fmtSize(f.size)}`), ...u]);
    xfer.set({ idle: s.autoStop });
  };
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.15fr] gap-5">
      <div className="card flex flex-col p-6">
        <Toggle label="Local HTTP server" desc="Phone or PC browser → TV, nothing to install" on={s.server} onChange={(v) => { xfer.set({ server: v, idle: s.autoStop, pin: genPin() }); setAuth(false); setUp([]); }} />
        {s.server ? (
          <div className="mt-4 flex flex-1 items-center gap-6">
            <QR value={`${url}/?pin=${s.pin}`} size={168} />
            <div>
              <Ltr className="mono block text-[1.43rem] font-bold">{url}</Ltr>
              <div className="mt-3 flex items-center gap-2 text-[0.86rem] text-muted">
                <span>Session PIN</span>
                <Btn sm onClick={() => { const p = genPin(); xfer.set({ pin: p, idle: s.autoStop }); setAuth(false); setErr(""); toast(`New Web Connect PIN: ${p}`); }}>
                  <RefreshCw size={12} /> Regenerate PIN
                </Btn>
              </div>
              <div className="mono text-[3.29rem] leading-none font-bold tracking-[0.18em] text-accent" dir="ltr">{s.pin}</div>
              <div className="mono mt-3 text-[0.86rem] text-ink2">Idle auto-stop in {Math.floor(s.idle / 60)}:{String(s.idle % 60).padStart(2, "0")}</div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-center text-[0.96rem] text-muted">Server is off. Nothing is listening on the network.</div>
        )}
        <Seg label="Idle auto-stop" value={s.autoStop} options={[[300, "5m"], [900, "15m"], [1800, "30m"]]} onChange={(v) => xfer.set({ autoStop: v, idle: v })} />
      </div>
      <div className="card flex min-h-0 flex-col overflow-hidden" dir="ltr">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[0.86rem] text-muted">
          <Globe size={13} /> <span className="mono">{url}</span>
          <span className="ms-auto">Live preview of the phone page</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-4">
          {!s.server ? (
            <div className="text-muted">This site can’t be reached</div>
          ) : !auth ? (
            <>
              <div className="mb-2 text-[1rem] font-bold">Enter the PIN shown on your TV</div>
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
                <span className="text-[1.07rem] font-bold">Drop files here to send to TV</span>
                <span className="text-[0.86rem] text-muted">or press to browse</span>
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
const conns = createStore<{ list: Conn[]; clouds: Record<string, "on" | "off" | "retry"> }>({
  list: [
    { id: "NAS-Living (SMB3)", name: "NAS-Living", proto: "SMB v3", host: "192.168.1.10" },
    { id: "Office-PC (SFTP)", name: "Office-PC", proto: "SFTP", host: "192.168.1.31:22" },
    { id: "Router (DLNA)", name: "Router", proto: "DLNA / UPnP", host: "192.168.1.1" },
  ],
  clouds: { "Google Drive": "on", OneDrive: "on", Dropbox: "on", Box: "off", MEGA: "off", pCloud: "off", Nextcloud: "on", Yandex: "off" },
});

function openRemote(root: "lan" | "cloud", name: string) {
  const n = children(root).find((c) => c.name === name);
  go("Files", { dir: n?.id ?? root });
}

function LanCloud() {
  const { list, clouds } = conns.use();
  vfsStore.use();
  const [addOpen, setAdd] = useState(false);
  const [proto, setProto] = useState("SMB v3");
  const [host, setHost] = useState("192.168.1.50");
  const [name, setName] = useState("Media-Box");
  const [tofu, setTofu] = useState(false);
  const [login, setLogin] = useState<string | null>(null);
  const fp = "SHA256:" + btoa(sha256hex(synthBytes(host, "k", 64)).slice(0, 32)).slice(0, 43);
  const commit = () => {
    const id = `${name} (${proto})`;
    if (!children("lan").some((c) => c.name === id)) add("lan", { name: id, dir: true });
    conns.set((s) => ({ list: [...s.list.filter((c) => c.id !== id), { id, name, proto, host, fp: proto === "SFTP" ? fp : undefined }] }));
    setAdd(false);
    setTofu(false);
    toast(`Connected to ${name}`);
  };
  const setCloud = (p: string, v: "on" | "off" | "retry") => conns.set((s) => ({ clouds: { ...s.clouds, [p]: v } }));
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
                <span className="block text-[1rem] font-semibold">{c.name}</span>
                <Ltr className="mono block truncate text-[0.79rem] text-muted">{c.proto} · {c.host}{c.fp ? " · key pinned" : ""}</Ltr>
              </span>
              <span className="text-[0.86rem] text-muted">Open ›</span>
            </button>
          ))}
        </div>
      </div>
      <div className="card flex min-h-0 flex-col p-4">
        <div className="mb-2 flex items-center gap-2 text-[1.21rem] font-bold"><Cloud size={18} /> Cloud · auto-reconnect</div>
        <div className="min-h-0 flex-1 overflow-auto">
          {Object.entries(clouds).map(([p, st]) => (
            <div key={p} className="flex items-center gap-2">
              <button className="f-row flex flex-1 items-center gap-3 rounded-xl px-3 py-1.5 text-start" onClick={() => (st === "off" ? setLogin(p) : openRemote("cloud", p))}>
                <span className={`h-2 w-2 rounded-full ${st === "on" ? "bg-emerald-400" : st === "retry" ? "animate-pulse bg-accent" : "bg-muted"}`} />
                <span className="flex-1 text-[1rem] font-semibold">{p}{p === "Google Drive" && <span className="ms-2 text-[0.79rem] text-muted">+ Shared Drives</span>}</span>
                <span className="text-[0.86rem] text-muted">{st === "on" ? "Connected" : st === "retry" ? "Reconnecting…" : "Connect"}</span>
              </button>
              <Btn sm disabled={st !== "on"} aria-label={`Test reconnect ${p}`} title="Simulate token expiry" onClick={() => { setCloud(p, "retry"); toast(`${p}: token expired — refreshing`); setTimeout(() => { setCloud(p, "on"); toast(`${p} reconnected automatically`); }, 1800); }}><RefreshCw size={12} /></Btn>
            </div>
          ))}
        </div>
      </div>
      {addOpen && !tofu && (
        <Modal title="New connection" onClose={() => setAdd(false)} width={620} footer={<Btn kind="solid" disabled={!host || !name} onClick={() => (proto === "SFTP" ? setTofu(true) : commit())}>Connect</Btn>}>
          <Seg value={proto} options={["SMB v1", "SMB v2", "SMB v3", "FTP", "FTPS", "SFTP", "WebDAV", "DLNA"]} onChange={setProto} />
          {proto === "SMB v1" && <div className="mt-2 text-[0.86rem] text-accent">SMB v1 is insecure — use only for legacy routers.</div>}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <input className="input" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <input className="input mono" aria-label="Host" dir="ltr" value={host} onChange={(e) => setHost(e.target.value)} />
            <input className="input" aria-label="Username" placeholder="Username (optional)" />
            <input className="input" aria-label="Password" type="password" placeholder="Password" />
          </div>
        </Modal>
      )}
      {tofu && (
        <Modal title="Trust this host?" sub="First connection (trust on first use)" onClose={() => setTofu(false)} width={560} footer={<><Btn data-autofocus onClick={() => setTofu(false)}>Reject</Btn><Btn kind="solid" onClick={commit}><Lock size={14} /> Trust & connect</Btn></>}>
          <Ltr className="mono block text-[0.93rem]">{host}<br />ED25519 {fp}</Ltr>
          <div className="mt-3 text-[0.93rem] text-ink2">If this fingerprint ever changes, OmniVault blocks the connection.</div>
        </Modal>
      )}
      {login && (
        <Modal title={`Connect ${login}`} sub="Device-code sign-in (simulated)" onClose={() => setLogin(null)} width={460} footer={<Btn kind="solid" data-autofocus onClick={() => { setCloud(login, "on"); if (!children("cloud").some((c) => c.name === login)) add("cloud", { name: login, dir: true }); setLogin(null); toast(`${login} connected`); }}>I’ve approved it</Btn>}>
          <div className="flex items-center gap-5">
            <QR value={`https://example.com/link/${login}`} size={130} />
            <div className="text-[0.93rem] text-ink2">Scan with your phone and enter<div className="mono text-[2rem] font-bold text-ink">QK7-M2P</div></div>
          </div>
        </Modal>
      )}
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
              <div className="mt-1 text-[0.89rem] text-ink2">{s.server ? `On · ${IP}:8080 · PIN ${s.pin}` : "Browser upload · QR + 4-digit PIN"}</div>
            </button>
            <div className="card flex min-h-0 flex-col justify-center gap-1 p-3">
              <Toggle label="Wi-Fi P2P Direct" desc={s.p2p ? "Group DIRECT-ov-TV · pass 7Gk2-91xa" : "Offline, no router needed"} on={s.p2p} onChange={(v) => xfer.set({ p2p: v })} />
              <Toggle label="Built-in FTP server" desc={s.ftp ? `ftp://${IP}:2121 · user: tv` : "Access TV storage from a PC"} on={s.ftp} onChange={(v) => xfer.set({ ftp: v })} />
              <Toggle label="Bluetooth / OS Share" desc={s.bt ? "Discoverable for 120 s" : "Fallback for small files"} on={s.bt} onChange={(v) => { xfer.set({ bt: v }); if (v) toast("System share sheet ready"); }} />
              <div className="flex justify-center gap-4 pt-1 text-muted"><Wifi size={14} /><Server size={14} /><Bluetooth size={14} /></div>
            </div>
            <button className={tile} onClick={() => setView("lan")}>
              <div className="flex items-center gap-3 text-[1.21rem] font-bold"><Network size={20} /> LAN & Cloud Manager</div>
              <div className="mt-1 text-[0.89rem] text-ink2">SMB · SFTP · FTP · WebDAV · DLNA · 8 clouds</div>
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
