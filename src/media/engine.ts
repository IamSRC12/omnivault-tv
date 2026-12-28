import { hash32 } from "@/lib/art";
import { isNativeRuntime, localFileStreamUrl, nativeUpdateMediaSession } from "@/lib/native";
import { createStore, load, save, toast, ui } from "@/lib/store";
import { children, get, nodes } from "@/lib/vfs";
import { kindOf } from "@/lib/util";

/* ---------- Video ---------- */
export const player = createStore<{ id: string | null; mode: "full" | "pip"; startAt: number | null; nonce: number }>({
  id: null,
  mode: "full",
  startAt: null,
  nonce: 0,
});

export const resume = createStore<{ pos: Record<string, { p: number; d: number }>; marks: Record<string, number[]> }>(
  load("ov.resume", { pos: { interstellar: { p: 4440, d: 8880 } }, marks: { interstellar: [1260, 4440] } }),
);
resume.subscribe(() => save("ov.resume", resume.get()));
export const savePos = (id: string, p: number, d: number) => resume.set((s) => ({ pos: { ...s.pos, [id]: { p, d } } }));

export function playVideo(id: string, startAt: number | null = null) {
  pauseMusic();
  player.set((s) => ({ id, mode: "full", startAt, nonce: s.nonce + 1 }));
}
export const closeVideo = () => player.set({ id: null });

/* ---------- Opt-in Folder Allowlist (shared across Media header & Media Folders tab) ---------- */
export const mediaAllow = createStore({ folders: load<string[]>("ov.allow", ["internal", "usb"]) });
mediaAllow.subscribe(() => save("ov.allow", mediaAllow.get().folders));

/* ---------- Music / Audiobooks — Real Web Audio Synth + 10-Band EQ + FFT Spectrum ---------- */
export const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  Cinema: [4, 3, 1, 0, -1, 1, 3, 3, 2, 2],
  Rock: [5, 4, 2, -1, -2, 0, 2, 4, 5, 5],
  Vocal: [-3, -2, -1, 1, 3, 4, 4, 2, 0, -1],
  Jazz: [3, 2, 1, 2, -2, -2, 0, 1, 3, 4],
  "Night Mode": [-6, -4, -2, 0, 2, 3, 2, 0, -2, -4],
};

export const music = createStore({
  queue: [] as string[],
  index: 0,
  playing: false,
  time: 0,
  duration: 0,
  eq: load<number[]>("ov.eq", EQ_PRESETS.Flat),
  preset: "Flat",
  bass: 0,
  sleepAt: 0,
  rate: 1,
  visible: false,
  mode: "closed" as "closed" | "full" | "mini",
  applyMs: 0,
  synthMode: false,
  shuffle: load<boolean>("ov.shuffle", false),
  repeat: load<"off" | "all" | "one">("ov.repeat", "all"),
  favorites: load<string[]>("ov.audioFavs", []),
  eqEnabled: load<boolean>("ov.eqEnabled", true),
});

let ctx: AudioContext | null = null;
let bus: GainNode | null = null;
let pre: GainNode | null = null;
let bassNode: BiquadFilterNode | null = null;
let filters: BiquadFilterNode[] = [];
let analyser: AnalyserNode | null = null;
let limiter: DynamicsCompressorNode | null = null;
let master: GainNode | null = null;

let audio: HTMLAudioElement | null = null;
let mediaSrcBound = false;
let procTimer: number | null = null;
let tickTimer: number | null = null;
let suspendTimer: number | null = null;
let noiseBuf: AudioBuffer | null = null;
const urls = new Map<string, string>();

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

function ensureCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (ctx) return ctx;
  try {
    ctx = new AudioContext({ latencyHint: "interactive" });
    bus = ctx.createGain();
    pre = ctx.createGain();
    bassNode = ctx.createBiquadFilter();
    bassNode.type = "lowshelf";
    bassNode.frequency.value = 95;
    bassNode.gain.value = music.get().bass;

    filters = BANDS.map((f, i) => {
      const b = ctx!.createBiquadFilter();
      b.type = "peaking";
      b.frequency.value = f;
      b.Q.value = 1.15;
      b.gain.value = music.get().eq[i] ?? 0;
      return b;
    });

    analyser = ctx.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;

    limiter = ctx.createDynamicsCompressor();
    master = ctx.createGain();
    master.gain.value = ui.get().volume / 100;

    bus.connect(pre);
    pre.connect(bassNode);
    let prev: AudioNode = bassNode;
    filters.forEach((f) => {
      prev.connect(f);
      prev = f;
    });
    prev.connect(analyser);
    analyser.connect(limiter);
    limiter.connect(master);
    master.connect(ctx.destination);
    return ctx;
  } catch {
    return null;
  }
}

// Keep master gain and native HTMLAudioElement volume synced with volume controls
ui.subscribe(() => {
  const v = Math.max(0, Math.min(1, ui.get().volume / 100));
  if (master && ctx) {
    master.gain.setTargetAtTime(v, ctx.currentTime, 0.015);
  }
  if (audio) {
    audio.volume = v;
  }
});

/** Live 10-band FFT frequency data (64 bins from fftSize = 128), with smooth fallback wave when playing in direct/bypass mode. */
export function getSpectrum(buf: Uint8Array) {
  const s = music.get();
  if (!s.playing) {
    buf.fill(0);
    return;
  }
  if (analyser) {
    analyser.getByteFrequencyData(buf as unknown as Uint8Array<ArrayBuffer>);
    let energy = 0;
    for (let i = 0; i < 40; i++) energy += buf[i];
    if (energy > 24) return;
  }
  // Smooth beat-reactive energy wave synced to playback time (Direct/Bypass fallback)
  const t = s.time || performance.now() / 1000;
  const beat = Math.pow(Math.max(0, Math.sin(t * 2.1 * Math.PI)), 2);
  for (let i = 0; i < buf.length; i++) {
    const f = i / Math.max(1, buf.length - 1);
    const low = Math.exp(-f * 3.8) * (0.48 + 0.45 * beat);
    const mid = Math.sin(t * 3.7 + i * 0.45) * 0.16 + Math.cos(t * 1.9 - i * 0.28) * 0.12;
    const hi = Math.sin(t * 7.3 + i * 1.1) * 0.08 * (1 - f * 0.4);
    const v = Math.max(0.05, Math.min(0.98, low + mid + hi));
    buf[i] = Math.round(v * 255);
  }
}

function stopProc() {
  if (procTimer !== null) {
    window.clearInterval(procTimer);
    procTimer = null;
  }
}

/** Multi-voice Web Audio ambient chord + arpeggio synthesizer for offline demo tracks. */
function startProc(seedName: string, audiobook: boolean) {
  const c = ensureCtx();
  if (!c || !bus) return;
  stopProc();

  const h = hash32(seedName);
  const root = audiobook ? 45 + (h % 7) : 38 + (h % 12);
  const minor = ((h >> 4) & 1) === 1;
  const bpm = audiobook ? 56 : 74 + ((h >> 5) % 34);
  const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const prog = [0, 5, 3, 4];
  const beat = 60 / bpm;

  noiseBuf ??= (() => {
    const b = c.createBuffer(1, Math.floor(c.sampleRate * 0.07), c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  })();

  const note = (deg: number, oct = 0) => root + 12 * (oct + Math.floor(deg / 7)) + scale[((deg % 7) + 7) % 7];
  const env = (g: GainNode, at: number, a: number, d: number, peak: number) => {
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + a);
    g.gain.exponentialRampToValueAtTime(0.0001, at + a + d);
  };

  const sched = (n: number, at: number) => {
    if (!bus) return;
    const stepIdx = n % 8;
    const bar = Math.floor(n / 8) % 4;
    const deg = prog[bar];

    // Warm detuned pad chord on bar downbeat
    if (stepIdx === 0) {
      [0, 2, 4].forEach((o) =>
        [-5, 5].forEach((det) => {
          const os = c.createOscillator();
          const g = c.createGain();
          const lp = c.createBiquadFilter();
          os.type = "sawtooth";
          os.frequency.value = mtof(note(deg + o, 1));
          os.detune.value = det;
          lp.type = "lowpass";
          lp.frequency.value = audiobook ? 480 : 880;
          env(g, at, 0.7, beat * 4.2, audiobook ? 0.025 : 0.042);
          os.connect(lp);
          lp.connect(g);
          g.connect(bus!);
          os.start(at);
          os.stop(at + beat * 4.9);
        }),
      );
    }

    if (!audiobook) {
      // Sub-bass sine pulse
      if (stepIdx % 2 === 0) {
        const os = c.createOscillator();
        const g = c.createGain();
        os.type = "sine";
        os.frequency.value = mtof(note(deg, -1));
        env(g, at, 0.012, beat * 0.9, 0.26);
        os.connect(g);
        g.connect(bus);
        os.start(at);
        os.stop(at + beat);
      }

      // Triangle melodic arpeggio
      const arp = [0, 2, 4, 7, 4, 2, 5, 3][stepIdx];
      const os = c.createOscillator();
      const g = c.createGain();
      os.type = "triangle";
      os.frequency.value = mtof(note(deg + arp, 2));
      env(g, at, 0.008, beat * 0.72, stepIdx % 2 ? 0.055 : 0.095);
      os.connect(g);
      g.connect(bus);
      os.start(at);
      os.stop(at + beat);

      // Soft brushed hi-hat texture for rich upper-band EQ response
      if (noiseBuf) {
        const ns = c.createBufferSource();
        const hp = c.createBiquadFilter();
        const ng = c.createGain();
        ns.buffer = noiseBuf;
        hp.type = "highpass";
        hp.frequency.value = 7200;
        ng.gain.value = stepIdx % 2 ? 0.065 : 0.028;
        ns.connect(hp);
        hp.connect(ng);
        ng.connect(bus);
        ns.start(at);
      }
    }
  };

  let next = c.currentTime + 0.06;
  let n = 0;
  procTimer = window.setInterval(() => {
    if (!ctx || ctx.state !== "running") return;
    while (next < ctx.currentTime + 0.4) {
      sched(n++, next);
      next += (beat / 2) / Math.max(0.5, Math.min(2, music.get().rate));
    }
  }, 75);
}

function startTick() {
  if (tickTimer !== null) return;
  let last = performance.now();
  let savedAt = 0;
  tickTimer = window.setInterval(() => {
    const now = performance.now();
    const dt = (now - last) / 1000;
    last = now;

    const s = music.get();
    if (!s.visible || !s.playing) return;
    const id = s.queue[s.index];
    const n = id ? get(id) : undefined;
    if (!n) return;

    if (s.synthMode) {
      const nextTime = s.time + dt * s.rate;
      music.set({ time: nextTime });
      if (n.name.endsWith(".m4b") && now - savedAt > 3500) {
        savedAt = now;
        savePos(id, nextTime, s.duration || 210);
      }
      if (nextTime >= (s.duration || 210)) {
        step(1);
        return;
      }
    }

    if (s.sleepAt && Date.now() >= s.sleepAt) {
      pauseMusic();
      music.set({ sleepAt: 0 });
      toast("Sleep timer ended — playback paused");
    }
  }, 250);
}

function syncNativeSession() {
  if (!isNativeRuntime()) return;
  const s = music.get();
  const id = s.queue[s.index];
  const n = id ? get(id) : undefined;
  if (!n) return;
  nativeUpdateMediaSession(
    n.name.replace(/\.[^.]+$/, ""),
    n.parent ? get(n.parent)?.name ?? "OmniVault" : "OmniVault",
    s.playing,
    s.time * 1000,
    (s.duration || 0) * 1000,
  );
}

export function toggleShuffle() {
  const next = !music.get().shuffle;
  save("ov.shuffle", next);
  music.set({ shuffle: next });
}

export function cycleRepeat() {
  const cur = music.get().repeat;
  const next: "off" | "all" | "one" = cur === "off" ? "all" : cur === "all" ? "one" : "off";
  save("ov.repeat", next);
  music.set({ repeat: next });
}

export function toggleFavorite(id: string) {
  const favs = music.get().favorites;
  const next = favs.includes(id) ? favs.filter((x) => x !== id) : [...favs, id];
  save("ov.audioFavs", next);
  music.set({ favorites: next });
}

export function toggleEqBypass() {
  const next = !music.get().eqEnabled;
  save("ov.eqEnabled", next);
  music.set({ eqEnabled: next });
  const c = ctx;
  if (c && filters.length) {
    const eq = next ? music.get().eq : EQ_PRESETS.Flat;
    filters.forEach((f, i) => f.gain.setTargetAtTime(eq[i] ?? 0, c.currentTime, 0.008));
    if (bassNode) bassNode.gain.setTargetAtTime(next ? music.get().bass : 0, c.currentTime, 0.008);
  }
  toast(next ? "10-Band EQ enabled" : "Direct audio (EQ bypass)");
}

export function openAudioFullscreen() {
  if (music.get().queue.length) {
    music.set({ mode: "full", visible: true });
  }
}

export function minimizeAudio() {
  if (music.get().queue.length) {
    music.set({ mode: "mini", visible: true });
  } else {
    music.set({ mode: "closed", visible: false });
  }
}

export function playMusic(queue: string[], index = 0, opts?: { mode?: "full" | "mini" }) {
  const id = queue[index];
  const n = id ? get(id) : undefined;
  if (!n) return;
  const targetMode = opts?.mode ?? "full";

  const c = ensureCtx();
  if (suspendTimer !== null) {
    window.clearTimeout(suspendTimer);
    suspendTimer = null;
  }
  c?.resume().catch(() => {});
  if (c && bus) {
    bus.gain.cancelScheduledValues(c.currentTime);
    bus.gain.setTargetAtTime(1, c.currentTime, 0.02);
  }
  stopProc();
  if (audio) audio.pause();

  const isBook = n.name.endsWith(".m4b");
  const saved = resume.get().pos[id];
  const startAt = isBook && saved && saved.p < saved.d - 2 ? saved.p : 0;

  if (n.blob || (n.realPath && isNativeRuntime())) {
    // Same-origin stream URL on native APK allows Web Audio EQ + AnalyserNode without file:// CORS muting
    if (!audio) {
      audio = new Audio();
      audio.crossOrigin = "anonymous";
      audio.addEventListener("loadedmetadata", () => {
        if (audio && Number.isFinite(audio.duration)) {
          music.set({ duration: audio.duration });
          syncNativeSession();
        }
      });
      audio.addEventListener("timeupdate", () => {
        if (audio && !music.get().synthMode) {
          const s = music.get();
          music.set({ time: audio.currentTime, duration: audio.duration || s.duration });
          const curId = s.queue[s.index];
          if (curId && get(curId)?.name.endsWith(".m4b")) savePos(curId, audio.currentTime, audio.duration || 1);
        }
      });
      audio.addEventListener("play", () => {
        if (!music.get().synthMode) {
          music.set({ playing: true });
          syncNativeSession();
        }
      });
      audio.addEventListener("pause", () => {
        if (!music.get().synthMode) {
          music.set({ playing: false });
          syncNativeSession();
        }
      });
      audio.addEventListener("ended", () => {
        if (music.get().synthMode) return;
        const st = music.get();
        if (st.repeat === "one") {
          seekMusic(0);
          audio?.play().catch(() => {});
        } else if (st.repeat === "all" || st.index < st.queue.length - 1) {
          step(1);
        } else {
          pauseMusic();
        }
      });
    }
    if (!mediaSrcBound && music.get().eqEnabled && c && bus) {
      try {
        const src = c.createMediaElementSource(audio);
        src.connect(bus);
        mediaSrcBound = true;
      } catch {
        // Direct hardware audio fallback if WebView rejects createMediaElementSource
        music.set({ eqEnabled: false });
      }
    }
    let url = urls.get(id);
    if (!url) {
      url = n.blob ? URL.createObjectURL(n.blob) : localFileStreamUrl(n.realPath!);
      urls.set(id, url);
    }
    audio.src = url;
    audio.volume = Math.max(0, Math.min(1, ui.get().volume / 100));
    audio.playbackRate = music.get().rate;
    audio.currentTime = startAt;
    music.set({ queue, index, visible: true, mode: targetMode, playing: true, time: startAt, duration: 180, synthMode: false });
    audio.play().catch(() => {
      music.set({ playing: false });
      toast(`Could not play ${n.name}`);
    });
  } else {
    // Continuous multi-voice Web Audio ambient synth fallback for VFS demo tracks
    const dur = isBook ? 420 : 185 + (hash32(n.name) % 90);
    music.set({ queue, index, visible: true, mode: targetMode, playing: true, time: startAt, duration: dur, synthMode: true });
    startProc(n.name, isBook);
  }
  syncNativeSession();
  startTick();
}

export function toggleMusic() {
  const s = music.get();
  if (!s.queue.length) return;
  if (s.playing) {
    pauseMusic();
  } else {
    if (suspendTimer !== null) {
      window.clearTimeout(suspendTimer);
      suspendTimer = null;
    }
    const c = ensureCtx();
    c?.resume().catch(() => {});
    if (c && bus) {
      bus.gain.cancelScheduledValues(c.currentTime);
      bus.gain.setTargetAtTime(1, c.currentTime, 0.02);
    }
    if (s.synthMode) {
      const n = get(s.queue[s.index]);
      music.set({ playing: true });
      if (n) startProc(n.name, n.name.endsWith(".m4b"));
      startTick();
    } else if (audio?.src) {
      audio.play().catch(() => {});
      music.set({ playing: true });
      syncNativeSession();
    }
  }
}

function cutBusAndSuspend() {
  const c = ctx;
  if (suspendTimer !== null) {
    window.clearTimeout(suspendTimer);
    suspendTimer = null;
  }
  if (c && bus) {
    bus.gain.cancelScheduledValues(c.currentTime);
    bus.gain.setTargetAtTime(0.0001, c.currentTime, 0.02);
    suspendTimer = window.setTimeout(() => {
      suspendTimer = null;
      if (!music.get().playing) {
        c.suspend().catch(() => {});
      }
    }, 45);
  }
}

export function pauseMusic() {
  stopProc();
  audio?.pause();
  music.set({ playing: false });
  syncNativeSession();
  cutBusAndSuspend();
}

export function seekMusic(t: number) {
  const s = music.get();
  const clamped = Math.max(0, Math.min(t, s.duration || 0));
  if (!s.synthMode && audio) {
    audio.currentTime = clamped;
  }
  music.set({ time: clamped });
  syncNativeSession();
}

export function step(d: number) {
  const s = music.get();
  if (!s.queue.length) return;
  const keepMode = s.mode === "mini" ? "mini" : "full";
  if (s.shuffle && s.queue.length > 1) {
    let next = Math.floor(Math.random() * s.queue.length);
    if (next === s.index) next = (next + 1) % s.queue.length;
    playMusic(s.queue, next, { mode: keepMode });
    return;
  }
  playMusic(s.queue, (s.index + d + s.queue.length) % s.queue.length, { mode: keepMode });
}

export function stopMusic() {
  stopProc();
  audio?.pause();
  music.set({ visible: false, mode: "closed", playing: false });
  cutBusAndSuspend();
}

export function setRate(r: number) {
  if (audio) audio.playbackRate = r;
  music.set({ rate: r });
}

export function setEq(eq: number[], preset = "Custom") {
  const t0 = performance.now();
  const c = ctx;
  if (c && filters.length) {
    const now = c.currentTime;
    filters.forEach((f, i) => f.gain.setTargetAtTime(eq[i] ?? 0, now, 0.004));
  }
  const applyMs = Math.max(0.02, Math.round((performance.now() - t0) * 100) / 100);
  save("ov.eq", eq);
  music.set({ eq, preset, applyMs });
}

export function setBass(v: number) {
  const t0 = performance.now();
  if (bassNode && ctx) {
    bassNode.gain.setTargetAtTime(v, ctx.currentTime, 0.004);
  }
  const applyMs = Math.max(0.02, Math.round((performance.now() - t0) * 100) / 100);
  music.set({ bass: v, applyMs });
}

/* ---------- Unified open ---------- */
export function openItem(id: string, siblings?: string[]) {
  const n = nodes.get(id);
  if (!n) return;
  const sib = siblings ?? (n.parent ? children(n.parent).filter((c) => !c.dir).map((c) => c.id) : [id]);
  const k = kindOf(n.name);
  if (k === "video") playVideo(id);
  else if (k === "audio") {
    const q = sib.filter((s) => kindOf(get(s)?.name ?? "") === "audio");
    playMusic(q, Math.max(0, q.indexOf(id)));
  } else ui.set({ viewer: { id, siblings: sib, quick: false } });
}
export const quickLook = (id: string, siblings: string[]) => ui.set({ viewer: { id, siblings, quick: true } });
