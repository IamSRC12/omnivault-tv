import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, Download, Gamepad2, LayoutGrid, Lock, Palette, PieChart, RefreshCw, ShieldCheck, Upload, Wifi } from "lucide-react";
import { AnalyzerBody } from "@/components/Analyzer";
import { Btn, Modal, PinPad, Seg, Toggle } from "@/components/ui";
import { getDeviceInfo, getPermissions, isNativeRuntime, openInstallUnknownAppsSettings, openNativeAppSettings, requestNativePermissions, type NativePermissions } from "@/lib/native";
import { lanPairing, regenerateLanPin, setLanPinEnabled } from "@/lib/sendToTv";
import { go, toast, ui } from "@/lib/store";
import {
  applyPreset,
  avgColor,
  contrastReport,
  DEFAULT_THEME,
  Layout,
  PRESETS,
  setWallpaperPreset,
  theme,
  ThemeConfig,
  WALLPAPERS,
} from "@/lib/theme";
import { TILES } from "./Home";

const ACCENTS = ["#E5A952", "#D98C6A", "#C9B38A", "#A8C39A", "#E8E4DC", "#C77D7D", "#EBCB8B", "#96600F"];
const LAYOUTS: [Layout, string, string, string[]][] = [
  ["home", "TV Home Classic", "Reference Bento: resume hero + storage", ["Movies", "Music", "Downloads", "LAN & Cloud", "Vault"]],
  ["commander", "Dual-Pane Commander", "Resume + live pane preview; Files opens split", ["Downloads", "Vault", "LAN & Cloud", "Movies", "Music"]],
  ["transfer", "Transfer & Downloader First", "Send and download tiles take the hero", ["Downloads", "LAN & Cloud", "Movies", "Music", "Vault"]],
];

const Block = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="border-b border-line pb-4">
    <div className="mb-2 text-[0.93rem] font-bold text-ink2">{title}</div>
    {children}
  </div>
);

function Slider({ label, value, min, max, step = 1, unit, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="flex items-center gap-4 py-0.5 text-[0.96rem]">
      <span className="w-44">{label}</span>
      <input type="range" dir="ltr" className="flex-1" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} />
      <span className="mono w-14 text-end text-[0.89rem]">{value}{unit}</span>
    </label>
  );
}

function Appearance() {
  const t = theme.use();
  const customWallRef = useRef<HTMLInputElement>(null);
  const report = contrastReport(t);
  const allPass = report.every((r) => r.pass);
  const anyAdjusted = report.some((r) => r.adjusted);
  return (
    <div className="space-y-4">
      <Block title="Theme presets">
        <div className="grid grid-cols-4 gap-2.5">
          {PRESETS.map((p, i) => (
            <button key={p.name} data-autofocus={i === 0 || undefined} onClick={() => applyPreset(p.name)} className="f-card overflow-hidden rounded-xl border border-line text-start" style={{ background: p.p.canvas, color: p.p.ink }}>
              <div className="relative h-[4rem]" style={{ background: p.p.wallpaper ? p.p.wallpaper : `radial-gradient(ellipse at 50% 0, ${p.p.ambient}, transparent 75%)` }}>
                <div className="absolute start-2 top-2 h-2.5 w-14 rounded-full" style={{ background: p.p.ring }} />
                <div className="absolute start-2 bottom-1.5 h-5 w-12 rounded" style={{ background: p.p.card, border: `1px solid ${p.p.line}` }} />
                <div className="absolute start-16 bottom-1.5 h-5 w-8 rounded" style={{ background: p.p.accent }} />
              </div>
              <div className="flex items-center gap-1 px-2 py-1.5 text-[0.82rem] font-bold">
                {t.preset === p.name && <Check size={12} />}
                <span className="truncate">{i + 1}. {p.name}</span>
              </div>
            </button>
          ))}
        </div>
      </Block>
      <Block title="Surface mode (hardware tier)">
        <Seg value={t.surfaceMode} options={[["mica", "Balanced Cached Mica (TV default)"], ["glass", "Liquid Glass · Capped Acrylic 20px"], ["oled", "Solid OLED Performance"]]} onChange={(v) => theme.set({ surfaceMode: v })} />
        <FpsGuard />
      </Block>
      <Block title="Offline Wallpaper">
        <div className="flex flex-wrap items-center gap-1.5">
          {WALLPAPERS.map((w) => (
            <Btn
              key={w.id}
              sm
              kind={t.wallpaperId === w.id ? "solid" : undefined}
              onClick={() => setWallpaperPreset(w.id)}
            >
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-white/25" style={{ background: w.css || w.tint }} />
              {w.name}
            </Btn>
          ))}
          <Btn sm onClick={() => customWallRef.current?.click()}>
            <Upload size={13} /> Custom image
          </Btn>
          <input
            ref={customWallRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const r = new FileReader();
              r.onload = async () => {
                const dataUrl = String(r.result);
                const derived = theme.get().preset === "Dynamic Wallpaper Accent" ? await avgColor(dataUrl) : undefined;
                theme.set({ wallpaper: dataUrl, wallpaperId: "custom", ...(derived ? { accent: derived } : {}) });
                toast(derived ? `Custom wallpaper set · accent derived (${derived})` : "Custom wallpaper applied");
              };
              r.readAsDataURL(f);
              e.target.value = "";
            }}
          />
        </div>
        <Slider label="Background dim / scrim" value={t.dim} min={0} max={90} step={5} unit="%" onChange={(v) => theme.set({ dim: v })} />
        <Slider label="Card opacity" value={t.cardOpacity} min={40} max={100} step={5} unit="%" onChange={(v) => theme.set({ cardOpacity: v })} />
      </Block>
      <Block title="Accent, type & WCAG Contrast Guard">
        <div className="flex flex-wrap items-center gap-2">
          {ACCENTS.map((a) => (
            <button key={a} aria-label={`Accent ${a}`} onClick={() => theme.set({ accent: a })} className="h-8 w-8 rounded-full border-2 focus:scale-125 focus:border-ring" style={{ background: a, borderColor: t.accent === a ? "var(--ring)" : "transparent" }} />
          ))}
          <input type="color" aria-label="Custom accent" value={t.accent} onChange={(e) => theme.set({ accent: e.target.value })} className="h-8 w-10 rounded bg-transparent" />
        </div>
        <div className="mt-2.5">
          <Toggle
            label="Contrast Guard (WCAG 4.5:1)"
            desc="Automatically nudges foreground & accent tokens on low-contrast wallpapers or opacity"
            on={t.contrastGuard}
            onChange={(v) => theme.set({ contrastGuard: v })}
          />
        </div>
        <div className={`mt-2 rounded-lg px-3 py-2 text-[0.89rem] ${allPass ? "bg-fill" : "border border-accent text-accent"}`} role="status">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {report.map((r) => (
              <span key={r.label} className="mono text-[0.82rem]">
                {r.label}: <b className={r.pass ? "text-ink" : "text-accent"}>{r.ratio.toFixed(1)}:1</b>
                {r.adjusted && <span className="ms-1 text-accent">(auto {r.raw.toFixed(1)}→{r.ratio.toFixed(1)})</span>}
              </span>
            ))}
            {!allPass && (
              <Btn sm className="ms-auto" onClick={() => theme.set({ contrastGuard: true, cardOpacity: 100 })}>
                Auto-fix
              </Btn>
            )}
          </div>
          {allPass && anyAdjusted && (
            <div className="mt-1 text-[0.79rem] text-accent">Contrast Guard actively nudged low-contrast token(s) to pass WCAG AA 4.5:1.</div>
          )}
        </div>
        <div className="mt-3 space-y-2">
          <Seg label="Font" value={t.font} options={[["jakarta", "Plus Jakarta"], ["system", "System"], ["serif", "Serif"], ["mono", "Mono"]]} onChange={(v) => theme.set({ font: v })} />
          <Seg label="Icon style" value={t.iconStroke} options={[[1.4, "Thin"], [1.9, "Regular"], [2.5, "Bold"]]} onChange={(v) => theme.set({ iconStroke: v })} />
        </div>
        <Slider label="Corner radius" value={t.radius} min={4} max={28} unit="px" onChange={(v) => theme.set({ radius: v })} />
      </Block>
    </div>
  );
}

function FpsGuard() {
  const [fps, setFps] = useState(60);
  const mode = theme.use().surfaceMode;
  const active = ui.use().tab === "Settings";
  useEffect(() => {
    if (!active) return;
    let frames = 0;
    let start = performance.now();
    let low = 0;
    let raf = 0;
    const loop = (now: number) => {
      frames++;
      if (now - start >= 1000) {
        const f = Math.round((frames * 1000) / (now - start));
        setFps(f);
        low = f < 30 && !document.hidden ? low + 1 : 0;
        if (low >= 3 && theme.get().surfaceMode === "glass") {
          theme.set({ surfaceMode: "mica" });
          toast("FPS guard: switched to Cached Mica");
        }
        frames = 0;
        start = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active]);
  return <div className="mono mt-2 text-[0.82rem] text-muted">{fps} fps · {mode === "glass" ? "FPS guard armed (< 30 fps falls back to Mica)" : "stable surfaces"}</div>;
}

function LayoutSection() {
  const t = theme.use();
  const move = (i: number, d: number) => {
    const o = [...t.tileOrder];
    const j = i + d;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j], o[i]];
    theme.set({ tileOrder: o });
  };
  return (
    <div className="space-y-4">
      <Block title="Instant layout presets">
        <div className="grid grid-cols-3 gap-3">
          {LAYOUTS.map(([id, name, desc, order]) => (
            <button key={id} onClick={() => { theme.set({ layout: id, tileOrder: order }); toast(`${name} applied`); }} className={`f-card card p-4 text-start ${t.layout === id ? "!border-ring" : ""}`}>
              <div className="flex items-center gap-2 text-[1rem] font-bold">{t.layout === id && <Check size={14} />}{name}</div>
              <div className="mt-1 text-[0.86rem] text-muted">{desc}</div>
            </button>
          ))}
        </div>
      </Block>
      <Block title="Home tiles & bookmarks order">
        <div className="grid grid-cols-5 gap-2">
          {t.tileOrder.map((n, i) => (
            <div key={n} className="card flex flex-col items-center gap-2 p-3">
              <span className="scale-75 text-ink2">{TILES[n].icon}</span>
              <span className="text-[0.93rem] font-semibold">{n}</span>
              <div className="flex gap-1" dir="ltr">
                <Btn sm aria-label={`Move ${n} left`} onClick={() => move(i, t.rtl ? 1 : -1)}><ArrowLeft size={12} /></Btn>
                <Btn sm aria-label={`Move ${n} right`} onClick={() => move(i, t.rtl ? -1 : 1)}><ArrowRight size={12} /></Btn>
              </div>
            </div>
          ))}
        </div>
      </Block>
    </div>
  );
}

function Display() {
  const t = theme.use();
  return (
    <div className="space-y-4">
      <Block title="TV calibration">
        <Slider label="Overscan safe margin" value={t.overscan} min={0} max={8} step={0.2} unit="%" onChange={(v) => theme.set({ overscan: +v.toFixed(1) })} />
        <Slider label="UI scale" value={t.uiScale} min={100} max={130} step={5} unit="%" onChange={(v) => theme.set({ uiScale: v })} />
        <div className="mt-1 text-[0.82rem] text-muted">4.2% matches the reference layout; raise it if your TV crops the edges.</div>
      </Block>
      <Block title="Files & formats">
        <div className="space-y-2">
          <Seg label="Units" value={t.units} options={[["GB", "MB / GB"], ["GiB", "MiB / GiB"]]} onChange={(v) => theme.set({ units: v })} />
          <Seg label="Date" value={t.dateFormat} options={["MMM d, yyyy", "yyyy-MM-dd", "dd/MM/yyyy", "MM/dd/yy HH:mm"] as const} onChange={(v) => theme.set({ dateFormat: v })} />
          <Seg label="Recycle Bin purge" value={t.trashDays} options={[[7, "7 days"], [15, "15 days"], [30, "30 days"]]} onChange={(v) => theme.set({ trashDays: v })} />
          <Toggle label="Show hidden files" on={t.showHidden} onChange={(v) => theme.set({ showHidden: v })} />
          <Toggle label="Root Explorer (optional)" desc="Non-blocking; read-only without root grant" on={t.rootExplorer} onChange={(v) => theme.set({ rootExplorer: v })} />
        </div>
      </Block>
      <Block title="Remote & direction">
        <Toggle label="Remote Simulator HUD" desc="Arrows · OK · Hold OK=Menu · Esc/Bksp=Back · H=Home · Space=Play/QuickLook" on={t.remote} onChange={(v) => theme.set({ remote: v })} />
        <div className="my-2">
          <Seg label="Remote skin" value={t.remoteSkin ?? "fire"} options={[["fire", "Fire TV Voice Remote"], ["mi", "Mi TV Minimalist"]]} onChange={(v) => theme.set({ remoteSkin: v })} />
        </div>
        <Toggle label="Right-to-left layout (RTL)" desc="Paths, URLs, hashes, hex and code stay left-to-right" on={t.rtl} onChange={(v) => theme.set({ rtl: v })} />
      </Block>
    </div>
  );
}

function Security({ onLock }: { onLock: () => void }) {
  const t = theme.use();
  const lp = lanPairing.use();
  const [setting, setSetting] = useState(false);
  return (
    <div className="space-y-4">
      <Block title="Send to TV & LAN Pairing PIN">
        <Toggle
          label="Require 4-digit LAN pairing PIN"
          desc="Default ON — prevents other devices on your Wi-Fi from beaming URLs or uploading files without your PIN"
          on={lp.pinEnabled}
          onChange={(on) => {
            setLanPinEnabled(on);
            toast(on ? `LAN pairing PIN required (${lp.pin})` : "LAN pairing PIN disabled — local Wi-Fi devices can send freely");
          }}
        />
        <div className="mt-3 flex flex-wrap items-center gap-3 px-3">
          <div className="rounded-xl border border-line bg-black/30 px-4 py-2">
            <div className="text-[0.72rem] font-semibold uppercase tracking-[0.1em] text-muted">Pairing PIN</div>
            <div className="mono text-[1.6rem] leading-tight font-bold tracking-[0.22em] text-accent" dir="ltr">
              {lp.pinEnabled ? lp.pin : "OFF"}
            </div>
          </div>
          <Btn
            sm
            onClick={() => {
              const next = regenerateLanPin();
              toast(`New LAN pairing PIN: ${next}`);
            }}
          >
            <RefreshCw size={13} /> Regenerate PIN
          </Btn>
          <Btn sm onClick={() => go("Transfer", { view: "web" })}>
            <Wifi size={13} /> Open Transfer / Web Connect
          </Btn>
        </div>
      </Block>
      <Block title="PIN App Lock">
        <div className="flex items-center gap-2">
          <Btn onClick={() => setSetting(true)}><Lock size={14} /> {t.appPin ? "Change PIN" : "Set PIN"}</Btn>
          {t.appPin && <><Btn onClick={onLock}>Lock now</Btn><Btn onClick={() => { theme.set({ appPin: "" }); toast("App Lock disabled"); }}>Disable</Btn></>}
        </div>
        <div className="mt-3"><Seg label="Grace timer" value={t.pinGrace} options={[[0, "Immediately"], [30, "30 s"], [300, "5 min"]]} onChange={(v) => theme.set({ pinGrace: v })} /></div>
        <div className="mt-2 text-[0.86rem] text-muted">Re-locks after the app is in the background longer than the grace time. Wrong PINs back off exponentially (after 3 tries: 5 s, 10 s, 20 s…).</div>
      </Block>
      <Block title="Privacy guarantees">
        <div className="space-y-1 text-[0.93rem] text-ink2">
          <div>• Zero ads, zero analytics, zero fake cleaners.</div>
          <div>• Media is indexed only from folders you opt in.</div>
          <div>• Vault: Argon2id key derivation and AES-256-GCM filenames; content encryption is simulated (demo PIN 1234).</div>
        </div>
      </Block>
      {setting && (
        <Modal title="Choose a 4-digit PIN" onClose={() => setSetting(false)} width={360}>
          <PinPad onSubmit={(p) => { theme.set({ appPin: p }); setSetting(false); toast("App Lock enabled"); }} />
        </Modal>
      )}
    </div>
  );
}

function Backup() {
  const t = theme.use();
  const file = useRef<HTMLInputElement>(null);
  const [paste, setPaste] = useState("");
  const json = JSON.stringify({ app: "OmniVault", version: 1, theme: { ...t, appPin: "" } }, null, 2);
  const apply = (text: string) => {
    try {
      const raw = JSON.parse(text).theme as Record<string, unknown>;
      const safe = Object.fromEntries(Object.entries(raw).filter(([k, v]) => k in DEFAULT_THEME && k !== "appPin" && typeof v === typeof DEFAULT_THEME[k as keyof ThemeConfig]));
      if (safe.tileOrder && !(safe.tileOrder as string[]).every((n) => n in TILES)) delete safe.tileOrder;
      theme.set(safe as Partial<ThemeConfig>);
      toast("Theme & settings imported");
    } catch {
      toast("Invalid settings file");
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <Btn
          kind="primary"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = "omnivault-settings.json";
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast("Exported omnivault-settings.json");
          }}
        >
          <Download size={14} /> Export .json
        </Btn>
        <Btn onClick={() => file.current?.click()}><Upload size={14} /> Import .json</Btn>
        <Btn onClick={() => { theme.set({ ...DEFAULT_THEME }); toast("Reset to reference defaults"); }}>Reset defaults</Btn>
        <input ref={file} type="file" accept=".json" hidden onChange={(e) => { e.target.files?.[0]?.text().then(apply); e.target.value = ""; }} />
      </div>
      <pre className="card mono max-h-48 overflow-auto p-3 text-[0.82rem]" dir="ltr">{json}</pre>
      <textarea className="input mono h-20 w-full !text-[0.86rem]" dir="ltr" placeholder="…or paste exported JSON here" value={paste} onChange={(e) => setPaste(e.target.value)} />
      <Btn disabled={!paste.trim()} onClick={() => apply(paste)}>Apply pasted JSON</Btn>
    </div>
  );
}

function PermissionsSection() {
  const [perms, setPerms] = useState<NativePermissions | null>(() => getPermissions());
  const info = getDeviceInfo();
  useEffect(() => {
    const refresh = () => setPerms(getPermissions());
    const prev = window.__onPermissionsUpdated;
    window.__onPermissionsUpdated = (json) => {
      try {
        setPerms(JSON.parse(json) as NativePermissions);
      } catch {
        refresh();
      }
      prev?.(json);
    };
    return () => {
      window.__onPermissionsUpdated = prev;
    };
  }, []);
  const row = (label: string, desc: string, ok: boolean, action?: () => void) => (
    <div className="flex items-center justify-between gap-4 border-b border-line py-2.5">
      <div>
        <div className="text-[1rem] font-semibold">{label}</div>
        <div className="text-[0.82rem] text-muted">{desc}</div>
      </div>
      <div className="flex items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-[0.78rem] font-bold ${ok ? "bg-emerald-500/20 text-emerald-300" : "bg-accent/20 text-accent"}`}>
          {ok ? "Granted" : "Required"}
        </span>
        {!ok && action && <Btn sm kind="solid" onClick={action}>Grant</Btn>}
      </div>
    </div>
  );
  return (
    <div className="space-y-4">
      <Block title="Device">
        <div className="mono text-[0.9rem] text-ink2" dir="ltr">
          {info ? `${info.manufacturer} ${info.model} · Fire OS / Android ${info.release} (API ${info.sdk}) · ${info.ip || "No LAN IP"}` : "Running in laptop web mode (native Fire TV permissions apply inside the APK)"}
        </div>
      </Block>
      <Block title="Android / Fire TV Permissions">
        {isNativeRuntime() && perms ? (
          <div>
            {row("Storage & Files", "Read, browse, copy, move, delete & save downloads on /sdcard/", perms.storage, requestNativePermissions)}
            {row("Install Unknown Apps", "Sideload downloaded .apk files directly from OmniVault", perms.installPackages, openInstallUnknownAppsSettings)}
            {row("Media Access", "Scan only your opted-in Movies, Music & Pictures folders", perms.media, requestNativePermissions)}
            {row("Notifications", "Transfer & download completion alerts (Android 13+)", perms.notifications, requestNativePermissions)}
            <div className="mt-4 flex flex-wrap gap-2">
              <Btn kind="primary" onClick={requestNativePermissions}><ShieldCheck size={14} /> Grant All Permissions</Btn>
              <Btn onClick={openInstallUnknownAppsSettings}>Install Unknown Apps Settings</Btn>
              <Btn onClick={openNativeAppSettings}>Open Fire TV App Settings</Btn>
            </div>
          </div>
        ) : (
          <div className="text-[0.92rem] text-ink2">Install OmniVault-TV.apk on your Fire TV Stick or Android TV to manage real runtime permissions.</div>
        )}
      </Block>
    </div>
  );
}

const SECTIONS = [
  ["Appearance", Palette], ["Home & Layout", LayoutGrid], ["Storage Analyzer", PieChart], ["Permissions", ShieldCheck], ["Display & Remote", Gamepad2], ["Security", Lock], ["Import / Export", Download],
] as const;

export default function Settings({ onLock }: { onLock: () => void }) {
  const { params, nonce } = ui.use();
  const [sec, setSec] = useState<string>(isNativeRuntime() ? "Permissions" : "Appearance");
  useEffect(() => {
    if (params.view) setSec(params.view);
  }, [nonce]);
  return (
    <div className="grid h-full grid-cols-[15rem_1fr] gap-[1.7rem] pt-[1.4rem]">
      <div className="space-y-1">
        {SECTIONS.map(([n, I]) => (
          <button key={n} onClick={() => setSec(n)} className={`f-row flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start text-[1rem] font-semibold ${sec === n ? "bg-fill" : "text-ink2"}`}>
            <I size={17} /> {n}
          </button>
        ))}
      </div>
      <div className="min-h-0 overflow-auto px-1.5 py-1">
        {sec === "Appearance" && <Appearance />}
        {sec === "Home & Layout" && <LayoutSection />}
        {sec === "Storage Analyzer" && <AnalyzerBody initial="internal" />}
        {sec === "Permissions" && <PermissionsSection />}
        {sec === "Display & Remote" && <Display />}
        {sec === "Security" && <Security onLock={onLock} />}
        {sec === "Import / Export" && <Backup />}
      </div>
    </div>
  );
}
