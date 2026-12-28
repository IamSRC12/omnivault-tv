import { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  Bookmark,
  Captions,
  Check,
  Crop,
  FastForward,
  Gauge,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Rewind,
  RotateCcw,
  SlidersHorizontal,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Btn, Layer } from "@/components/ui";
import { hash32, rng } from "@/lib/art";
import { focusFirst, useRemote } from "@/lib/dpad";
import { isNativeRuntime, localFileStreamUrl, nativeOpenWith } from "@/lib/native";
import { go, load, save, toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { children, get } from "@/lib/vfs";
import { fmtTime } from "@/lib/util";
import { closeVideo, player, resume, savePos } from "./engine";
import hero from "@/assets/hero.jpg";

interface Cue {
  a: number;
  b: number;
  text: string;
}

interface AudioTrack {
  id: string;
  label: string;
  language: string;
  codec?: string;
  channels?: string;
  disabled?: boolean;
}

interface SubTrack {
  id: string;
  label: string;
  short: string;
  format?: "SRT" | "VTT" | "ASS" | "SUB";
  kind: "off" | "demo" | "sidecar" | "user";
  demoLang?: "en" | "es" | "ass";
  cues?: Cue[];
  sourceName?: string;
}

type SubSize = "Small" | "Normal" | "Large" | "Huge";
type SubColor = "White" | "Amber" | "Yellow";

export function parseSubs(src: string): Cue[] {
  const clean = src.replace(/^\uFEFF/, "").replace(/\r/g, "");
  const t = (s: string) => {
    const parts = s.trim().replace(",", ".").split(":").map(parseFloat);
    if (parts.some((n) => Number.isNaN(n))) return NaN;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  };
  if (/^Dialogue:/m.test(clean)) {
    return clean
      .split("\n")
      .filter((l) => l.startsWith("Dialogue:"))
      .map((l) => {
        const p = l.slice(9).split(",");
        return {
          a: t(p[1]),
          b: t(p[2]),
          text: p.slice(9).join(",").replace(/\{[^}]*\}/g, "").replace(/\\[Nn]/g, "\n"),
        };
      })
      .filter((c) => !Number.isNaN(c.a) && !Number.isNaN(c.b) && c.text.trim().length > 0);
  }
  const microLines = clean.split("\n").filter((l) => /^\{\d+\}\{\d+\}/.test(l.trim()));
  if (microLines.length > 0 && !clean.includes("-->")) {
    const fps = 23.976;
    return microLines
      .map((l) => {
        const m = l.trim().match(/^\{(\d+)\}\{(\d+)\}(.*)$/);
        if (!m) return null;
        return {
          a: parseInt(m[1], 10) / fps,
          b: parseInt(m[2], 10) / fps,
          text: m[3].replace(/\|/g, "\n").replace(/\{[^}]*\}/g, "").trim(),
        };
      })
      .filter((c): c is Cue => !!c && c.text.length > 0);
  }
  return clean
    .split("\n\n")
    .flatMap((block) => {
      const lines = block.split("\n");
      const i = lines.findIndex((l) => l.includes("-->"));
      if (i < 0) return [];
      const [aStr, bStr] = lines[i].split("-->");
      const a = t(aStr);
      const b = t(bStr.trim().split(" ")[0]);
      const text = lines
        .slice(i + 1)
        .join("\n")
        .replace(/<[^>]+>/g, "")
        .trim();
      return !Number.isNaN(a) && !Number.isNaN(b) && text ? [{ a, b, text }] : [];
    });
}

const DEMO_LINES: Record<string, string[]> = {
  en: [
    "The signal is older than we thought.",
    "Then we follow it out past the last relay.",
    "Every hour down there costs us years up here.",
    "So we make each minute count.",
  ],
  es: [
    "La señal es más antigua de lo que creíamos.",
    "Entonces la seguimos más allá del último relé.",
    "Cada hora allí abajo nos cuesta años aquí.",
    "Así que aprovechemos cada minuto.",
  ],
  ass: [
    "[ SURFACE — 130% GRAVITY ]",
    "[ TELEMETRY LINK RESTORED ]",
    "[ TIDE ALERT ]",
    "[ RETURN TO LANDER ]",
  ],
};

const AUDIO_TRACKS: AudioTrack[] = [
  { id: "en-atmos", label: "English · Atmos 7.1", language: "English", codec: "Atmos", channels: "7.1" },
  { id: "en-stereo", label: "English · Stereo", language: "English", codec: "AAC", channels: "Stereo" },
  { id: "es-eac3", label: "Español · EAC3 5.1", language: "Español", codec: "EAC3", channels: "5.1" },
  { id: "commentary", label: "Commentary · Stereo", language: "Commentary", codec: "AAC", channels: "Stereo" },
  { id: "off", label: "Disable audio track", language: "Off", disabled: true },
];

const BASE_SUB_TRACKS: SubTrack[] = [
  { id: "off", label: "Disable", short: "Off", kind: "off" },
  { id: "en-srt", label: "English · SRT", short: "English · SRT", format: "SRT", kind: "demo", demoLang: "en" },
  { id: "es-vtt", label: "Español · VTT", short: "Español · VTT", format: "VTT", kind: "demo", demoLang: "es" },
  { id: "signs-ass", label: "Signs · ASS", short: "Signs · ASS", format: "ASS", kind: "demo", demoLang: "ass" },
];

const SUB_SIZE_OPTIONS: SubSize[] = ["Small", "Normal", "Large", "Huge"];
const SUB_SIZE_CSS: Record<SubSize, string> = {
  Small: "1.3rem",
  Normal: "1.75rem",
  Large: "2.2rem",
  Huge: "2.75rem",
};

const SUB_COLOR_OPTIONS: SubColor[] = ["White", "Amber", "Yellow"];
const SUB_COLOR_HEX: Record<SubColor, string> = {
  White: "#FFFFFF",
  Amber: "#E5A952",
  Yellow: "#FDE047",
};

const ASPECTS = ["Fit", "Fill/Crop", "16:9", "4:3", "2.39:1", "1:1"] as const;
const SPEEDS = [0.25, 0.5, 1, 1.25, 1.5, 2, 4];
const VOLS = [100, 125, 150, 200, 50];
const cycle = <T,>(arr: readonly T[], v: T) => arr[(arr.indexOf(v) + 1) % arr.length];

function detectSubFormat(name: string): "SRT" | "VTT" | "ASS" | "SUB" {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "vtt") return "VTT";
  if (ext === "ass" || ext === "ssa") return "ASS";
  if (ext === "sub") return "SUB";
  return "SRT";
}

function fmtDelay(ms: number) {
  return `${ms > 0 ? "+" : ""}${ms} ms`;
}

/** Smooth 60fps offline Canvas cinema stream with starfield/horizon parallax, color grading, and live timecode. */
function CinemaCanvas({
  seed,
  time,
  dur,
  playing,
  title,
  trackLabel,
}: {
  seed: string;
  time: number;
  dur: number;
  playing: boolean;
  title: string;
  trackLabel: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef(time);
  const playingRef = useRef(playing);
  timeRef.current = time;
  playingRef.current = playing;

  const stars = useMemo(() => {
    const r = rng(hash32(seed + "-cinema"));
    return Array.from({ length: 140 }, () => ({
      x: r(),
      y: r() * 0.68,
      z: 0.25 + r() * 0.95,
      size: 0.6 + r() * 1.9,
      alpha: 0.25 + r() * 0.7,
    }));
  }, [seed]);

  const palette = useMemo(() => {
    const idx = hash32(seed) % 4;
    return (
      [
        { skyTop: "#06080f", skyMid: "#1e273c", horizon: "#c98b44", glow: "rgba(229,169,82,0.52)" },
        { skyTop: "#08060d", skyMid: "#2c1b29", horizon: "#d4754a", glow: "rgba(224,132,78,0.48)" },
        { skyTop: "#040c10", skyMid: "#102d34", horizon: "#6eb5a8", glow: "rgba(110,198,176,0.42)" },
        { skyTop: "#070910", skyMid: "#1c2334", horizon: "#9cb0ce", glow: "rgba(164,186,218,0.38)" },
      ][idx]
    );
  }, [seed]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      const t = timeRef.current;

      // Sky & dynamic color-graded lighting
      const pulse = 0.5 + 0.5 * Math.sin(t * 0.14);
      const sky = ctx.createLinearGradient(0, 0, 0, h * 0.78);
      sky.addColorStop(0, palette.skyTop);
      sky.addColorStop(0.62, palette.skyMid);
      sky.addColorStop(1, palette.horizon);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      // Drifting layered starfield parallax
      for (const s of stars) {
        const px = ((s.x + t * 0.0022 * s.z) % 1.0) * w;
        const py = s.y * h + Math.sin(t * 0.18 + s.x * 12) * 2.5 * s.z;
        const twinkle = 0.65 + 0.35 * Math.sin(t * 1.4 * s.z + s.x * 50);
        ctx.fillStyle = `rgba(255,248,232,${s.alpha * twinkle})`;
        ctx.beginPath();
        ctx.arc(px, py, s.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // Warm horizon sun / planetary rim glow
      const sx = w * (0.48 + Math.sin(t * 0.04) * 0.14);
      const sy = h * (0.64 + Math.cos(t * 0.05) * 0.04);
      const sunGlow = ctx.createRadialGradient(sx, sy, 8, sx, sy, w * (0.28 + pulse * 0.04));
      sunGlow.addColorStop(0, "rgba(255,244,218,0.88)");
      sunGlow.addColorStop(0.18, palette.glow);
      sunGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = sunGlow;
      ctx.fillRect(0, 0, w, h);

      // Distant orbital ring arc
      ctx.save();
      ctx.translate(w * 0.7, h * 0.24);
      ctx.rotate(-0.22);
      ctx.strokeStyle = "rgba(255,238,204,0.16)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.26, h * 0.07, 0, 0.15, Math.PI - 0.15);
      ctx.stroke();
      ctx.restore();

      // Multi-layer parallax mountain / ocean horizon silhouettes
      for (let layer = 0; layer < 4; layer++) {
        const yBase = h * (0.6 + layer * 0.095);
        const speed = 0.025 + layer * 0.032;
        const shade = Math.max(5, 22 - layer * 5);
        ctx.fillStyle = `rgba(${shade}, ${shade + 1}, ${shade + 5}, ${0.58 + layer * 0.14})`;
        ctx.beginPath();
        ctx.moveTo(0, h);
        for (let x = 0; x <= w; x += 12) {
          const nx = x / w;
          const wave =
            Math.sin(nx * (3.2 + layer) + t * speed) * (18 - layer * 2.5) +
            Math.cos(nx * (7.5 + layer * 2) - t * speed * 0.7) * (8 - layer);
          ctx.lineTo(x, yBase + wave);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
      }

      // Shimmering ocean reflection path
      const refl = ctx.createLinearGradient(0, h * 0.68, 0, h);
      refl.addColorStop(0, "rgba(229,169,82,0.14)");
      refl.addColorStop(1, "rgba(4,5,8,0.85)");
      ctx.fillStyle = refl;
      ctx.fillRect(0, h * 0.68, w, h * 0.32);

      // Subtle filmic vignette
      const vg = ctx.createRadialGradient(w / 2, h / 2, h * 0.28, w / 2, h / 2, w * 0.64);
      vg.addColorStop(0, "rgba(0,0,0,0)");
      vg.addColorStop(1, "rgba(0,0,0,0.58)");
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, w, h);

      // Subtle cinema stream telemetry & live SMPTE timecode
      const fps = 24;
      const frame = Math.floor((t % 1) * fps);
      const tc = `${fmtTime(t)}:${String(frame).padStart(2, "0")}`;
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      ctx.font = "600 13px 'JetBrains Mono Variable', ui-monospace, monospace";
      ctx.textAlign = "right";
      ctx.fillText(`OFFLINE CINEMA · 4K HDR · ${tc}`, w - 28, 30);
      ctx.textAlign = "left";
      ctx.fillText(`${title.toUpperCase()} · ${playingRef.current ? "PLAY" : "PAUSED"} · ${trackLabel}`, 28, 30);

      // Thin progress indicator line along bottom edge
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(0, h - 2, w, 2);
      ctx.fillStyle = "rgba(229,169,82,0.55)";
      ctx.fillRect(0, h - 2, w * Math.min(1, dur ? t / dur : 0), 2);

      raf = window.requestAnimationFrame(draw);
    };

    raf = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(raf);
  }, [palette, stars, title, trackLabel, dur]);

  return <canvas ref={ref} width={1280} height={720} className="h-full w-full object-cover" />;
}

/** Real Web Audio ambient cinema soundtrack for offline demo videos (respects volume boost, global volume, mute, & positive delay). */
function useCinemaAudio(active: boolean, playing: boolean, muted: boolean, volPct: number, delayMs: number, seed: string) {
  const globalVol = ui.use().volume;
  const ctxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const delayRef = useRef<DelayNode | null>(null);

  useEffect(() => {
    if (!active) return;
    let timer: number | null = null;
    try {
      const c = new AudioContext();
      const d = c.createDelay(5);
      d.delayTime.value = 0;
      const g = c.createGain();
      const lp = c.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 520;
      g.gain.value = 0.0001;
      lp.connect(d);
      d.connect(g);
      g.connect(c.destination);
      ctxRef.current = c;
      delayRef.current = d;
      gainRef.current = g;

      const baseNote = 55 * Math.pow(2, (hash32(seed) % 5) / 12);
      const oscs = [1, 1.5, 2].map((mult, idx) => {
        const o = c.createOscillator();
        const og = c.createGain();
        o.type = idx === 0 ? "sine" : "triangle";
        o.frequency.value = baseNote * mult;
        o.detune.value = idx === 2 ? 4 : idx === 1 ? -3 : 0;
        og.gain.value = idx === 0 ? 0.14 : 0.045;
        o.connect(og);
        og.connect(lp);
        o.start();
        return o;
      });

      timer = window.setInterval(() => {
        if (!c) return;
        lp.frequency.setTargetAtTime(420 + Math.sin(c.currentTime * 0.25) * 180, c.currentTime, 0.35);
      }, 400);

      return () => {
        if (timer) window.clearInterval(timer);
        oscs.forEach((o) => {
          try {
            o.stop();
          } catch {
            /* ignore */
          }
        });
        c.close().catch(() => {});
        ctxRef.current = null;
        delayRef.current = null;
        gainRef.current = null;
      };
    } catch {
      return undefined;
    }
  }, [active, seed]);

  useEffect(() => {
    const c = ctxRef.current;
    const g = gainRef.current;
    const d = delayRef.current;
    if (!c || !g) return;
    if (playing && !muted) c.resume().catch(() => {});
    if (d) d.delayTime.setTargetAtTime(Math.max(0, Math.min(5, delayMs / 1000)), c.currentTime, 0.04);
    const target = playing && !muted ? (globalVol / 100) * (volPct / 100) * 0.32 : 0.0001;
    g.gain.setTargetAtTime(target, c.currentTime, 0.08);
  }, [playing, muted, volPct, delayMs, globalVol]);
}

/** Focused VLC-style translucent dark dialog scoped to intercept D-pad & Escape without closing the player. */
function VlcDialog({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useRemote("back", onClose, true);
  useRemote("menu", onClose, true);

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (panelRef.current) focusFirst(panelRef.current);
    }, 24);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div
      data-scope
      className="pointer-events-auto absolute inset-0 z-50 flex items-end justify-center bg-black/55 p-[2rem] pb-[3.2rem] backdrop-blur-[2px] md:items-center md:pb-[2rem]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="rise flex max-h-[82vh] w-[35rem] max-w-full flex-col overflow-hidden rounded-[1.25rem] border border-white/15 bg-[#0b0d12]/92 text-white shadow-[0_24px_70px_rgba(0,0,0,0.75)] backdrop-blur-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-white/10 px-[1.5rem] pt-[1.2rem] pb-[0.95rem]">
          <div className="min-w-0">
            <h2 className="truncate text-[1.28rem] font-bold tracking-tight text-white">{title}</h2>
            {subtitle && <p className="mt-0.5 truncate text-[0.84rem] text-white/55">{subtitle}</p>}
          </div>
          <Btn sm onClick={onClose} aria-label={`Close ${title}`}>
            <X size={14} /> Close
          </Btn>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-[1.1rem] py-[0.85rem]">{children}</div>
      </div>
    </div>
  );
}

function RadioRow({
  selected,
  primary,
  meta,
  badge,
  onSelect,
}: {
  selected: boolean;
  primary: string;
  meta?: string;
  badge?: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-autofocus={selected || undefined}
      onClick={onSelect}
      className={`f-row flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-start transition-colors ${
        selected ? "bg-[#E5A952]/14 text-white" : "text-white/85 hover:bg-white/[0.06]"
      }`}
    >
      <span
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
          selected ? "border-[#E5A952] bg-[#E5A952]" : "border-white/35 bg-transparent"
        }`}
      >
        {selected && <Check size={12} strokeWidth={3} className="text-[#090A0D]" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[1rem] font-semibold">{primary}</span>
        {meta && <span className="block truncate text-[0.8rem] text-white/50">{meta}</span>}
      </span>
      {badge && (
        <span
          className={`mono shrink-0 rounded-md px-2 py-0.5 text-[0.72rem] font-semibold tracking-wide ${
            selected ? "bg-[#E5A952]/25 text-[#E5A952]" : "bg-white/10 text-white/65"
          }`}
        >
          {badge}
        </span>
      )}
    </button>
  );
}

function DelayControl({
  label,
  valueMs,
  onChange,
}: {
  label: string;
  valueMs: number;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5">
      <div className="min-w-0">
        <div className="text-[0.86rem] font-semibold text-white/90">{label}</div>
        <div className="mono text-[0.82rem] text-[#E5A952]">{fmtDelay(valueMs)}</div>
      </div>
      <div className="flex items-center gap-1.5">
        <Btn sm onClick={() => onChange(valueMs - 50)} aria-label={`Decrease ${label} by 50ms`}>
          −50ms
        </Btn>
        <Btn sm onClick={() => onChange(valueMs + 50)} aria-label={`Increase ${label} by 50ms`}>
          +50ms
        </Btn>
        <Btn sm disabled={valueMs === 0} onClick={() => onChange(0)} aria-label={`Reset ${label}`}>
          <RotateCcw size={13} /> Reset
        </Btn>
      </div>
    </div>
  );
}

export function VideoPlayer() {
  const p = player.use();
  return p.id && get(p.id) ? <Player key={`${p.id}-${p.nonce}`} id={p.id} /> : null;
}

function Player({ id }: { id: string }) {
  const { mode, startAt } = player.use();
  const { remote } = theme.use();
  const globalVol = ui.use().volume;
  const full = mode === "full";
  const node = get(id)!;
  const blobUrl = useMemo(() => (node.blob ? URL.createObjectURL(node.blob) : undefined), [node.blob]);
  useEffect(() => () => { if (blobUrl) URL.revokeObjectURL(blobUrl); }, [blobUrl]);
  const src = blobUrl ?? node.url ?? (node.realPath && isNativeRuntime() ? localFileStreamUrl(node.realPath) : undefined);
  const saved = resume.get().pos[id];
  const init = startAt ?? (saved && saved.p < saved.d - 5 ? saved.p : 0);
  const video = useRef<HTMLVideoElement>(null);
  const audioBtnRef = useRef<HTMLButtonElement>(null);
  const subBtnRef = useRef<HTMLButtonElement>(null);
  const subInputRef = useRef<HTMLInputElement>(null);

  const [time, setTime] = useState(init);
  const [dur, setDur] = useState(src ? 0 : (saved?.d ?? (id === "interstellar" ? 8880 : 5400)));
  const [playing, setPlaying] = useState(true);
  const [osd, setOsd] = useState(true);
  const [aspect, setAspect] = useState<(typeof ASPECTS)[number]>("Fit");
  const [speed, setSpeed] = useState(1);
  const [vol, setVol] = useState(100);
  const [audioTrackId, setAudioTrackId] = useState(AUDIO_TRACKS[0].id);
  const [audioDelay, setAudioDelay] = useState(0);
  const [subTrackId, setSubTrackId] = useState(BASE_SUB_TRACKS[1].id);
  const [subDelay, setSubDelay] = useState(0);
  const [subSize, setSubSize] = useState<SubSize>(() => load<SubSize>("ov.subSize", "Normal"));
  const [subColor, setSubColor] = useState<SubColor>(() => load<SubColor>("ov.subColor", "White"));
  const [dialog, setDialog] = useState<"audio" | "subs" | null>(null);
  const [sidecarSubs, setSidecarSubs] = useState<SubTrack[]>([]);
  const [userSubs, setUserSubs] = useState<SubTrack[]>([]);
  const [ab, setAb] = useState<{ a?: number; b?: number }>({});
  const marks = resume.use().marks[id] ?? [];
  const idle = useRef<number>(0);
  const gain = useRef<GainNode | null>(null);
  const delayNode = useRef<DelayNode | null>(null);
  const audioCtx = useRef<AudioContext | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);

  const audioTrack = useMemo(
    () => AUDIO_TRACKS.find((t) => t.id === audioTrackId) ?? AUDIO_TRACKS[0],
    [audioTrackId],
  );
  const audioMuted = !!audioTrack.disabled;

  const allSubTracks = useMemo(
    () => [...BASE_SUB_TRACKS, ...sidecarSubs, ...userSubs],
    [sidecarSubs, userSubs],
  );
  const activeSub = useMemo(
    () => allSubTracks.find((t) => t.id === subTrackId) ?? BASE_SUB_TRACKS[0],
    [allSubTracks, subTrackId],
  );

  useEffect(() => {
    save("ov.subSize", subSize);
  }, [subSize]);

  useEffect(() => {
    save("ov.subColor", subColor);
  }, [subColor]);

  useCinemaAudio(!src, playing, audioMuted, vol, audioDelay, node.artSeed ?? node.name);

  useEffect(() => {
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [src]);

  useEffect(() => {
    return () => {
      audioCtx.current?.close().catch(() => {});
      audioCtx.current = null;
      gain.current = null;
      delayNode.current = null;
    };
  }, []);

  const fileSubs = useMemo(() => {
    const stem = node.name.replace(/\.[^.]+$/, "");
    return children(node.parent ?? "").filter(
      (c) => ["srt", "vtt", "ass", "sub"].some((e) => c.name.toLowerCase().endsWith("." + e)) && c.name.startsWith(stem),
    );
  }, [node.name, node.parent]);

  useEffect(() => {
    let cancelled = false;
    const loadSidecars = async () => {
      const loaded: SubTrack[] = [];
      for (const f of fileSubs) {
        if (!f.blob) continue;
        try {
          const text = await f.blob.text();
          const cues = parseSubs(text);
          const format = detectSubFormat(f.name);
          loaded.push({
            id: `sidecar:${f.id}`,
            label: `${f.name}`,
            short: format,
            format,
            kind: "sidecar",
            cues,
            sourceName: f.name,
          });
        } catch {
          /* ignore unreadable sidecar */
        }
      }
      if (!cancelled) setSidecarSubs(loaded);
    };
    void loadSidecars();
    return () => {
      cancelled = true;
    };
  }, [fileSubs]);

  const handleLoadSubFile = async (file: File) => {
    try {
      const text = await file.text();
      const cues = parseSubs(text);
      const format = detectSubFormat(file.name);
      const trackId = `user:${file.name}:${Date.now()}`;
      const entry: SubTrack = {
        id: trackId,
        label: file.name,
        short: file.name.length > 20 ? `${format} · ${file.name.slice(0, 14)}…` : file.name,
        format,
        kind: "user",
        cues,
        sourceName: file.name,
      };
      setUserSubs((prev) => [...prev, entry]);
      setSubTrackId(trackId);
      toast(`Loaded ${file.name} (${cues.length} cues)`);
    } catch {
      toast(`Could not parse subtitle file: ${file.name}`);
    }
  };

  const seek = (t: number) => {
    const v = Math.max(0, Math.min(t, dur || 0));
    if (video.current) video.current.currentTime = v;
    setTime(v);
  };
  const timeRef = useRef(time);
  timeRef.current = time;
  const durRef = useRef(dur);
  durRef.current = dur;

  /* Smooth clock for offline cinema titles */
  useEffect(() => {
    if (src || !playing) return;
    const t = window.setInterval(() => setTime((x) => Math.min(x + 0.1 * speed, durRef.current)), 100);
    return () => window.clearInterval(t);
  }, [src, playing, speed]);

  useEffect(() => {
    if (ab.a != null && ab.b != null && time >= ab.b) seek(ab.a);
  }, [time, ab.a, ab.b]);

  useEffect(() => {
    const t = window.setInterval(() => durRef.current && savePos(id, timeRef.current, durRef.current), 2000);
    return () => {
      window.clearInterval(t);
      if (durRef.current) savePos(id, timeRef.current, durRef.current);
    };
  }, [id]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (playing) v.play().catch(() => setPlaying(false));
    else v.pause();
    v.playbackRate = speed;
  }, [playing, speed, src]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.muted = audioMuted;
    const eff = (globalVol / 100) * (vol / 100);
    v.volume = Math.min(1, eff);
    if ((eff > 1 || audioDelay > 0) && node.blob && !gain.current) {
      try {
        const c = new AudioContext();
        const d = c.createDelay(5);
        const g = c.createGain();
        c.createMediaElementSource(v).connect(d).connect(g).connect(c.destination);
        audioCtx.current = c;
        delayNode.current = d;
        gain.current = g;
      } catch {
        /* ignore */
      }
    }
    if (delayNode.current && audioCtx.current) {
      delayNode.current.delayTime.setTargetAtTime(Math.max(0, Math.min(5, audioDelay / 1000)), audioCtx.current.currentTime, 0.04);
    }
    if (gain.current) gain.current.gain.value = audioMuted ? 0 : Math.max(1, eff);
  }, [vol, globalVol, audioMuted, audioDelay, node.blob]);

  const wake = () => {
    setOsd(true);
    clearTimeout(idle.current);
    if (!dialog) {
      idle.current = window.setTimeout(() => setOsd(false), 7000);
    }
  };

  useEffect(() => {
    if (!full) return;
    if (dialog) {
      setOsd(true);
      clearTimeout(idle.current);
    } else {
      clearTimeout(idle.current);
      idle.current = window.setTimeout(() => setOsd(false), 7000);
    }
  }, [dialog, full]);

  const closeDialog = (which: "audio" | "subs") => {
    setDialog(null);
    window.setTimeout(() => {
      const target = which === "audio" ? audioBtnRef.current : subBtnRef.current;
      target?.focus({ preventScroll: true });
    }, 24);
  };

  const opener = useRef(document.activeElement as HTMLElement | null);
  const restore = () =>
    setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      const o = opener.current;
      if (o?.isConnected && o !== document.body) o.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>("main [data-autofocus], main button")?.focus({ preventScroll: true });
    }, 30);

  useEffect(() => () => void restore(), []);

  useEffect(() => {
    if (!full) {
      setDialog(null);
      return;
    }
    wake();
    const t = setTimeout(() => root.current?.querySelector<HTMLElement>("[data-seek]")?.focus(), 60);
    return () => {
      clearTimeout(t);
      clearTimeout(idle.current);
      (document.activeElement as HTMLElement | null)?.blur();
      restore();
    };
  }, [full]);

  useEffect(() => {
    if (!full) return;
    const h = (e: KeyboardEvent) => {
      if (!osd && !dialog && (e.key.startsWith("Arrow") || e.key === "Enter")) {
        e.preventDefault();
        e.stopPropagation();
      }
      wake();
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [full, osd, dialog]);

  // Only allow player-level back/menu when no track dialog is open
  useRemote("back", () => closeVideo(), full && !dialog);
  useRemote("play", () => setPlaying((x) => !x), full && !dialog);
  useRemote("menu", () => player.set({ mode: "pip" }), full && !dialog);
  useRemote("rew", () => seek(timeRef.current - 10), full && !dialog);
  useRemote("ff", () => seek(timeRef.current + 10), full && !dialog);

  const cueTime = time + subDelay / 1000;
  const loopT = ((cueTime % 24) + 24) % 24;
  const demo = (lang: string) => {
    const slots = [
      [1, 5],
      [7, 11],
      [13, 18],
      [19, 23],
    ];
    const i = slots.findIndex(([a, b]) => loopT >= a && loopT <= b);
    return i >= 0 ? DEMO_LINES[lang][i] : "";
  };
  const subText =
    activeSub.kind === "off"
      ? ""
      : activeSub.cues
        ? (activeSub.cues.find((c) => cueTime >= c.a && cueTime <= c.b)?.text ?? "")
        : activeSub.demoLang
          ? demo(activeSub.demoLang)
          : "";

  const ratio = aspect === "16:9" ? 16 / 9 : aspect === "4:3" ? 4 / 3 : aspect === "2.39:1" ? 2.39 : aspect === "1:1" ? 1 : 0;
  const fit = aspect === "Fit" ? (src ? "contain" : "cover") : "cover";

  const media = src ? (
    <video
      ref={video}
      src={src}
      poster={id === "interstellar" ? hero : undefined}
      playsInline
      autoPlay
      className="h-full w-full"
      style={{ objectFit: fit }}
      onLoadedMetadata={(e) => {
        setDur(e.currentTarget.duration);
        e.currentTarget.currentTime = init < e.currentTarget.duration ? init : 0;
      }}
      onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
      onEnded={() => setPlaying(false)}
      onError={() => setError(true)}
    />
  ) : (
    <CinemaCanvas
      seed={node.artSeed ?? node.name}
      time={time}
      dur={dur}
      playing={playing}
      title={node.name.replace(/\.[^.]+$/, "")}
      trackLabel={audioMuted ? "AUDIO OFF" : audioTrack.language}
    />
  );

  const pct = dur ? (time / dur) * 100 : 0;
  const subStyle: React.CSSProperties = {
    fontSize: SUB_SIZE_CSS[subSize],
    color: SUB_COLOR_HEX[subColor],
    ...(activeSub.format === "ASS"
      ? { textShadow: "0 0 3px #000,0 0 3px #000,0 2px 6px rgba(0,0,0,.9)", letterSpacing: ".06em" }
      : activeSub.format === "VTT"
        ? { background: "rgba(0,0,0,.74)", borderRadius: 8 }
        : { textShadow: "0 2px 6px #000,0 0 2px #000" }),
  };

  return (
    <Layer>
      <div
        ref={root}
        data-scope={full || undefined}
        data-osd-hidden={full && !osd && !dialog ? "true" : undefined}
        className={
          full
            ? "pointer-events-auto absolute inset-0 z-30 bg-black text-white"
            : `pointer-events-auto absolute ${remote ? "right-[248px]" : "right-6"} bottom-6 z-20 h-[11.5rem] w-[20.5rem] overflow-hidden rounded-2xl border border-white/30 bg-black text-white shadow-2xl`
        }
        onMouseMove={full ? wake : undefined}
        dir="ltr"
      >
        <input
          ref={subInputRef}
          type="file"
          hidden
          accept=".srt,.vtt,.ass,.sub"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleLoadSubFile(f);
            e.target.value = "";
          }}
        />
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden">
          <div
            style={
              ratio
                ? { aspectRatio: ratio, height: ratio < 16 / 9 ? "100%" : undefined, width: ratio >= 16 / 9 ? "100%" : undefined }
                : { width: "100%", height: "100%" }
            }
            className="overflow-hidden"
          >
            {media}
          </div>
        </div>
        {error && (
          <div className="absolute inset-0 grid place-items-center bg-black/80 text-center text-[1rem]">
            This video file could not be decoded in this browser.
            <br />
            Try an MP4/WebM file or a demo cinema title.
          </div>
        )}
        {subText && full && (
          <div className="pointer-events-none absolute inset-x-0 z-10 text-center" style={{ bottom: osd ? "13.5rem" : "4rem" }}>
            <span className="inline-block max-w-[82%] whitespace-pre-line px-3 py-1 font-semibold leading-snug" style={subStyle}>
              {subText}
            </span>
          </div>
        )}
        {full ? (
          <div
            className="absolute inset-0 flex flex-col justify-between transition-opacity duration-300"
            style={{ opacity: osd ? 1 : 0 }}
          >
            <div className="flex items-start justify-between bg-gradient-to-b from-black/85 to-transparent px-[4rem] pt-[3rem] pb-[4.5rem]">
              <div>
                <div className="text-[1.7rem] font-bold">{node.name.replace(/\.[^.]+$/, "")}</div>
                <div className="mt-1 text-[0.95rem] text-white/65">
                  {src ? "Local video file" : "100% offline cinema stream (Canvas + Web Audio)"} ·{" "}
                  {audioMuted ? "Audio disabled" : audioTrack.label}
                  {audioDelay !== 0 && ` · Audio ${fmtDelay(audioDelay)}`}
                  {subDelay !== 0 && activeSub.kind !== "off" && ` · Sub ${fmtDelay(subDelay)}`}
                  {speed !== 1 && ` · ${speed}×`}
                </div>
              </div>
              <Btn onClick={closeVideo}>
                <X size={15} /> Close
              </Btn>
            </div>
            <div className="bg-gradient-to-t from-black/92 via-black/72 to-transparent px-[4rem] pt-[4rem] pb-[2.6rem]">
              <div className="mb-2 flex items-center gap-4">
                <span className="mono w-20 text-[1rem]">{fmtTime(time)}</span>
                <div
                  data-focus
                  data-seek
                  tabIndex={0}
                  role="slider"
                  aria-valuenow={Math.round(time)}
                  aria-label="Seek"
                  className="group relative h-5 flex-1 cursor-pointer"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    if (e.clientX) seek(((e.clientX - r.left) / r.width) * dur);
                    else setPlaying((x) => !x);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      root.current?.querySelector<HTMLElement>("[data-playbtn]")?.focus();
                    }
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                      e.preventDefault();
                      seek(time + (e.key === "ArrowLeft" ? -1 : 1) * (e.repeat ? 60 : 10));
                    }
                  }}
                >
                  <div className="absolute inset-x-0 top-2 h-1 rounded-full bg-white/25 group-focus:top-1.5 group-focus:h-2">
                    <div className="h-full rounded-full bg-white" style={{ width: `${pct}%` }} />
                    {ab.a != null && (
                      <div
                        className="absolute -top-1 h-4 bg-accent/50"
                        style={{
                          left: `${(ab.a / dur) * 100}%`,
                          width: `${(((ab.b ?? ab.a) - ab.a) / dur) * 100 || 0.4}%`,
                        }}
                      />
                    )}
                    {marks.map((m) => (
                      <div key={m} className="absolute -top-1 h-3 w-[3px] bg-accent" style={{ left: `${(m / dur) * 100}%` }} />
                    ))}
                  </div>
                  <div
                    className="absolute top-0 hidden h-5 w-5 -translate-x-1/2 rounded-full bg-white shadow group-focus:block"
                    style={{ left: `${pct}%` }}
                  />
                </div>
                <span className="mono w-20 text-end text-[1rem] text-white/70">-{fmtTime(dur - time)}</span>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Btn onClick={() => seek(time - 10)} aria-label="Rewind 10 seconds">
                  <Rewind size={15} /> 10
                </Btn>
                <Btn data-playbtn kind="solid" onClick={() => setPlaying(!playing)} aria-label="Play or pause">
                  {playing ? <Pause size={17} /> : <Play size={17} />}
                </Btn>
                <Btn onClick={() => seek(time + 30)} aria-label="Forward 30 seconds">
                  30 <FastForward size={15} />
                </Btn>
                <button
                  ref={audioBtnRef}
                  type="button"
                  className={`btn sm${dialog === "audio" || audioMuted ? " on" : ""}`}
                  aria-haspopup="dialog"
                  aria-expanded={dialog === "audio"}
                  onClick={() => setDialog("audio")}
                >
                  {audioMuted ? <VolumeX size={14} /> : <AudioLines size={14} />}
                  {audioMuted ? "Audio Off" : (audioTrack.label.split(" · ")[1] ?? audioTrack.label)}
                </button>
                <button
                  ref={subBtnRef}
                  type="button"
                  className={`btn sm${dialog === "subs" || activeSub.kind !== "off" ? " on" : ""}`}
                  aria-haspopup="dialog"
                  aria-expanded={dialog === "subs"}
                  onClick={() => setDialog("subs")}
                >
                  <Captions size={14} /> {activeSub.short}
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <Btn sm onClick={() => setAspect(cycle(ASPECTS, aspect))}>
                  <Crop size={14} /> {aspect}
                </Btn>
                <Btn sm onClick={() => setSpeed(cycle(SPEEDS, speed))}>
                  <Gauge size={14} /> {speed}×
                </Btn>
                <Btn
                  sm
                  on={ab.a != null}
                  onClick={() =>
                    setAb(ab.a == null ? { a: time } : ab.b == null ? { a: ab.a, b: Math.max(time, ab.a + 2) } : {})
                  }
                >
                  <Repeat size={14} />{" "}
                  {ab.a == null ? "A-B: set A" : ab.b == null ? "set B" : `Loop ${fmtTime(ab.a)}–${fmtTime(ab.b)}`}
                </Btn>
                <Btn sm onClick={() => setVol(cycle(VOLS, vol))}>
                  <Volume2 size={14} /> {vol}%{vol > 100 ? " boost" : ""}
                </Btn>
                <Btn
                  sm
                  onClick={() => {
                    resume.set((s) => ({
                      marks: { ...s.marks, [id]: [...new Set([...marks, Math.floor(time)])].sort((a, b) => a - b) },
                    }));
                    toast(`Bookmark saved at ${fmtTime(time)}`);
                  }}
                >
                  <Bookmark size={14} /> Bookmark
                </Btn>
                {marks.slice(-4).map((m) => (
                  <Btn key={m} sm onClick={() => seek(m)}>
                    <span className="mono">{fmtTime(m)}</span>
                  </Btn>
                ))}
                {isNativeRuntime() && (node.realPath || node.url) && (
                  <Btn
                    sm
                    onClick={() => {
                      const target = node.realPath || node.url || "";
                      if (!nativeOpenWith(target, "video/*")) toast("No external video player found");
                    }}
                  >
                    Open With
                  </Btn>
                )}
                <Btn sm onClick={() => player.set({ mode: "pip" })}>
                  <PictureInPicture2 size={14} /> PiP
                </Btn>
              </div>
            </div>
          </div>
        ) : (
          <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/90 to-transparent p-2">
            <Btn sm onClick={() => setPlaying(!playing)} aria-label="Play or pause">
              {playing ? <Pause size={13} /> : <Play size={13} />}
            </Btn>
            <span className="mono flex-1 text-[0.78rem]">{fmtTime(time)}</span>
            <Btn sm onClick={() => player.set({ mode: "full" })} aria-label="Expand">
              <Maximize2 size={13} />
            </Btn>
            <Btn sm onClick={closeVideo} aria-label="Close mini player">
              <Minimize2 size={13} />
            </Btn>
          </div>
        )}

        {full && dialog === "audio" && (
          <VlcDialog
            title="Audio track"
            subtitle="Select language, codec, delay, or jump to equalizer"
            onClose={() => closeDialog("audio")}
          >
            <div role="radiogroup" aria-label="Audio tracks" className="space-y-0.5">
              {AUDIO_TRACKS.map((t) => (
                <RadioRow
                  key={t.id}
                  selected={audioTrackId === t.id}
                  primary={t.label}
                  meta={t.disabled ? "Mute video audio output" : `${t.language} · ${t.codec} · ${t.channels}`}
                  badge={t.disabled ? "OFF" : t.channels}
                  onSelect={() => {
                    setAudioTrackId(t.id);
                    toast(t.disabled ? "Audio track disabled" : `Audio: ${t.label}`);
                    closeDialog("audio");
                  }}
                />
              ))}
            </div>

            <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
              <DelayControl label="Audio delay" valueMs={audioDelay} onChange={setAudioDelay} />

              <button
                type="button"
                onClick={() => {
                  setDialog(null);
                  player.set({ mode: "pip" });
                  go("Media", { view: "music", panel: "Equalizer" });
                  toast("Opened Media → Equalizer");
                }}
                className="f-row flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-start text-white/90 hover:bg-white/[0.08]"
              >
                <span className="flex items-center gap-2.5">
                  <SlidersHorizontal size={16} className="text-[#E5A952]" />
                  <span>
                    <span className="block text-[0.92rem] font-semibold">Equalizer</span>
                    <span className="block text-[0.78rem] text-white/50">Jump to Media → Equalizer (continues in PiP)</span>
                  </span>
                </span>
                <span className="mono text-[0.74rem] text-[#E5A952]">Open →</span>
              </button>
            </div>
          </VlcDialog>
        )}

        {full && dialog === "subs" && (
          <VlcDialog
            title="Subtitles"
            subtitle="Choose subtitle track, load file, adjust timing & style"
            onClose={() => closeDialog("subs")}
          >
            <div role="radiogroup" aria-label="Subtitle tracks" className="space-y-0.5">
              {allSubTracks.map((t) => {
                const meta =
                  t.kind === "off"
                    ? "Hide subtitles"
                    : t.kind === "user"
                      ? `Loaded file · ${t.cues?.length ?? 0} cues`
                      : t.kind === "sidecar"
                        ? `Sidecar file · ${t.cues?.length ?? 0} cues`
                        : `Built-in demo track`;
                return (
                  <RadioRow
                    key={t.id}
                    selected={subTrackId === t.id}
                    primary={t.label}
                    meta={meta}
                    badge={t.format ?? "OFF"}
                    onSelect={() => {
                      setSubTrackId(t.id);
                      toast(t.kind === "off" ? "Subtitles disabled" : `Subtitles: ${t.label}`);
                      closeDialog("subs");
                    }}
                  />
                );
              })}
            </div>

            <div className="mt-3 space-y-2.5 border-t border-white/10 pt-3">
              <button
                type="button"
                onClick={() => subInputRef.current?.click()}
                className="f-row flex w-full items-center justify-between gap-3 rounded-xl border border-dashed border-[#E5A952]/45 bg-[#E5A952]/[0.07] px-3.5 py-2.5 text-start text-white hover:bg-[#E5A952]/[0.14]"
              >
                <span className="flex items-center gap-2.5">
                  <Upload size={16} className="text-[#E5A952]" />
                  <span>
                    <span className="block text-[0.92rem] font-semibold">Select subtitle file…</span>
                    <span className="block text-[0.78rem] text-white/55">Load .SRT, .VTT, .ASS, or .SUB from device</span>
                  </span>
                </span>
                <span className="mono text-[0.72rem] text-[#E5A952]">Browse</span>
              </button>

              <DelayControl label="Subtitle delay" valueMs={subDelay} onChange={setSubDelay} />

              <div className="rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[0.86rem] font-semibold text-white/90">Subtitle appearance</span>
                  <span
                    className="rounded bg-black/70 px-2 py-0.5 font-semibold"
                    style={{
                      color: SUB_COLOR_HEX[subColor],
                      fontSize:
                        subSize === "Small" ? "0.78rem" : subSize === "Normal" ? "0.9rem" : subSize === "Large" ? "1.02rem" : "1.14rem",
                    }}
                  >
                    Sample Abc
                  </span>
                </div>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-12 text-[0.78rem] text-white/55">Size</span>
                    {SUB_SIZE_OPTIONS.map((sz) => (
                      <Btn key={sz} sm kind={subSize === sz ? "solid" : undefined} onClick={() => setSubSize(sz)}>
                        {sz}
                      </Btn>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="w-12 text-[0.78rem] text-white/55">Color</span>
                    {SUB_COLOR_OPTIONS.map((c) => (
                      <Btn key={c} sm kind={subColor === c ? "solid" : undefined} onClick={() => setSubColor(c)}>
                        <span
                          className="h-2.5 w-2.5 rounded-full border border-black/30"
                          style={{ backgroundColor: SUB_COLOR_HEX[c] }}
                        />
                        {c}
                      </Btn>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </VlcDialog>
        )}
      </div>
    </Layer>
  );
}
