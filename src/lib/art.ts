/* 100% offline deterministic procedural artwork + real 64-bit perceptual dHash */

const PALETTES: [string, string, string, string][] = [
  ["#0d111a", "#6e4b25", "#e5a952", "#161a24"], // Obsidian & warm amber
  ["#17111a", "#7c4236", "#d98c6a", "#140d12"], // Ember dusk
  ["#0c1619", "#28585b", "#99c9bf", "#0a1114"], // Deep fjord
  ["#131420", "#464d6d", "#b9c4e0", "#0b0c14"], // Midnight slate
  ["#19120d", "#6e4829", "#e0b070", "#110c09"], // Espresso dune
  ["#111824", "#3d556e", "#a8c6dc", "#0b0f17"], // Alpine blue
];

const MAX_ART_CACHE = 40;
const MAX_HASH_CACHE = 200;
const cache = new Map<string, string>();
const hashCache = new Map<string, string>();

function lruGet(map: Map<string, string>, key: string): string | undefined {
  const val = map.get(key);
  if (val !== undefined) {
    map.delete(key);
    map.set(key, val);
  }
  return val;
}

function lruSet(map: Map<string, string>, key: string, val: string, max: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Paint a rich obsidian/amber editorial scene onto a canvas (deterministic per seed + variant). */
export function drawArt(c: HTMLCanvasElement | OffscreenCanvas, seed: string, variant = 0) {
  const w = c.width;
  const h = c.height;
  const ctx = c.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) return;

  const base = hash32(seed);
  const r = rng(base);
  const pal = PALETTES[base % PALETTES.length];

  // Sky / backdrop gradient
  const sky = ctx.createLinearGradient(0, 0, w * 0.25, h);
  sky.addColorStop(0, pal[0]);
  sky.addColorStop(0.55, pal[1]);
  sky.addColorStop(1, pal[3]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Subtle stars in upper region
  ctx.fillStyle = "rgba(255,248,232,0.55)";
  const stars = Math.min(70, Math.floor((w * h) / 4200));
  for (let i = 0; i < stars; i++) {
    const sx = r() * w;
    const sy = r() * h * 0.56;
    const sr = 0.5 + r() * 1.4;
    ctx.globalAlpha = 0.15 + r() * 0.55;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Celestial glow / horizon sun
  const sx = w * (0.22 + r() * 0.56);
  const sy = h * (0.28 + r() * 0.26);
  const sr = Math.min(w, h) * (0.1 + r() * 0.08);
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr * 3.8);
  glow.addColorStop(0, pal[2]);
  glow.addColorStop(0.28, "rgba(229,169,82,0.34)");
  glow.addColorStop(1, "rgba(229,169,82,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "rgba(255,244,218,0.92)";
  ctx.beginPath();
  ctx.arc(sx, sy, sr * 0.58, 0, Math.PI * 2);
  ctx.fill();

  // Layered mountain / horizon silhouettes
  for (let l = 0; l < 4; l++) {
    const y0 = h * (0.48 + l * 0.13);
    const amp = h * (0.11 - l * 0.015);
    const f1 = 1 + r() * 2.8;
    const f2 = 2.8 + r() * 4.5;
    const p1 = r() * Math.PI * 2;
    const p2 = r() * Math.PI * 2;
    const shade = Math.max(6, 28 - l * 6);
    ctx.fillStyle = `rgba(${shade}, ${shade + 1}, ${shade + 5}, ${0.42 + l * 0.18})`;
    ctx.beginPath();
    ctx.moveTo(0, h);
    const step = Math.max(2, Math.floor(w / 140));
    for (let x = 0; x <= w; x += step) {
      const t = x / w;
      const y = y0 + Math.sin(t * f1 * 6.283 + p1) * amp + Math.sin(t * f2 * 6.283 + p2) * amp * 0.32;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  }

  // Water / reflection sheen strip at bottom
  const refl = ctx.createLinearGradient(0, h * 0.72, 0, h);
  refl.addColorStop(0, "rgba(229,169,82,0.06)");
  refl.addColorStop(1, "rgba(0,0,0,0.52)");
  ctx.fillStyle = refl;
  ctx.fillRect(0, h * 0.72, w, h * 0.28);

  // Subtle variant shift (keeps burst/edited photos perceptually close for real dHash matching)
  if (variant) {
    const vr = rng(base + variant * 977);
    ctx.fillStyle = `rgba(255,${204 + Math.floor(vr() * 34)},165,${0.03 + (variant % 3) * 0.015})`;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "rgba(255,255,255,0.045)";
    ctx.beginPath();
    ctx.arc(w * vr(), h * vr(), Math.min(w, h) * 0.035, 0, Math.PI * 2);
    ctx.fill();
  }

  // Cinematic vignette
  const vg = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.72);
  vg.addColorStop(0, "rgba(0,0,0,0)");
  vg.addColorStop(1, "rgba(0,0,0,0.46)");
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, w, h);
}

/** Generate and cache a deterministic data URL for posters, album covers, and demo photos. */
export function artUrl(seed: string, variant = 0, w = 640, h = 360): string {
  const key = `${seed}|${variant}|${w}x${h}`;
  const hit = lruGet(cache, key);
  if (hit) return hit;
  if (typeof document === "undefined") return "";
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  drawArt(c, seed, variant);
  const url = c.toDataURL("image/jpeg", 0.84);
  lruSet(cache, key, url, MAX_ART_CACHE);
  return url;
}

/** Compute real pixel-level 64-bit difference hash (dHash) as a 64-char binary string. */
export function dHash(src: CanvasImageSource): string {
  const c = document.createElement("canvas");
  c.width = 9;
  c.height = 8;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return "0".repeat(64);
  ctx.drawImage(src, 0, 0, 9, 8);
  const d = ctx.getImageData(0, 0, 9, 8).data;
  const gray = (i: number) => d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  let bits = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits += gray(y * 9 + x) > gray(y * 9 + x + 1) ? "1" : "0";
    }
  }
  return bits;
}

/** Compute real Hamming distance between two 64-bit dHash strings. */
export function hamming(a: string, b: string): number {
  let n = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) n++;
  }
  return n;
}

export function dHashOfSeed(seed: string, variant = 0): string {
  const key = `${seed}|${variant}`;
  const hit = lruGet(hashCache, key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 320;
  c.height = 180;
  drawArt(c, seed, variant);
  const bits = dHash(c);
  lruSet(hashCache, key, bits, MAX_HASH_CACHE);
  return bits;
}

export function dHashFromUrl(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        resolve(dHash(img));
      } catch (err) {
        reject(err);
      }
    };
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

export function hashToHex(bits: string): string {
  let out = "";
  for (let i = 0; i < 64; i += 4) {
    out += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return out;
}
