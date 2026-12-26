import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ChevronLeft,
  FastForward,
  Gamepad2,
  Home as HomeIcon,
  Menu,
  Play,
  Rewind,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { adjustVolume, dismissToast, go, TABS, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { HOLD_MS, holdHud, pressRemote, pressRemoteMenu } from "@/lib/dpad";

export function Logo() {
  return (
    <svg className="h-[2.14rem] w-[2.29rem]" viewBox="0 0 32 30" fill="var(--ink)" aria-hidden>
      <path d="M1 0H14L4 12L1 9Z" />
      <path d="M17 0H31L31 26Z" />
      <circle cx="7" cy="22" r="6" />
    </svg>
  );
}

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="tnum text-[1.79rem] font-medium" dir="ltr">
      {String(now.getHours()).padStart(2, "0")}:{String(now.getMinutes()).padStart(2, "0")}
    </div>
  );
}

export function Header() {
  const { tab } = ui.use();
  const { rtl, uiScale } = theme.use();
  // Safely tighten top nav pill when UI Scale > 115% so it never overlaps the OmniVault logo or clock
  const tight = uiScale > 115;
  return (
    <header className="relative flex h-[4rem] shrink-0 items-center justify-between gap-[1rem]" dir="ltr">
      <div className="flex shrink-0 items-center gap-[0.86rem]">
        <Logo />
        <span className={`${tight ? "text-[1.45rem]" : "text-[1.79rem]"} font-bold tracking-[-0.02em]`}>OmniVault</span>
      </div>
      <nav
        className={`glass absolute left-1/2 flex -translate-x-1/2 items-center rounded-full px-[0.43rem] ${
          tight ? "h-[3.3rem] max-w-[calc(100%-20rem)]" : "h-[4rem]"
        }`}
        dir={rtl ? "rtl" : "ltr"}
        aria-label="Main navigation"
      >
        {TABS.map((t) => (
          <button
            key={t}
            data-nav={t}
            onClick={() => go(t)}
            aria-current={tab === t ? "page" : undefined}
            className={`${
              tight ? "h-[2.55rem] px-[0.9rem] text-[0.98rem]" : "h-[3rem] px-[1.57rem] text-[1.25rem]"
            } rounded-full whitespace-nowrap transition-colors ${
              tab === t
                ? "bg-ring font-bold !text-focusink focus:!text-focusink focus:ring-[3px] focus:ring-ring/50"
                : "font-medium text-ink2 hover:text-ink focus:text-ink focus:bg-fill focus:ring-2 focus:ring-ring"
            }`}
          >
            {t}
          </button>
        ))}
      </nav>
      <div className="shrink-0">
        <Clock />
      </div>
    </header>
  );
}

export function Toasts() {
  const { toasts } = ui.use();
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[1.4rem] z-[60] flex flex-col items-center gap-[0.55rem]">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="glass rise pointer-events-auto flex items-center gap-[0.85rem] rounded-full py-[0.55rem] ps-[1.4rem] pe-[0.55rem] text-[0.96rem] font-semibold"
          style={{ background: "var(--solid)" }}
          role="status"
        >
          <span>{t.msg}</span>
          {t.actions?.map((a) => (
            <button
              key={a.label}
              className="btn sm"
              onClick={() => {
                dismissToast(t.id);
                a.run();
              }}
            >
              {a.label}
            </button>
          ))}
          <button className="btn sm !px-2" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Subtle radial hold-progress indicator shown while holding Enter (>= 450ms) for Context Menu. */
export function HoldRingHud() {
  const h = holdHud.use();
  if (!h.active || !h.rect) return null;
  const r = 18;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - h.progress);
  return (
    <div
      data-nofocus
      className="pointer-events-none fixed z-[95] -translate-x-1/2 -translate-y-1/2"
      style={{ left: h.rect.x, top: Math.max(36, h.rect.y - Math.min(48, h.rect.h / 2 + 12)) }}
    >
      <div className="flex items-center gap-2 rounded-full border border-white/20 bg-black/80 px-2.5 py-1 text-[11px] font-semibold text-white shadow-xl backdrop-blur-md">
        <svg width="24" height="24" viewBox="0 0 44 44" className="-rotate-90">
          <circle cx="22" cy="22" r={r} fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="4" />
          <circle
            cx="22"
            cy="22"
            r={r}
            fill="none"
            stroke="var(--accent, #E5A952)"
            strokeWidth="4"
            strokeDasharray={circ}
            strokeDashoffset={offset}
            strokeLinecap="round"
          />
        </svg>
        <span>Menu…</span>
      </div>
    </div>
  );
}

/** Translucent Mi TV / Fire TV volume pill HUD shown when pressing `-` or `=`/`+`. */
export function VolumeHud() {
  const { volume, volumeHudAt } = ui.use();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!volumeHudAt) return;
    setVisible(true);
    const t = window.setTimeout(() => setVisible(false), 1800);
    return () => window.clearTimeout(t);
  }, [volumeHudAt]);
  if (!visible) return null;
  const Icon = volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  return (
    <div
      data-nofocus
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed top-[5.2rem] right-[2.2rem] z-[90] flex items-center gap-3 rounded-full border border-white/15 bg-black/80 px-4 py-2 text-white shadow-2xl backdrop-blur-xl"
    >
      <Icon size={16} />
      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/20">
        <div className="h-full rounded-full bg-white transition-all duration-100" style={{ width: `${volume}%` }} />
      </div>
      <span className="mono w-8 text-end text-[12px] font-semibold">{volume}</span>
    </div>
  );
}

/** True when running inside the compiled Android TV / Fire TV APK (or built with VITE_APK=1). */
export const isNativeApk = () =>
  import.meta.env.VITE_APK === "1" ||
  (typeof window !== "undefined" && Boolean(window.__OMNIVAULT_NATIVE__ || window.OmniVaultNative?.isNative?.()));

/** Dual-Model Interactive Remote Simulator (Fire TV Voice Remote + Minimalist Mi TV Remote). */
export function RemoteHud() {
  if (isNativeApk()) return null;
  return <RemoteHudInner />;
}

function RemoteHudInner() {
  const t = theme.use();
  const skin = t.remoteSkin ?? "fire";
  const okTimer = useRef<number | null>(null);
  const okFired = useRef(false);

  const keyBtn = (k: string, label: React.ReactNode, cls = "", aria?: string, onClick?: () => void) => (
    <button
      tabIndex={-1}
      data-nofocus
      className={`flex h-9 items-center justify-center rounded-full bg-white/10 text-[11px] font-bold text-white transition hover:bg-white/25 active:scale-95 active:bg-white active:text-black ${cls}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => (onClick ? onClick() : pressRemote(k))}
      aria-label={aria ?? k}
    >
      {label}
    </button>
  );

  const okDown = (e: React.PointerEvent) => {
    e.preventDefault();
    okFired.current = false;
    if (okTimer.current) window.clearTimeout(okTimer.current);
    okTimer.current = window.setTimeout(() => {
      okFired.current = true;
      pressRemoteMenu();
    }, HOLD_MS);
  };
  const okUp = (e: React.PointerEvent) => {
    e.preventDefault();
    if (okTimer.current) {
      window.clearTimeout(okTimer.current);
      okTimer.current = null;
    }
    if (!okFired.current) pressRemote("Enter");
  };
  const okCancel = () => {
    if (okTimer.current) {
      window.clearTimeout(okTimer.current);
      okTimer.current = null;
    }
  };

  return (
    <>
      <button
        data-nofocus
        onClick={() => theme.set({ remote: !t.remote })}
        className="fixed right-3 bottom-3 z-[80] flex items-center gap-1.5 rounded-full border border-white/10 bg-black/45 px-2.5 py-1.5 text-[11px] text-white/60 backdrop-blur-md transition hover:bg-white/15 hover:text-white"
        style={{ fontSize: "11px" }}
        title="Remote / Controls"
      >
        <Gamepad2 size={13} /> Remote
      </button>
      {t.remote && (
        <div
          data-nofocus
          className="fixed right-3 bottom-12 z-[80] w-[224px] rounded-[30px] border border-white/15 bg-[#121318]/92 p-3.5 text-white shadow-2xl backdrop-blur-xl"
          style={{ fontSize: "11px" }}
          dir="ltr"
        >
          {/* Skin Switcher + Close */}
          <div className="mb-3 flex items-center gap-1.5">
            <div className="grid flex-1 grid-cols-2 gap-1 rounded-full bg-white/8 p-0.5">
              {(["fire", "mi"] as const).map((m) => (
                <button
                  key={m}
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => theme.set({ remoteSkin: m })}
                  className={`rounded-full py-1 text-[10px] font-bold tracking-wide transition ${
                    skin === m ? "bg-white text-black" : "text-white/60 hover:text-white"
                  }`}
                >
                  {m === "fire" ? "Fire TV" : "Mi TV"}
                </button>
              ))}
            </div>
            <button
              tabIndex={-1}
              data-nofocus
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => theme.set({ remote: false })}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/8 text-white/60 transition hover:bg-white/20 hover:text-white"
              aria-label="Close remote"
              title="Close remote"
            >
              <X size={12} />
            </button>
          </div>

          {/* Circular D-Pad */}
          <div className="relative mx-auto grid h-[132px] w-[132px] grid-cols-3 grid-rows-3 place-items-center rounded-full border border-white/12 bg-white/5 p-1.5">
            <span />
            {keyBtn("ArrowUp", <ArrowUp size={15} />, "h-9 w-9", "D-Pad Up")}
            <span />
            {keyBtn("ArrowLeft", <ArrowLeft size={15} />, "h-9 w-9", "D-Pad Left")}
            <button
              tabIndex={-1}
              data-nofocus
              onPointerDown={okDown}
              onPointerUp={okUp}
              onPointerLeave={okCancel}
              title="Tap = OK · Hold 450ms = Menu"
              className="flex h-12 w-12 items-center justify-center rounded-full bg-white text-[11px] font-extrabold text-black shadow-lg transition active:scale-95"
            >
              OK
            </button>
            {keyBtn("ArrowRight", <ArrowRight size={15} />, "h-9 w-9", "D-Pad Right")}
            <span />
            {keyBtn("ArrowDown", <ArrowDown size={15} />, "h-9 w-9", "D-Pad Down")}
            <span />
          </div>

          {skin === "mi" && (
            <div className="mt-1.5 text-center text-[9.5px] font-medium text-amber-300/90">
              Hold OK = Menu
            </div>
          )}

          {/* Fire TV vs Mi TV action rows */}
          {skin === "fire" ? (
            <>
              <div className="mt-3 grid grid-cols-3 gap-1.5">
                {keyBtn("Escape", <ChevronLeft size={15} />, "", "Back")}
                {keyBtn("h", <HomeIcon size={14} />, "", "Home")}
                {keyBtn("m", <Menu size={14} />, "", "Menu", pressRemoteMenu)}
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                {keyBtn("[", <Rewind size={14} />, "", "Rewind 10s")}
                {keyBtn("p", <Play size={13} />, "", "Play or Pause")}
                {keyBtn("]", <FastForward size={14} />, "", "Fast Forward 10s")}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                <button
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pressRemote("Tab")}
                  className="flex items-center justify-center gap-1 rounded-full bg-white/10 py-1.5 text-[10px] font-bold hover:bg-white/20"
                >
                  <ArrowLeftRight size={12} /> Pane
                </button>
                <button
                  tabIndex={-1}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => theme.set({ rtl: !t.rtl })}
                  className="rounded-full bg-white/10 py-1.5 text-[10px] font-bold hover:bg-white/20"
                >
                  {t.rtl ? "RTL" : "LTR"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                {keyBtn("Escape", <><ChevronLeft size={14} /> <span className="ms-0.5 text-[10px]">Back</span></>, "", "Back")}
                {keyBtn("h", <><HomeIcon size={13} /> <span className="ms-1 text-[10px]">Home</span></>, "", "Home")}
              </div>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                {keyBtn("-", "Vol −", "", "Volume Down", () => adjustVolume(-5))}
                {keyBtn("=", "Vol +", "", "Volume Up", () => adjustVolume(5))}
              </div>
              <button
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => theme.set({ rtl: !t.rtl })}
                className="mt-2 w-full rounded-full bg-white/10 py-1.5 text-[10px] font-bold hover:bg-white/20"
              >
                Layout: {t.rtl ? "RTL" : "LTR"}
              </button>
            </>
          )}

          {/* Laptop Key Cheat-Sheet */}
          <div className="mt-2.5 border-t border-white/10 pt-2 text-center text-[9.5px] leading-[13.5px] text-white/50">
            Arrows = D-Pad · Enter = OK · Hold Enter = Menu
            <br />
            Esc/Bksp = Back · H = Home · Space = Play/QuickLook
          </div>
        </div>
      )}
    </>
  );
}
