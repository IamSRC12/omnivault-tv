import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AudioLines,
  Gauge,
  Heart,
  ListMusic,
  Minimize2,
  Moon,
  Pause,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersVertical,
  Type,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Btn, Layer, Ltr } from "@/components/ui";
import { hash32 } from "@/lib/art";
import { focusFirst, useRemote } from "@/lib/dpad";
import { isNativeRuntime, nativeOpenWith } from "@/lib/native";
import { adjustVolume, toast, ui } from "@/lib/store";
import { children, get, type VNode } from "@/lib/vfs";
import { ext, fmtTime } from "@/lib/util";
import {
  BANDS,
  cycleRepeat,
  EQ_PRESETS,
  getSpectrum,
  minimizeAudio,
  music,
  playMusic,
  seekMusic,
  setBass,
  setEq,
  setRate,
  step,
  stopMusic,
  toggleEqBypass,
  toggleFavorite,
  toggleMusic,
  toggleShuffle,
} from "./engine";

type VizStyle = "Bars" | "Wave" | "Radial";
const VIZ_STYLES: VizStyle[] = ["Bars", "Wave", "Radial"];
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const GRADIENTS = [
  "linear-gradient(135deg,#1c2436,#6e4b25)",
  "linear-gradient(135deg,#251924,#7c4236)",
  "linear-gradient(135deg,#0f2329,#28585b)",
  "linear-gradient(135deg,#191d30,#464d6d)",
];

const cleanTitle = (n: VNode) => n.name.replace(/\.[^.]+$/, "");

function parseLrc(t: string) {
  return t.split("\n").flatMap((l) => {
    const m = l.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)/);
    return m ? [{ t: +m[1] * 60 + +m[2], text: m[3] }] : [];
  });
}

function StageVisualizer({ style, trackName }: { style: VizStyle; trackName: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const playing = music.use().playing;
  const artBg = GRADIENTS[hash32(trackName) % GRADIENTS.length];
  const initial = trackName.slice(0, 1).toUpperCase();

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const buf = new Uint8Array(64);
    const peaks = new Float32Array(48);
    let raf = 0;
    let phase = 0;

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      getSpectrum(buf);
      phase += playing ? 0.045 : 0.008;

      if (style === "Bars") {
        const bars = 40;
        const gap = 8;
        const bw = Math.max(6, (w - gap * (bars - 1)) / bars);
        const cy = h * 0.54;
        const maxHalf = h * 0.4;
        for (let i = 0; i < bars; i++) {
          const bin = Math.min(buf.length - 1, Math.floor((i / bars) * 44));
          const val = playing ? buf[bin] / 255 : 0.05;
          peaks[i] = val > peaks[i] ? val : Math.max(val, peaks[i] - 0.022);
          const bh = Math.max(4, val * maxHalf);
          const x = i * (bw + gap);

          // Upper + mirrored lower bar
          const grad = ctx.createLinearGradient(0, cy - bh, 0, cy + bh);
          grad.addColorStop(0, "rgba(255,255,255,0.92)");
          grad.addColorStop(0.5, "rgba(229,169,82,0.95)");
          grad.addColorStop(1, "rgba(229,169,82,0.28)");
          ctx.fillStyle = playing ? grad : "rgba(255,255,255,0.14)";
          ctx.beginPath();
          ctx.roundRect(x, cy - bh, bw, bh, 4);
          ctx.fill();

          ctx.globalAlpha = 0.35;
          ctx.beginPath();
          ctx.roundRect(x, cy + 4, bw, bh * 0.62, 4);
          ctx.fill();
          ctx.globalAlpha = 1;

          // Falling peak cap
          if (playing && peaks[i] > 0.08) {
            ctx.fillStyle = "rgba(255,255,255,0.8)";
            ctx.fillRect(x, cy - peaks[i] * maxHalf - 6, bw, 3);
          }
        }
      } else if (style === "Wave") {
        const mid = h * 0.52;
        const drawRibbon = (ampScale: number, color: string, lw: number, offset: number) => {
          ctx.beginPath();
          for (let i = 0; i <= 63; i++) {
            const x = (i / 63) * w;
            const energy = playing ? buf[i] / 255 : 0.05;
            const wave = Math.sin(i * 0.28 + phase + offset) * energy * h * ampScale;
            const y = mid + wave;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = color;
          ctx.lineWidth = lw;
          ctx.lineCap = "round";
          ctx.stroke();
        };
        drawRibbon(0.36, "rgba(229,169,82,0.9)", 5, 0);
        drawRibbon(0.24, "rgba(255,255,255,0.78)", 3, 1.4);
        drawRibbon(0.18, "rgba(229,169,82,0.35)", 2, 2.8);
      } else {
        // Radial glowing pulse ring around center artwork area
        const cx = w / 2;
        const cy = h / 2;
        const baseR = Math.min(w, h) * 0.28;
        const spokes = 48;
        let bassAvg = 0;
        for (let i = 0; i < 8; i++) bassAvg += buf[i];
        bassAvg = playing ? bassAvg / (8 * 255) : 0;

        // Soft ambient glow ring
        const glow = ctx.createRadialGradient(cx, cy, baseR * 0.6, cx, cy, baseR * (1.35 + bassAvg * 0.35));
        glow.addColorStop(0, "rgba(229,169,82,0.28)");
        glow.addColorStop(1, "rgba(229,169,82,0)");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, baseR * (1.35 + bassAvg * 0.35), 0, Math.PI * 2);
        ctx.fill();

        for (let i = 0; i < spokes; i++) {
          const ang = (i / spokes) * Math.PI * 2 + phase * 0.2;
          const bin = Math.floor((i / spokes) * 40);
          const v = playing ? buf[bin] / 255 : 0.06;
          const len = 8 + v * Math.min(w, h) * 0.17;
          const x1 = cx + Math.cos(ang) * baseR;
          const y1 = cy + Math.sin(ang) * baseR;
          const x2 = cx + Math.cos(ang) * (baseR + len);
          const y2 = cy + Math.sin(ang) * (baseR + len);
          ctx.strokeStyle = i % 3 === 0 ? "rgba(255,255,255,0.88)" : "rgba(229,169,82,0.92)";
          ctx.lineWidth = 5;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      }

      if (playing) raf = window.requestAnimationFrame(draw);
    };

    draw();
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [style, playing]);

  return (
    <div className="relative flex h-full w-full items-center justify-center">
      <canvas ref={ref} width={1200} height={460} className="h-full max-h-[26rem] w-full max-w-[72rem]" aria-label="Live audio visualizer" />
      {style === "Radial" && (
        <div
          className="pointer-events-none absolute flex h-[11.2rem] w-[11.2rem] items-center justify-center rounded-full border border-white/15 text-[4.5rem] font-bold text-white/90 shadow-2xl"
          style={{ background: artBg }}
        >
          {initial}
        </div>
      )}
    </div>
  );
}

function EqMiniSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const clamp = (v: number) => Math.max(-12, Math.min(12, v));
  const pct = ((value + 12) / 24) * 100;
  return (
    <div className="flex h-full flex-col items-center gap-1">
      <span className="mono text-[0.7rem] text-ink2">
        {value > 0 ? "+" : ""}
        {value}
      </span>
      <div
        data-focus
        tabIndex={0}
        role="slider"
        aria-label={`${label} gain`}
        aria-valuenow={value}
        aria-valuemin={-12}
        aria-valuemax={12}
        className="relative min-h-0 w-[1.8rem] flex-1 cursor-pointer rounded-md focus:bg-fill focus:ring-2 focus:ring-ring"
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            onChange(clamp(value + (e.key === "ArrowUp" ? 1 : -1)));
          }
        }}
      >
        <div className="absolute inset-y-1 left-1/2 w-1 -translate-x-1/2 rounded-full bg-fill">
          <div className="absolute inset-x-0 bottom-0 rounded-full bg-accent" style={{ height: `${pct}%` }} />
          <div className="absolute left-1/2 h-2.5 w-4 -translate-x-1/2 translate-y-1/2 rounded-full bg-ink" style={{ bottom: `${pct}%` }} />
        </div>
      </div>
      <span className="mono text-[0.65rem] text-muted">{label}</span>
    </div>
  );
}

export function AudioPlayer() {
  const m = music.use();
  if (m.mode !== "full") return null;
  const cur = get(m.queue[m.index]);
  if (!cur) return null;
  return <AudioPlayerHost cur={cur} />;
}

function AudioPlayerHost({ cur }: { cur: VNode }) {
  const m = music.use();
  const vol = ui.use().volume;
  const [viz, setViz] = useState<VizStyle>("Bars");
  const [showLyrics, setShowLyrics] = useState(false);
  const [drawer, setDrawer] = useState<null | "eq" | "queue">(null);
  const [lrcLines, setLrcLines] = useState<{ t: number; text: string }[]>([]);
  const [mutedPrev, setMutedPrev] = useState(80);
  const rootRef = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null);

  useEffect(() => {
    const t = setTimeout(() => {
      if (rootRef.current && !rootRef.current.contains(document.activeElement)) {
        focusFirst(rootRef.current);
      }
    }, 40);
    const p = prevFocus.current;
    return () => {
      clearTimeout(t);
      setTimeout(() => p?.isConnected && p.focus({ preventScroll: true }), 0);
    };
  }, []);

  useEffect(() => {
    const title = cleanTitle(cur);
    const lrc = cur.parent ? children(cur.parent).find((c) => c.name === `${title}.lrc`) : undefined;
    if (lrc) {
      void (lrc.text != null ? Promise.resolve(lrc.text) : lrc.blob?.text() ?? Promise.resolve("")).then((t) => setLrcLines(parseLrc(t)));
    } else {
      setLrcLines([]);
    }
  }, [cur.id, cur.parent]);

  useRemote("back", () => {
    if (drawer) {
      setDrawer(null);
      return;
    }
    if (music.get().playing) minimizeAudio();
    else stopMusic();
  });
  useRemote("play", toggleMusic);
  useRemote("rew", () => seekMusic(music.get().time - 10));
  useRemote("ff", () => seekMusic(music.get().time + 10));

  useEffect(() => {
    const onHw = (e: KeyboardEvent) => {
      if (e.key === "MediaTrackNext") step(1);
      else if (e.key === "MediaTrackPrevious") step(-1);
    };
    window.addEventListener("keydown", onHw);
    return () => window.removeEventListener("keydown", onHw);
  }, []);

  const isFav = m.favorites.includes(cur.id);
  const dur = Math.max(1, m.duration || 1);
  const pct = Math.max(0, Math.min(100, (m.time / dur) * 100));
  const artBg = GRADIENTS[hash32(cur.name) % GRADIENTS.length];
  const curLrc = lrcLines.reduce((a, l, i) => (m.time >= l.t ? i : a), 0);
  const sleepMin = m.sleepAt ? Math.max(0, Math.ceil((m.sleepAt - Date.now()) / 60000)) : 0;

  const cycleViz = () => {
    const idx = VIZ_STYLES.indexOf(viz);
    setViz(VIZ_STYLES[(idx + 1) % VIZ_STYLES.length]);
  };
  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(m.rate);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setRate(next);
    toast(`Speed ${next}×`);
  };
  const cycleSleep = () => {
    const mins = sleepMin === 0 ? 15 : sleepMin <= 15 ? 30 : sleepMin <= 30 ? 60 : 0;
    music.set({ sleepAt: mins ? Date.now() + mins * 60000 : 0 });
    toast(mins ? `Sleep timer: ${mins} min` : "Sleep timer off");
  };

  return (
    <Layer>
      <div
        ref={rootRef}
        data-scope
        className="pointer-events-auto absolute inset-0 z-40 flex flex-col justify-between overflow-hidden p-8"
        style={{
          background:
            "radial-gradient(ellipse 70% 50% at 50% 35%, rgba(229,169,82,0.16), transparent 68%), linear-gradient(180deg, #090A0D 0%, #0E1016 55%, #090A0D 100%)",
        }}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            {viz !== "Radial" && (
              <div
                className="flex h-[3.8rem] w-[3.8rem] shrink-0 items-center justify-center rounded-2xl border border-white/15 text-[1.6rem] font-bold text-white/90 shadow-lg"
                style={{ background: artBg }}
              >
                {cur.name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <Ltr className="block truncate text-[1.95rem] font-bold leading-tight text-white">{cleanTitle(cur)}</Ltr>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[0.9rem] text-ink2">
                <span className="mono uppercase text-accent">{ext(cur.name) || "AUDIO"}</span>
                <span>·</span>
                <span>{cur.parent ? get(cur.parent)?.name ?? "Library" : "Library"}</span>
                <span>·</span>
                <span className="mono">{m.rate}×</span>
                <span>·</span>
                <span>{m.eqEnabled ? `EQ: ${m.preset}` : "Direct Audio"}</span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Btn sm onClick={minimizeAudio} title="Minimize to mini bar (Back while playing)">
              <Minimize2 size={14} /> Minimize
            </Btn>
            <Btn sm onClick={stopMusic} aria-label="Close player">
              <X size={14} /> Close
            </Btn>
          </div>
        </div>

        {/* Centerpiece Live Visualizer + Optional Lyrics Overlay + Side Drawer */}
        <div className="relative flex min-h-0 flex-1 items-center gap-5 py-4">
          <div className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-center overflow-hidden rounded-3xl border border-white/10 bg-black/25 px-6">
            <StageVisualizer style={viz} trackName={cur.name} />
            {showLyrics && (
              <div className="pointer-events-none absolute inset-x-8 bottom-4 flex flex-col items-center rounded-2xl bg-black/55 px-6 py-3 text-center backdrop-blur-sm">
                {lrcLines.length ? (
                  lrcLines.slice(Math.max(0, curLrc - 1), curLrc + 2).map((l) => (
                    <div key={l.t} className={l === lrcLines[curLrc] ? "text-[1.45rem] font-bold text-white" : "text-[1rem] text-white/55"}>
                      {l.text}
                    </div>
                  ))
                ) : (
                  <div className="text-[0.98rem] text-white/70">No synced .lrc file beside this track</div>
                )}
              </div>
            )}
          </div>

          {drawer === "eq" && (
            <div className="card flex h-full w-[27rem] shrink-0 flex-col gap-3 p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[1.1rem] font-bold">
                  <SlidersVertical size={16} /> 10-Band EQ
                </div>
                <Btn sm on={m.eqEnabled} onClick={toggleEqBypass}>
                  {m.eqEnabled ? "EQ ON" : "Direct"}
                </Btn>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {Object.keys(EQ_PRESETS).map((p) => (
                  <Btn key={p} sm kind={m.preset === p ? "solid" : undefined} onClick={() => setEq(EQ_PRESETS[p], p)}>
                    {p}
                  </Btn>
                ))}
              </div>
              <div className="grid min-h-0 flex-1 grid-cols-11 gap-0.5 pt-1">
                {BANDS.map((f, i) => (
                  <EqMiniSlider
                    key={f}
                    label={f >= 1000 ? `${f / 1000}k` : String(f)}
                    value={m.eq[i] ?? 0}
                    onChange={(v) => {
                      const next = [...m.eq];
                      next[i] = v;
                      setEq(next);
                    }}
                  />
                ))}
                <EqMiniSlider label="Bass" value={m.bass} onChange={setBass} />
              </div>
            </div>
          )}

          {drawer === "queue" && (
            <div className="card flex h-full w-[24rem] shrink-0 flex-col gap-2 p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-[1.1rem] font-bold">
                  <ListMusic size={16} /> Queue ({m.queue.length})
                </div>
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-auto">
                {m.queue.map((id, i) => {
                  const qn = get(id);
                  if (!qn) return null;
                  const active = i === m.index;
                  return (
                    <button
                      key={`${id}-${i}`}
                      onClick={() => playMusic(m.queue, i, { mode: "full" })}
                      className={`f-row flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start ${active ? "bg-fill font-bold text-accent" : "text-ink2"}`}
                    >
                      <span className="mono w-5 text-[0.78rem] text-muted">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-[0.9rem]">{cleanTitle(qn)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* VideoPlayer-style Bottom OSD */}
        <div className="rounded-3xl border border-white/10 bg-black/55 p-4 backdrop-blur-md">
          {/* Seek Bar */}
          <div className="mb-3 flex items-center gap-3">
            <span className="mono w-14 text-end text-[0.9rem] text-ink2">{fmtTime(m.time)}</span>
            <div
              data-focus
              tabIndex={0}
              role="slider"
              aria-label="Seek audio position"
              aria-valuemin={0}
              aria-valuemax={Math.round(dur)}
              aria-valuenow={Math.round(m.time)}
              className="relative h-5 flex-1 cursor-pointer rounded-full focus:ring-2 focus:ring-ring"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                seekMusic(((e.clientX - r.left) / r.width) * dur);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  e.stopPropagation();
                  const delta = (e.repeat ? 25 : 10) * (e.key === "ArrowRight" ? 1 : -1);
                  seekMusic(music.get().time + delta);
                }
              }}
            >
              <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-white/15">
                <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </div>
              <div
                className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow"
                style={{ left: `${pct}%` }}
              />
            </div>
            <span className="mono w-14 text-[0.9rem] text-muted">{fmtTime(dur)}</span>
          </div>

          {/* Transport Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Btn sm on={m.shuffle} onClick={toggleShuffle} aria-label="Shuffle">
                <Shuffle size={14} /> Shuffle
              </Btn>
              <Btn sm onClick={() => step(-1)} aria-label="Previous track">
                <SkipBack size={15} />
              </Btn>
              <Btn kind="solid" data-autofocus onClick={toggleMusic} aria-label={m.playing ? "Pause" : "Play"}>
                {m.playing ? <Pause size={17} /> : <Play size={17} />} {m.playing ? "Pause" : "Play"}
              </Btn>
              <Btn sm onClick={() => step(1)} aria-label="Next track">
                <SkipForward size={15} />
              </Btn>
              <Btn sm on={m.repeat !== "off"} onClick={cycleRepeat} aria-label="Repeat mode">
                <Repeat size={14} /> {m.repeat === "one" ? "One" : m.repeat === "all" ? "All" : "Off"}
              </Btn>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Btn sm onClick={cycleViz} title="Cycle visualizer style">
                {viz === "Bars" ? <AudioLines size={14} /> : viz === "Wave" ? <Activity size={14} /> : <AudioLines size={14} />} {viz}
              </Btn>
              <Btn sm on={showLyrics} onClick={() => setShowLyrics((s) => !s)}>
                <Type size={14} /> Lyrics
              </Btn>
              <Btn sm on={drawer === "eq"} onClick={() => setDrawer((d) => (d === "eq" ? null : "eq"))}>
                <SlidersVertical size={14} /> EQ
              </Btn>
              <Btn sm on={drawer === "queue"} onClick={() => setDrawer((d) => (d === "queue" ? null : "queue"))}>
                <ListMusic size={14} /> Queue
              </Btn>
              <Btn sm onClick={cycleSpeed}>
                <Gauge size={14} /> {m.rate}×
              </Btn>
              <Btn sm on={sleepMin > 0} onClick={cycleSleep}>
                <Moon size={14} /> {sleepMin ? `${sleepMin}m` : "Sleep"}
              </Btn>
              <Btn sm on={isFav} onClick={() => toggleFavorite(cur.id)} aria-label="Favorite">
                <Heart size={14} fill={isFav ? "currentColor" : "none"} />
              </Btn>
              <Btn
                sm
                onClick={() => {
                  if (vol > 0) {
                    setMutedPrev(vol);
                    ui.set({ volume: 0 });
                  } else {
                    ui.set({ volume: mutedPrev || 80 });
                  }
                }}
                aria-label="Mute or unmute"
              >
                {vol === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />} {vol}%
              </Btn>
              <Btn sm onClick={() => adjustVolume(-10)} aria-label="Volume down">-</Btn>
              <Btn sm onClick={() => adjustVolume(10)} aria-label="Volume up">+</Btn>
              {isNativeRuntime() && cur.realPath && (
                <Btn
                  sm
                  onClick={() => {
                    if (!nativeOpenWith(cur.realPath!, "audio/*")) toast("No external audio player found");
                  }}
                >
                  Open With…
                </Btn>
              )}
            </div>
          </div>
        </div>
      </div>
    </Layer>
  );
}
