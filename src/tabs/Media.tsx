import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Bookmark,
  Film,
  FolderCheck,
  Heart,
  Maximize2,
  Moon,
  Music,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersVertical,
  Upload,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Bar, Btn, Ltr, Modal, Seg, Toggle } from "@/components/ui";
import { hash32 } from "@/lib/art";
import { useRemote } from "@/lib/dpad";
import { getNativeMediaFilesAsync, isNativeRuntime, nativeOpenWith } from "@/lib/native";
import { adjustVolume, createStore, toast, ui } from "@/lib/store";
import { children, filesUnder, findOrCreateNativeNode, get, ingestFiles, nodes, pathString, resolveImageUrl, vfsStore, VNode } from "@/lib/vfs";
import { fmtTime, kindOf } from "@/lib/util";
import {
  BANDS,
  cycleRepeat,
  EQ_PRESETS,
  getSpectrum,
  mediaAllow,
  music,
  openAudioFullscreen,
  openItem,
  playMusic,
  playVideo,
  resume,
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
} from "@/media/engine";
import hero from "@/assets/hero.jpg";

const mediaCache = new Map<"video" | "audio", VNode[]>();
const mediaScan = createStore({ scanning: false, seq: 0 });
export const triggerMediaRescan = () => mediaScan.set((s) => ({ seq: s.seq + 1 }));

function useMediaLibrary(kind: "video" | "audio", active: boolean, allowKey: string, vfsVer: number) {
  const scanSeq = mediaScan.use().seq;
  const [nativeItems, setNativeItems] = useState<VNode[]>(() => mediaCache.get(kind) ?? []);
  useEffect(() => {
    if (!active || !isNativeRuntime()) return;
    let alive = true;
    mediaScan.set({ scanning: true });
    void getNativeMediaFilesAsync(kind)
      .then((list) => {
        if (!alive) return;
        const nodesList = list
          .map((m) => get(findOrCreateNativeNode(m.path, m.name, m.size, m.mtime, "internal")))
          .filter((x): x is VNode => Boolean(x));
        mediaCache.set(kind, nodesList);
        setNativeItems(nodesList);
      })
      .finally(() => {
        if (alive) mediaScan.set({ scanning: false });
      });
    return () => {
      alive = false;
    };
  }, [kind, active, scanSeq, vfsVer]);

  return useMemo(() => {
    if (!active) return [];
    if (isNativeRuntime()) return nativeItems;
    const seen = new Map<string, VNode>();
    const allowed = allowKey ? allowKey.split(",") : [];
    allowed.forEach((f) => get(f) && filesUnder(f).forEach((n) => kindOf(n.name) === kind && seen.set(n.id, n)));
    nodes.forEach((n) => n.note === "dropped" && kindOf(n.name) === kind && seen.set(n.id, n));
    return [...seen.values()];
  }, [kind, active, nativeItems, allowKey, vfsVer]);
}

const title = (n: VNode) => n.name.replace(/\.[^.]+$/, "");

const GRADIENTS = [
  "linear-gradient(135deg,#1c2436,#6e4b25)",
  "linear-gradient(135deg,#251924,#7c4236)",
  "linear-gradient(135deg,#0f2329,#28585b)",
  "linear-gradient(135deg,#191d30,#464d6d)",
];

export function Art({ name, size = 44 }: { name: string; size?: number }) {
  const bg = GRADIENTS[hash32(name) % GRADIENTS.length];
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-lg border border-white/10 font-bold text-white/80"
      style={{
        background: bg,
        width: `${(size / 14).toFixed(2)}rem`,
        height: `${(size / 14).toFixed(2)}rem`,
        fontSize: `${Math.max(0.75, (size / 28)).toFixed(2)}rem`,
      }}
    >
      {name.slice(0, 1).toUpperCase()}
    </div>
  );
}

/** Sleek minimal warm-amber/silver live Canvas FFT Spectrum analyser (pauses cleanly when idle or hidden). */
function SpectrumCanvas({ height = 34, bars = 24 }: { height?: number; bars?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const playing = music.use().playing;
  const active = ui.use().tab === "Media";

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const buf = new Uint8Array(64);
    const peaks = new Float32Array(bars);
    let raf = 0;

    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      getSpectrum(buf);

      const gap = 3;
      const bw = Math.max(2, (w - gap * (bars - 1)) / bars);
      for (let i = 0; i < bars; i++) {
        const bin = Math.min(buf.length - 1, Math.floor((i / bars) * 44));
        const val = playing ? buf[bin] / 255 : 0.06;
        peaks[i] = val > peaks[i] ? val : Math.max(val, peaks[i] - 0.035);

        const bh = Math.max(3, val * (h - 2));
        const x = i * (bw + gap);
        if (playing) {
          ctx.fillStyle = i % 3 === 0 ? "rgba(255,255,255,0.9)" : "rgba(229,169,82,0.92)";
        } else {
          ctx.fillStyle = "rgba(255,255,255,0.16)";
        }
        ctx.fillRect(x, h - bh, bw, bh);

        if (playing && peaks[i] > 0.1) {
          ctx.fillStyle = "rgba(255,255,255,0.55)";
          ctx.fillRect(x, Math.max(0, h - peaks[i] * (h - 2) - 2), bw, 1.5);
        }
      }

      if (playing && active) {
        raf = window.requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [playing, active, bars]);

  return (
    <canvas
      ref={ref}
      width={bars * 10}
      height={height * 2}
      className="w-full"
      style={{ height: `${(height / 14).toFixed(2)}rem` }}
      aria-label="Live audio spectrum"
    />
  );
}

function parseLrc(t: string) {
  return t.split("\n").flatMap((l) => {
    const m = l.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)/);
    return m ? [{ t: +m[1] * 60 + +m[2], text: m[3] }] : [];
  });
}

function Lyrics({ node }: { node: VNode }) {
  const { time } = music.use();
  const [lines, setLines] = useState<{ t: number; text: string }[]>([]);
  useEffect(() => {
    const lrc = children(node.parent!).find((c) => c.name === `${title(node)}.lrc`);
    if (lrc) void (lrc.text != null ? Promise.resolve(lrc.text) : lrc.blob!.text()).then((t) => setLines(parseLrc(t)));
    else setLines([]);
  }, [node.id, node.parent]);
  const cur = lines.reduce((a, l, i) => (time >= l.t ? i : a), 0);
  if (!lines.length)
    return <div className="flex h-full items-center justify-center text-[0.95rem] text-muted">No .lrc file beside this track</div>;
  return (
    <div className="flex h-full flex-col justify-center overflow-hidden text-center">
      {lines.slice(Math.max(0, cur - 2), cur + 4).map((l) => (
        <button
          key={l.t}
          onClick={() => seekMusic(l.t)}
          className={`f-row rounded-lg py-1 ${l === lines[cur] ? "text-[1.48rem] font-bold" : "text-[1.06rem] text-muted"}`}
        >
          {l.text}
        </button>
      ))}
    </div>
  );
}

function EqSlider({ label, value, onChange, color }: { label: string; value: number; onChange: (v: number) => void; color?: string }) {
  const clamp = (v: number) => Math.max(-12, Math.min(12, v));
  const pct = ((value + 12) / 24) * 100;
  const set = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onChange(clamp(Math.round((1 - (e.clientY - r.top) / r.height) * 24 - 12)));
  };
  return (
    <div className="flex h-full flex-col items-center gap-1">
      <span className="mono text-[0.72rem] text-ink2">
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
        className="group relative min-h-0 w-[2.3rem] flex-1 cursor-pointer touch-none rounded-lg focus:bg-fill focus:ring-2 focus:ring-ring"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          set(e);
        }}
        onPointerMove={(e) => e.buttons && set(e)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            onChange(clamp(value + (e.key === "ArrowUp" ? 1 : -1)));
          }
        }}
      >
        <div className="absolute inset-y-1 left-1/2 w-1 -translate-x-1/2 rounded-full bg-fill">
          <div className="absolute inset-x-0 bottom-0 rounded-full" style={{ height: `${pct}%`, background: color ?? "var(--accent)" }} />
          <div className="absolute left-1/2 h-3 w-5 -translate-x-1/2 translate-y-1/2 rounded-full bg-ink shadow" style={{ bottom: `${pct}%` }} />
        </div>
      </div>
      <span className="mono text-[0.72rem] text-muted">{label}</span>
    </div>
  );
}

function MusicView({ books }: { books: boolean }) {
  const m = music.use();
  const marks = resume.use();
  const vol = ui.use().volume;
  const [mutedPrev, setMutedPrev] = useState(80);
  const [panel, setPanel] = useState<"Lyrics" | "Equalizer" | "Queue">(books ? "Queue" : "Equalizer");
  const [filter, setFilter] = useState<"all" | "folders" | "books" | "favs">(books ? "books" : "all");
  const [q, setQ] = useState("");
  const [fullNow, setFullNow] = useState(false);
  const isActive = ui.use().tab === "Media";
  const vfsVer = vfsStore.use().v;
  const allowKey = mediaAllow.use().folders.join(",");
  const audioAll = useMediaLibrary("audio", isActive, allowKey, vfsVer);
  const list = useMemo(() => {
    const query = q.trim().toLowerCase();
    return audioAll.filter((n) => {
      if (filter === "books" && !n.name.endsWith(".m4b")) return false;
      if (filter === "all" && n.name.endsWith(".m4b")) return false;
      if (filter === "favs" && !m.favorites.includes(n.id)) return false;
      if (query && !n.name.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [audioAll, filter, q, m.favorites]);
  const cur = get(m.queue[m.index]);
  const sleep = m.sleepAt ? Math.ceil((m.sleepAt - Date.now()) / 60000) : 0;
  const isFav = cur ? m.favorites.includes(cur.id) : false;

  useEffect(() => {
    const onHw = (e: KeyboardEvent) => {
      if (e.key === "MediaTrackNext") step(1);
      else if (e.key === "MediaTrackPrevious") step(-1);
    };
    window.addEventListener("keydown", onHw);
    return () => window.removeEventListener("keydown", onHw);
  }, []);

  const move = (i: number, d: number) => {
    const q = [...m.queue];
    const j = i + d;
    if (j < 0 || j >= q.length) return;
    [q[i], q[j]] = [q[j], q[i]];
    music.set({ queue: q, index: q.indexOf(m.queue[m.index]) });
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.4fr] gap-5">
      <div className="card flex min-h-0 flex-col overflow-hidden p-2">
        <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1 pt-0.5">
          <Seg
            value={filter}
            options={[
              ["all", "All Tracks"],
              ["folders", "Folders"],
              ["books", "Audiobooks"],
              ["favs", `Favorites (${m.favorites.length})`],
            ]}
            onChange={setFilter}
          />
          <input
            type="search"
            className="input ms-auto w-36 !py-1 text-[0.8rem]"
            placeholder="Search…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
        {list.map((n, i) => (
          <button
            key={n.id}
            data-autofocus={i === 0 || undefined}
            onClick={() => playMusic(list.map((x) => x.id), i)}
            className={`f-row flex w-full items-center gap-3 rounded-xl p-2 text-start ${cur?.id === n.id ? "bg-fill" : ""}`}
          >
            <Art name={n.name} size={42} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[1rem] font-semibold">{title(n)}</span>
              <span className="block truncate text-[0.82rem] text-muted">
                {filter === "books" && marks.pos[n.id]
                  ? `Resume at ${fmtTime(marks.pos[n.id].p)}`
                  : filter === "folders" && n.realPath
                    ? n.realPath.split("/").slice(-2, -1)[0] || "Internal"
                    : n.blob || (n.realPath && isNativeRuntime())
                      ? `${n.name.split(".").pop()!.toUpperCase()} · Local audio`
                      : `${n.name.split(".").pop()!.toUpperCase()} · Ambient synth`}
              </span>
            </span>
            {m.favorites.includes(n.id) && <Heart size={13} className="shrink-0 text-accent" fill="currentColor" />}
            {cur?.id === n.id && m.playing && <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />}
          </button>
        ))}
        {!list.length && <div className="p-6 text-center text-[0.95rem] text-muted">No matching audio tracks found.</div>}
        </div>
      </div>

      <div className="card flex min-h-0 flex-col p-4">
        <div className="flex items-center gap-2">
          <Art name={cur?.name ?? "OmniVault Audio"} size={54} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[1.24rem] font-bold">{cur ? title(cur) : "Nothing playing"}</div>
            <div className="mono text-[0.82rem] text-muted">
              {fmtTime(m.time)} / {fmtTime(m.duration)}
              {cur && m.synthMode && " · live synth"}
            </div>
          </div>
          <Btn sm on={isFav} disabled={!cur} aria-label="Toggle favorite" onClick={() => cur && toggleFavorite(cur.id)}>
            <Heart size={14} fill={isFav ? "currentColor" : "none"} />
          </Btn>
          <Btn sm on={m.shuffle} aria-label="Shuffle" onClick={toggleShuffle}>
            <Shuffle size={14} />
          </Btn>
          <Btn onClick={() => step(-1)} aria-label="Previous">
            <SkipBack size={15} />
          </Btn>
          <Btn
            kind="solid"
            onClick={() => (cur ? toggleMusic() : list[0] && playMusic(list.map((x) => x.id), 0))}
            aria-label="Play or pause"
          >
            {m.playing ? <Pause size={17} /> : <Play size={17} />}
          </Btn>
          <Btn onClick={() => step(1)} aria-label="Next">
            <SkipForward size={15} />
          </Btn>
          <Btn sm on={m.repeat !== "off"} aria-label={`Repeat: ${m.repeat}`} onClick={cycleRepeat}>
            <Repeat size={14} />{m.repeat === "one" ? "1" : ""}
          </Btn>
          <Btn sm disabled={!cur} aria-label="Fullscreen Now Playing" onClick={() => setFullNow(true)}>
            <Maximize2 size={14} />
          </Btn>
        </div>

        <input
          type="range"
          aria-label="Seek"
          className="my-2 w-full"
          dir="ltr"
          min={0}
          max={m.duration || 1}
          step={1}
          value={m.time}
          onChange={(e) => seekMusic(+e.target.value)}
        />

        {/* Built-in Volume Control */}
        <div className="mb-2.5 flex items-center gap-2 rounded-xl bg-black/25 px-3 py-1.5">
          <Btn
            sm
            aria-label={vol === 0 ? "Unmute" : "Mute"}
            onClick={() => {
              if (vol > 0) {
                setMutedPrev(vol);
                ui.set({ volume: 0 });
              } else {
                ui.set({ volume: mutedPrev || 80 });
              }
            }}
          >
            {vol === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </Btn>
          <Btn sm aria-label="Volume down" onClick={() => adjustVolume(-10)}>−</Btn>
          <input
            type="range"
            aria-label="Volume"
            className="flex-1"
            dir="ltr"
            min={0}
            max={100}
            step={2}
            value={vol}
            onChange={(e) => ui.set({ volume: +e.target.value })}
          />
          <Btn sm aria-label="Volume up" onClick={() => adjustVolume(10)}>+</Btn>
          <span className="mono w-[3rem] text-end text-[0.82rem] text-ink2">{vol}%</span>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <Seg value={panel} options={["Equalizer", "Lyrics", "Queue"] as const} onChange={setPanel} />
          <span className="flex-1" />
          <Btn sm on={m.eqEnabled} onClick={toggleEqBypass}>
            {m.eqEnabled ? "EQ ON" : "Direct"}
          </Btn>
          <Btn sm onClick={() => setRate(m.rate >= 2 ? 0.5 : +(m.rate + 0.25).toFixed(2))}>
            {m.rate}×
          </Btn>
          <Btn
            sm
            on={!!m.sleepAt}
            onClick={() => {
              const next = !sleep ? 15 : sleep <= 15 ? 30 : sleep <= 30 ? 60 : 0;
              music.set({ sleepAt: next ? Date.now() + next * 60000 : 0 });
            }}
          >
            <Moon size={13} /> {sleep ? `${sleep}m` : "Sleep"}
          </Btn>
          {isNativeRuntime() && cur?.realPath && (
            <Btn sm onClick={() => { if (!nativeOpenWith(cur.realPath!, "audio/*")) toast("No external audio player found"); }}>
              Open With
            </Btn>
          )}
          {books && (
            <Btn
              sm
              disabled={!cur}
              onClick={() => {
                resume.set((s) => ({
                  marks: { ...s.marks, [cur!.id]: [...(s.marks[cur!.id] ?? []), Math.floor(m.time)] },
                }));
                toast("Audiobook bookmark saved");
              }}
            >
              <Bookmark size={13} /> Mark
            </Btn>
          )}
        </div>

        <div className="min-h-0 flex-1">
          {panel === "Equalizer" && (
            <div className="flex h-full flex-col gap-2">
              <div className="flex items-center gap-3">
                <Seg
                  value={m.preset}
                  options={Object.keys(EQ_PRESETS)}
                  onChange={(p) =>
                    music.get().queue.length ? setEq(EQ_PRESETS[p], p) : music.set({ eq: EQ_PRESETS[p], preset: p })
                  }
                />
              </div>
              <div className="rounded-xl bg-black/25 px-3 py-1.5">
                <SpectrumCanvas height={26} bars={32} />
              </div>
              <div className="flex min-h-0 flex-1 justify-between" dir="ltr">
                {BANDS.map((f, i) => (
                  <EqSlider
                    key={f}
                    label={f >= 1000 ? `${f / 1000}k` : String(f)}
                    value={m.eq[i]}
                    color={i % 2 ? "var(--ink2)" : undefined}
                    onChange={(v) =>
                      cur
                        ? setEq(m.eq.map((x, k) => (k === i ? v : x)))
                        : music.set({ eq: m.eq.map((x, k) => (k === i ? v : x)), preset: "Custom" })
                    }
                  />
                ))}
                <div className="mx-1 w-px bg-line" />
                <EqSlider label="Bass+" value={m.bass} color="var(--ink)" onChange={(v) => setBass(v)} />
              </div>
              <div className="mono text-center text-[0.76rem] text-muted">
                Applied on BiquadFilterNode graph in {m.applyMs.toFixed(2)} ms
                {!cur ? " · press Play to hear live timbre changes" : " · ↑/↓ adjusts focused band"}
              </div>
            </div>
          )}
          {panel === "Lyrics" && (cur ? <Lyrics node={cur} /> : <div className="text-center text-muted">Start a track</div>)}
          {panel === "Queue" && (
            <div className="h-full overflow-auto">
              {m.queue.map((id, i) => (
                <div key={id} className="flex items-center gap-1">
                  <button
                    className={`f-row flex-1 truncate rounded-lg px-3 py-1.5 text-start text-[0.92rem] ${i === m.index ? "text-accent" : ""}`}
                    onClick={() => playMusic(m.queue, i)}
                  >
                    {i + 1}. {get(id) && title(get(id)!)}
                  </button>
                  <Btn sm aria-label="Move up" onClick={() => move(i, -1)}>
                    <ArrowUp size={12} />
                  </Btn>
                  <Btn sm aria-label="Move down" onClick={() => move(i, 1)}>
                    <ArrowDown size={12} />
                  </Btn>
                </div>
              ))}
              {cur &&
                (marks.marks[cur.id] ?? []).map((t, i) => (
                  <Btn key={i} sm className="me-1 mt-2" onClick={() => seekMusic(t)}>
                    <Bookmark size={12} /> {fmtTime(t)}
                  </Btn>
                ))}
              {!m.queue.length && <div className="text-center text-[0.92rem] text-muted">Queue is empty</div>}
            </div>
          )}
        </div>
      </div>
      {fullNow && cur && (
        <Modal title="Now Playing" onClose={() => setFullNow(false)} width={760}>
          <div className="flex flex-col items-center gap-4 py-2 text-center">
            <Art name={cur.name} size={170} />
            <div>
              <div className="text-[1.7rem] font-bold">{title(cur)}</div>
              <div className="mono mt-0.5 text-[0.86rem] text-muted">
                {cur.name.split(".").pop()!.toUpperCase()} · {fmtTime(m.time)} / {fmtTime(m.duration)} · {m.rate}×
              </div>
            </div>
            <div className="w-full max-w-lg rounded-xl bg-black/30 px-4 py-2">
              <SpectrumCanvas height={42} bars={32} />
            </div>
            <input
              type="range"
              aria-label="Seek"
              className="w-full max-w-lg"
              dir="ltr"
              min={0}
              max={m.duration || 1}
              step={1}
              value={m.time}
              onChange={(e) => seekMusic(+e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Btn on={m.shuffle} onClick={toggleShuffle}><Shuffle size={15} /></Btn>
              <Btn onClick={() => step(-1)}><SkipBack size={16} /></Btn>
              <Btn kind="solid" onClick={toggleMusic}>{m.playing ? <Pause size={18} /> : <Play size={18} />}</Btn>
              <Btn onClick={() => step(1)}><SkipForward size={16} /></Btn>
              <Btn on={m.repeat !== "off"} onClick={cycleRepeat}><Repeat size={15} /> {m.repeat === "one" ? "1" : ""}</Btn>
              <Btn on={isFav} onClick={() => toggleFavorite(cur.id)}><Heart size={15} fill={isFav ? "currentColor" : "none"} /></Btn>
              <Btn on={m.eqEnabled} onClick={toggleEqBypass}>{m.eqEnabled ? "EQ ON" : "Direct"}</Btn>
              {isNativeRuntime() && cur.realPath && (
                <Btn onClick={() => { if (!nativeOpenWith(cur.realPath!, "audio/*")) toast("No external audio player found"); }}>Open With</Btn>
              )}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function Media() {
  const { params, nonce, tab } = ui.use();
  const isActive = tab === "Media";
  const res = resume.use();
  const { folders } = mediaAllow.use();
  const vfsVer = vfsStore.use().v;
  const scan = mediaScan.use();
  const [view, setView] = useState<"video" | "music" | "books" | "folders">((params.view as "video") ?? "video");
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (params.view) setView(params.view as "video");
  }, [nonce, params.view]);

  useRemote(
    "play",
    () => {
      if (music.get().visible) toggleMusic();
    },
    isActive && (view === "music" || view === "books"),
  );
  useRemote("rew", () => seekMusic(music.get().time - 10), isActive && music.get().visible);
  useRemote("ff", () => seekMusic(music.get().time + 10), isActive && music.get().visible);

  const allowKey = folders.join(",");
  const videos = useMediaLibrary("video", isActive && view === "video", allowKey, vfsVer);
  const candidates = [
    "movies",
    "music",
    "audiobooks",
    "downloads",
    "dcim",
    "docs",
    ...children("usb").filter((c) => c.dir).map((c) => c.id),
    ...children("lan").map((c) => c.id),
  ];

  const activeFolderNames = folders
    .map((id) => get(id)?.name)
    .filter(Boolean)
    .join(", ");

  return (
    <div className="flex h-full flex-col gap-4 pt-5">
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ["video", "Video", Film],
            ["music", "Music", Music],
            ["books", "Audiobooks", BookOpen],
          ] as const
        ).map(([v, l, I]) => (
          <Btn key={v} kind={view === v ? "solid" : undefined} onClick={() => setView(v)}>
            <I size={15} /> {l}
          </Btn>
        ))}
        <span className="flex-1" />
        {isNativeRuntime() && (
          <Btn sm onClick={() => { triggerMediaRescan(); toast("Rescanning storage for media…"); }}>
            <RefreshCw size={14} className={scan.scanning ? "animate-spin" : ""} />{" "}
            {scan.scanning ? "Scanning…" : view === "video" ? `Rescan (${videos.length})` : "Rescan"}
          </Btn>
        )}
        {/* Prominent opt-in Folder Allowlist button */}
        <Btn
          kind={view === "folders" ? "solid" : undefined}
          on={folders.length > 0 && view !== "folders"}
          onClick={() => setView("folders")}
          title={`Opted-in folders: ${activeFolderNames || "None"}`}
        >
          <FolderCheck size={15} /> Folder Allowlist ({folders.length})
        </Btn>
        <Btn onClick={() => file.current?.click()}>
          <Upload size={15} /> Open local file
        </Btn>
        <input
          ref={file}
          type="file"
          hidden
          multiple
          accept="video/*,audio/*,.mkv,.flac,.m4b,.srt,.vtt,.ass,.lrc"
          onChange={(e) => {
            if (e.target.files?.length) {
              const ids = ingestFiles(e.target.files);
              const first = ids.find((i) => ["video", "audio"].includes(kindOf(get(i)!.name)));
              if (first) openItem(first, ids);
            }
            e.target.value = "";
          }}
        />
      </div>

      {view === "video" && (
        <div className="grid min-h-0 flex-1 grid-cols-4 content-start gap-4 overflow-auto p-1.5">
          {videos.map((n, i) => {
            const r = res.pos[n.id];
            return (
              <button
                key={n.id}
                data-autofocus={i === 0 || undefined}
                onClick={() => playVideo(n.id)}
                className="f-card card overflow-hidden text-start"
              >
                <div className="relative aspect-video">
                  {n.id === "interstellar" ? (
                    <img src={hero} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <img
                      src={resolveImageUrl(n, 640, 360)}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  )}
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                  <span className="absolute bottom-2 left-2.5 right-2.5 truncate text-[0.98rem] font-bold text-white/95 drop-shadow">
                    {title(n).replace(/\s*\(.*$/, "").replace(/_/g, " ")}
                  </span>
                  {r && (
                    <Bar
                      height={3}
                      className="absolute inset-x-0 bottom-0 !rounded-none"
                      segments={[{ pct: (r.p / r.d) * 100 }]}
                    />
                  )}
                </div>
                <div className="px-3 py-2">
                  <Ltr className="block truncate text-[0.9rem] font-semibold">{title(n)}</Ltr>
                  <div className="truncate text-[0.78rem] text-muted">{n.parent && get(n.parent)?.name}</div>
                </div>
              </button>
            );
          })}
          {!videos.length && <div className="col-span-4 p-10 text-center text-muted">No videos in allowed folders.</div>}
        </div>
      )}

      {(view === "music" || view === "books") && <MusicView key={view} books={view === "books"} />}

      {view === "folders" && (
        <div className="card min-h-0 flex-1 overflow-auto p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-[0.98rem] text-ink2">
            <SlidersVertical size={16} />
            <span>
              Zero unsolicited disk scanning — OmniVault only indexes folders you explicitly opt in (
              <b className="text-ink">{activeFolderNames || "none selected"}</b>).
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-6">
            {candidates.map((id) => (
              <Toggle
                key={id}
                label={get(id)!.name}
                desc={pathString(id)}
                on={folders.includes(id)}
                onChange={(on) =>
                  mediaAllow.set({ folders: on ? [...folders, id] : folders.filter((f) => f !== id) })
                }
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function MusicBar() {
  const m = music.use();
  const n = get(m.queue[m.index]);
  if (m.mode !== "mini" || !n) return null;
  return (
    <div
      className="glass pointer-events-auto absolute bottom-[0.45rem] left-[4rem] z-20 flex items-center gap-2 rounded-full py-1 ps-1.5 pe-2"
      style={{ background: "color-mix(in srgb, var(--solid) 88%, transparent)" }}
    >
      <button
        type="button"
        onClick={openAudioFullscreen}
        className="f-row flex items-center gap-2 rounded-full pe-1 text-start"
        aria-label="Expand audio player"
      >
        <Art name={n.name} size={30} />
        <span className="max-w-44 truncate text-[0.88rem] font-semibold">{title(n)}</span>
      </button>
      <span className="mono text-[0.78rem] text-muted">{fmtTime(m.time)}</span>
      <Btn sm onClick={openAudioFullscreen} aria-label="Open fullscreen player">
        <Maximize2 size={13} />
      </Btn>
      <Btn sm onClick={toggleMusic} aria-label="Play or pause">
        {m.playing ? <Pause size={13} /> : <Play size={13} />}
      </Btn>
      <Btn sm onClick={() => step(1)} aria-label="Next">
        <SkipForward size={13} />
      </Btn>
      <Btn sm onClick={stopMusic} aria-label="Close player">
        <X size={13} />
      </Btn>
    </div>
  );
}
