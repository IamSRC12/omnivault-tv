import { useState, type ReactNode } from "react";
import { ArrowDownToLine, Clapperboard, Columns2, Download, HardDrive, PieChart, Play, Send, Usb } from "lucide-react";
import { ActionMenu, Bar } from "@/components/ui";
import { overlayOpen, useRemote } from "@/lib/dpad";
import { go, toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { bump, children, vfsStore, volumeStats } from "@/lib/vfs";
import { playVideo, resume } from "@/media/engine";
import { fmtTime } from "@/lib/util";
import hero from "@/assets/hero.jpg";

const Ico = ({ children }: { children: ReactNode }) => (
  <svg
    className="h-[3rem] w-[3rem]"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={Number(theme.get().iconStroke) * 0.82}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    {children}
  </svg>
);

export const TILES: Record<string, { icon: ReactNode; run: () => void }> = {
  Movies: { icon: <Clapperboard className="h-[3rem] w-[3rem]" />, run: () => go("Media", { view: "video" }) },
  Music: {
    icon: (
      <Ico>
        <path d="M1.5 13h2.2l1.6-4.5 2.6 10 2.2-7.5 1.2 2H13" />
        <path d="M16 17V4.5c1 2.5 5 2.8 5 6.5" />
        <circle cx="13.8" cy="17.3" r="2.2" />
      </Ico>
    ),
    run: () => go("Media", { view: "music" }),
  },
  Downloads: { icon: <Download className="h-[3rem] w-[3rem]" />, run: () => go("Files", { dir: "downloads" }) },
  "LAN & Cloud": {
    icon: (
      <Ico>
        <path d="M7 13.5a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.6-.3 4.2 4.2 0 0 1-.4 8.3z" />
        <path d="M12 13.5V19M3 20h7M14 20h7" />
        <circle cx="12" cy="20" r="1.6" />
      </Ico>
    ),
    run: () => go("Transfer", { view: "lan" }),
  },
  Vault: {
    icon: (
      <Ico>
        <rect x="3" y="3" width="18" height="17" rx="2" />
        <rect x="6" y="6" width="12" height="11" rx="1" />
        <rect x="9" y="11" width="6" height="4.5" rx=".8" />
        <path d="M10.3 11V9.8a1.7 1.7 0 0 1 3.4 0V11M6 20v1.5M18 20v1.5" />
      </Ico>
    ),
    run: () => go("Files", { dir: "vault" }),
  },
};

function HeroCard({ compact }: { compact?: boolean }) {
  const r = resume.use().pos.interstellar ?? { p: 4440, d: 8880 };
  const left = Math.max(0, r.d - r.p);
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  return (
    <button
      data-autofocus
      data-home="hero"
      onClick={() => playVideo("interstellar", r.p >= r.d - 5 ? 0 : r.p)}
      className="f-card card relative h-full w-full overflow-hidden text-start !text-white focus:!border-transparent"
      aria-label={`Resume Interstellar at ${fmtTime(r.p)}`}
    >
      <img
        src={hero}
        alt="Astronaut standing in a vast ocean at sunset"
        className="absolute inset-0 h-full w-full object-cover object-[22%_55%] brightness-110"
      />
      <div className="absolute inset-x-0 bottom-0 h-[5.29rem] bg-[#2a2d33]/70 backdrop-blur-md" dir="ltr">
        <div className="flex items-center justify-between ps-[1.71rem] pe-[1.93rem] pt-[1.07rem]">
          <div className="flex min-w-0 items-center gap-[0.71rem] overflow-hidden text-[1.39rem] whitespace-nowrap text-white/65">
            <b className="font-bold text-white">Interstellar</b>·{!compact && <><span>4K HDR</span>·</>}
            <span>{left < 5 ? "Watched" : `${h ? `${h}h ` : ""}${m}m left`}</span>
          </div>
          <Play className="h-[1.43rem] w-[1.43rem] text-white/85" fill="currentColor" />
        </div>
        <div className="mx-[1.71rem] mt-[0.79rem] h-[0.25rem] rounded-full bg-white/22">
          <div className="h-full rounded-full bg-white/85" style={{ width: `${(r.p / r.d) * 100}%` }} />
        </div>
      </div>
    </button>
  );
}

function StorageCard({ vol }: { vol: "internal" | "usb" }) {
  const { ejected } = vfsStore.use();
  const { units } = theme.use();
  const s = volumeStats(vol);
  const div = units === "GiB" ? 1024 ** 3 : 1e9;
  const val = (b: number) => Math.round(b / div);
  const pct = (s.used / s.total) * 100;
  const off = vol === "usb" && ejected;
  return (
    <button
      data-home={vol}
      onClick={() => {
        if (off) {
          vfsStore.set({ ejected: false });
          bump();
          toast("USB Drive re-mounted (exFAT)");
        } else ui.set({ analyzer: vol });
      }}
      className="f-card card flex flex-1 flex-col justify-center ps-[1.5rem] pe-[1.5rem] text-start"
    >
      <span className="text-[1.39rem] leading-[1.71rem] font-medium text-ink2">
        {vol === "internal" ? "Internal Storage" : "USB Drive"}
      </span>
      <span className="tnum mt-[0.93rem] text-[2.14rem] leading-[2.29rem] font-bold tracking-[-0.01em]" dir="ltr">
        {off ? "Ejected" : `${val(s.used)} / ${val(s.total)} ${units}`}
      </span>
      <Bar
        height={7}
        className="mt-[1.21rem]"
        segments={
          off
            ? []
            : vol === "internal"
              ? [{ pct: pct * 0.66 }, { pct: pct * 0.34, color: "var(--ink)" }]
              : [{ pct: pct * 0.775, color: "var(--ink)" }, { pct: pct * 0.225 }]
        }
      />
      <span className="mt-[0.64rem] text-[1.11rem] text-ink2">
        <bdi>{off ? "Safe to remove · OK to remount" : `${val(s.free)} ${units} free`}</bdi>
      </span>
    </button>
  );
}

function CommanderCard() {
  return (
    <button onClick={() => go("Files", { dual: "1" })} className="f-card card flex h-full flex-col p-[1.71rem] text-start">
      <div className="flex items-center gap-[0.86rem] text-[1.36rem] font-bold">
        <Columns2 className="h-[1.57rem] w-[1.57rem]" /> Dual-Pane Commander
      </div>
      <div className="mt-[1.14rem] grid min-h-0 flex-1 grid-cols-2 gap-[1.14rem]">
        {["internal", "usb"].map((v) => (
          <div key={v} className="overflow-hidden border-t border-line pt-[0.86rem]">
            <div className="mb-[0.57rem] flex items-center gap-[0.57rem] text-[0.86rem] text-muted">
              {v === "usb" ? <Usb size={13} /> : <HardDrive size={13} />} {v === "usb" ? "USB Drive" : "Internal"}
            </div>
            {children(v).slice(0, 7).map((c) => (
              <div key={c.id} className="truncate py-[0.29rem] text-[1rem] text-ink2">{c.name}</div>
            ))}
          </div>
        ))}
      </div>
    </button>
  );
}

function TransferHero() {
  return (
    <div className="grid h-full grid-cols-2 gap-[2.14rem]">
      <button data-autofocus onClick={() => go("Transfer")} className="f-card card flex flex-col justify-end p-[2rem] text-start">
        <Send className="mb-auto h-[3.14rem] w-[3.14rem]" />
        <span className="text-[1.71rem] font-bold">Send files to TV</span>
        <span className="mt-[0.29rem] text-[1rem] text-ink2">Zero internet · SHA-256 resumable</span>
      </button>
      <button onClick={() => go("Downloader")} className="f-card card flex flex-col justify-end p-[2rem] text-start">
        <ArrowDownToLine className="mb-auto h-[3.14rem] w-[3.14rem]" />
        <span className="text-[1.71rem] font-bold">Downloader</span>
        <span className="mt-[0.29rem] text-[1rem] text-ink2">Shortcodes · 32-segment engine</span>
      </button>
    </div>
  );
}

export default function Home() {
  const t = theme.use();
  const { tab } = ui.use();
  const isActive = tab === "Home";
  vfsStore.use();
  const [menu, setMenu] = useState<string | null>(null);

  useRemote(
    "menu",
    () => {
      const k = (document.activeElement as HTMLElement | null)?.dataset.home;
      if (k && !overlayOpen()) setMenu(k);
    },
    isActive,
  );
  useRemote(
    "play",
    () => (overlayOpen() ? (document.activeElement as HTMLElement | null)?.click() : playVideo("interstellar")),
    isActive,
  );

  return (
    <div className="flex h-full flex-col pt-[3.93rem]">
      <div className="grid min-h-0 flex-1 gap-[2.14rem]" style={{ gridTemplateColumns: "812fr 389fr" }}>
        {t.layout === "home" ? (
          <HeroCard />
        ) : t.layout === "commander" ? (
          <div className="grid min-h-0 grid-cols-[1fr_1.1fr] gap-[2.14rem]">
            <HeroCard compact />
            <CommanderCard />
          </div>
        ) : (
          <TransferHero />
        )}
        <div className="flex min-h-0 flex-col gap-[2.14rem]">
          <StorageCard vol="internal" />
          <StorageCard vol="usb" />
        </div>
      </div>
      <div
        className="mt-[4rem] grid h-[8.64rem] shrink-0 gap-[2.07rem]"
        style={{ gridTemplateColumns: `repeat(${t.tileOrder.length}, 1fr)` }}
      >
        {t.tileOrder.map((name) => (
          <button
            key={name}
            onClick={TILES[name].run}
            className="f-card card flex flex-col items-center justify-center gap-[0.64rem]"
            style={{ borderRadius: "calc(var(--radius) - 0.21rem)" }}
          >
            <span className="text-ink2">{TILES[name].icon}</span>
            <span className="text-[1.39rem] font-semibold">{name}</span>
          </button>
        ))}
      </div>
      {menu && (
        <ActionMenu
          title={menu === "hero" ? "Interstellar" : menu === "usb" ? "USB Drive" : "Internal Storage"}
          onClose={() => setMenu(null)}
          items={
            menu === "hero"
              ? [
                  { label: "Resume", icon: <Play size={16} />, run: () => playVideo("interstellar") },
                  { label: "Play from start", icon: <Play size={16} />, run: () => playVideo("interstellar", 0) },
                  { label: "Show in Files", run: () => go("Files", { dir: "movies" }) },
                ]
              : [
                  { label: "Storage Analyzer", icon: <PieChart size={16} />, run: () => ui.set({ analyzer: menu }) },
                  { label: "Browse files", icon: <HardDrive size={16} />, run: () => go("Files", { dir: menu }) },
                  ...(menu === "usb"
                    ? [
                        {
                          label: "Safe Eject",
                          icon: <Usb size={16} />,
                          run: () => {
                            vfsStore.set({ ejected: true });
                            toast("Buffers flushed — USB Drive is safe to remove");
                          },
                        },
                      ]
                    : []),
                ]
          }
        />
      )}
    </div>
  );
}
