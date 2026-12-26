import { createStore, load, save } from "./store";

export type SurfaceMode = "mica" | "glass" | "oled";
export type Layout = "home" | "commander" | "transfer";
export type RemoteSkin = "fire" | "mi";

export interface Palette {
  canvas: string;
  ambient: string;
  card: string;
  elevated: string;
  line: string;
  ink: string;
  ink2: string;
  muted: string;
  ring: string;
  focusInk: string;
  accent: string;
  fill: string;
}

export interface WallpaperPreset {
  id: string;
  name: string;
  css: string;
  tint: string;
}

export const WALLPAPERS: WallpaperPreset[] = [
  { id: "none", name: "None", css: "", tint: "#E5A952" },
  {
    id: "ember",
    name: "Ember Dusk",
    css: "radial-gradient(ellipse 80% 60% at 20% 10%, rgba(214,120,60,0.52), transparent 60%), radial-gradient(ellipse 70% 60% at 85% 80%, rgba(120,42,68,0.46), transparent 60%), linear-gradient(160deg,#1b0f12,#0b0a10)",
    tint: "#E08A4A",
  },
  {
    id: "aurora",
    name: "Deep Aurora",
    css: "radial-gradient(ellipse 70% 50% at 28% 0%, rgba(60,175,145,0.42), transparent 60%), radial-gradient(ellipse 70% 60% at 82% 72%, rgba(72,102,165,0.42), transparent 60%), linear-gradient(180deg,#07121a,#0a0b14)",
    tint: "#6FD3B6",
  },
  {
    id: "dunes",
    name: "Sand Dunes",
    css: "radial-gradient(ellipse 90% 50% at 50% 100%, rgba(210,160,90,0.48), transparent 60%), radial-gradient(ellipse 60% 40% at 80% 0%, rgba(150,90,60,0.38), transparent 60%), linear-gradient(180deg,#14100c,#0c0a08)",
    tint: "#D9A25E",
  },
  {
    id: "ink",
    name: "Midnight Ink",
    css: "radial-gradient(ellipse 80% 60% at 70% 20%, rgba(105,118,162,0.34), transparent 60%), linear-gradient(180deg,#0a0c14,#06070b)",
    tint: "#93A4E0",
  },
];

export interface ThemeConfig extends Palette {
  preset: string;
  surfaceMode: SurfaceMode;
  wallpaper: string; // "" | CSS gradient string | data:image/... URL
  wallpaperId: string; // "none" | "ember" | "aurora" | "dunes" | "ink" | "custom"
  dim: number;
  cardOpacity: number;
  contrastGuard: boolean;
  layout: Layout;
  overscan: number;
  uiScale: number;
  radius: number;
  font: "jakarta" | "system" | "serif" | "mono";
  iconStroke: number;
  rtl: boolean;
  units: "GB" | "GiB";
  dateFormat: "MMM d, yyyy" | "yyyy-MM-dd" | "dd/MM/yyyy" | "MM/dd/yy HH:mm";
  showHidden: boolean;
  rootExplorer: boolean;
  trashDays: 7 | 15 | 30;
  tileOrder: string[];
  remote: boolean;
  remoteSkin: RemoteSkin;
  appPin: string;
  pinGrace: number;
}

const dark: Palette = {
  canvas: "#090A0D",
  ambient: "rgba(168,124,68,0.22)",
  card: "#131419",
  elevated: "#1A1C23",
  line: "rgba(255,255,255,0.08)",
  ink: "#FFFFFF",
  ink2: "#9CA3AF",
  muted: "#6B7280",
  ring: "#FFFFFF",
  focusInk: "#0A0B0E",
  accent: "#E5A952",
  fill: "rgba(255,255,255,0.08)",
};

export const PRESETS: { name: string; p: Palette & { surfaceMode?: SurfaceMode; wallpaper?: string; wallpaperId?: string } }[] = [
  { name: "Liquid Glass Obsidian", p: { ...dark, surfaceMode: "mica", wallpaper: "", wallpaperId: "none" } },
  { name: "AMOLED Pitch Black", p: { ...dark, canvas: "#000000", ambient: "rgba(0,0,0,0)", card: "#0A0A0C", elevated: "#111114", line: "rgba(255,255,255,0.11)", surfaceMode: "oled", wallpaper: "", wallpaperId: "none" } },
  { name: "Slate Dark Material You", p: { ...dark, canvas: "#0F1318", ambient: "rgba(120,140,165,0.20)", card: "#1A2028", elevated: "#232A34", accent: "#C9B38A", wallpaper: "", wallpaperId: "none" } },
  { name: "Warm Espresso Bento", p: { ...dark, canvas: "#120D0A", ambient: "rgba(190,120,60,0.28)", card: "#1D1611", elevated: "#271E17", ink2: "#B8A79A", muted: "#86766A", accent: "#E8A35C", wallpaper: "", wallpaperId: "none" } },
  { name: "Nord / Alpine", p: { ...dark, canvas: "#1F242E", ambient: "rgba(160,180,200,0.18)", card: "#2A303C", elevated: "#333B49", ink2: "#B6BFCC", muted: "#8892A2", accent: "#EBCB8B", wallpaper: "", wallpaperId: "none" } },
  { name: "Dynamic Wallpaper Accent", p: { ...dark, card: "#14151B", wallpaper: WALLPAPERS[1].css, wallpaperId: "ember", accent: WALLPAPERS[1].tint } },
  { name: "Pure Light", p: { canvas: "#F2F3F5", ambient: "rgba(229,169,82,0.20)", card: "#FFFFFF", elevated: "#F8F8FA", line: "rgba(10,11,14,0.10)", ink: "#0A0B0E", ink2: "#4B5563", muted: "#6B7280", ring: "#0A0B0E", focusInk: "#FFFFFF", accent: "#A86A12", fill: "rgba(10,11,14,0.07)", wallpaper: "", wallpaperId: "none" } },
  { name: "Warm Paper", p: { canvas: "#EFE9DD", ambient: "rgba(190,140,70,0.20)", card: "#F9F5EC", elevated: "#FFFCF5", line: "rgba(60,45,20,0.13)", ink: "#1F1A12", ink2: "#5A5142", muted: "#756B5A", ring: "#1F1A12", focusInk: "#FFFCF5", accent: "#96600F", fill: "rgba(60,45,20,0.08)", wallpaper: "", wallpaperId: "none" } },
];

export const DEFAULT_THEME: ThemeConfig = {
  ...dark,
  preset: "Liquid Glass Obsidian",
  surfaceMode: "mica",
  wallpaper: "",
  wallpaperId: "none",
  dim: 55,
  cardOpacity: 100,
  contrastGuard: true,
  layout: "home",
  overscan: 4.2,
  uiScale: 100,
  radius: 18,
  font: "jakarta",
  iconStroke: 1.4,
  rtl: false,
  units: "GB",
  dateFormat: "MMM d, yyyy",
  showHidden: false,
  rootExplorer: false,
  trashDays: 15,
  tileOrder: ["Movies", "Music", "Downloads", "LAN & Cloud", "Vault"],
  remote: false,
  remoteSkin: "fire",
  appPin: "",
  pinGrace: 30,
};

const savedTheme = load<Partial<ThemeConfig>>("ov.theme", {});
// Strip any legacy remote HTTP wallpaper URL from previous sessions
if (savedTheme.wallpaper && /^https?:\/\//i.test(savedTheme.wallpaper)) {
  savedTheme.wallpaper = "";
  savedTheme.wallpaperId = "none";
}

export const theme = createStore<ThemeConfig>({ ...DEFAULT_THEME, ...savedTheme });
theme.subscribe(() => save("ov.theme", theme.get()));

export function applyPreset(name: string) {
  const p = PRESETS.find((x) => x.name === name);
  if (p) theme.set({ ...p.p, preset: name });
}

export function setWallpaperPreset(id: string) {
  const wp = WALLPAPERS.find((w) => w.id === id);
  if (!wp) return;
  const patch: Partial<ThemeConfig> = { wallpaperId: id, wallpaper: wp.css };
  if (theme.get().preset === "Dynamic Wallpaper Accent") {
    patch.accent = wp.tint;
  }
  theme.set(patch);
}

/* ---------- WCAG colour maths & auto-contrast guard ---------- */
export const hexToRgb = (h: string): [number, number, number] => {
  let s = h.replace("#", "").trim();
  if (s.length === 3) s = s.split("").map((c) => c + c).join("");
  const n = parseInt(s.padEnd(6, "0").slice(0, 6), 16);
  if (Number.isNaN(n)) return [128, 128, 128];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const rgbToHex = (r: number, g: number, b: number) =>
  "#" +
  [r, g, b]
    .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();

function chan(v: number) {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string) {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

export function contrast(a: string, b: string) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function mix(a: string, b: string, t: number) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}

/** Nudge `fg` toward black or white until contrast on `bg` reaches `min` (WCAG AA = 4.5). */
export function ensureContrast(fg: string, bg: string, min = 4.5) {
  if (contrast(fg, bg) >= min) return fg;
  const target = luminance(bg) > 0.4 ? "#000000" : "#FFFFFF";
  let out = fg;
  for (let i = 1; i <= 24; i++) {
    out = mix(fg, target, i / 24);
    if (contrast(out, bg) >= min) break;
  }
  return out;
}

export const readableInk = (bg: string) =>
  contrast("#0A0B0E", bg) >= contrast("#FFFFFF", bg) ? "#0A0B0E" : "#FFFFFF";

/** Average saturated colour from an image data URL (for Dynamic Wallpaper Accent). */
export function avgColor(url: string): Promise<string> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = c.height = 16;
        const x = c.getContext("2d");
        if (!x) return res("#E5A952");
        x.drawImage(img, 0, 0, 16, 16);
        const d = x.getImageData(0, 0, 16, 16).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          const mn = Math.min(d[i], d[i + 1], d[i + 2]);
          const w = 1 + (mx - mn) / 32;
          r += d[i] * w;
          g += d[i + 1] * w;
          b += d[i + 2] * w;
          n += w;
        }
        res(rgbToHex(r / n, g / n, b / n));
      } catch {
        res("#E5A952");
      }
    };
    img.onerror = () => res("#E5A952");
    img.src = url;
  });
}

export function effectiveBg(t: ThemeConfig) {
  if (!t.wallpaper) return t.card;
  const wp = WALLPAPERS.find((w) => w.id === t.wallpaperId);
  const baseWall = wp?.tint ? mix("#14151B", wp.tint, 0.25) : "#22242C";
  const scrimBg = mix(baseWall, t.canvas, Math.min(1, t.dim / 100));
  return mix(scrimBg, t.card, Math.min(1, t.cardOpacity / 100));
}

export function effectiveTokens(t: ThemeConfig) {
  const cardBg = effectiveBg(t);
  if (!t.contrastGuard) {
    return { ink: t.ink, ink2: t.ink2, muted: t.muted, accent: t.accent, focusInk: t.focusInk, cardBg };
  }
  const ink = ensureContrast(t.ink, cardBg, 7);
  const ink2 = ensureContrast(t.ink2, cardBg, 4.5);
  const muted = ensureContrast(t.muted, t.canvas, 4.5);
  const accent = ensureContrast(t.accent, cardBg, 4.5);
  const focusInk = readableInk(t.ring);
  return { ink, ink2, muted, accent, focusInk, cardBg };
}

export interface ContrastCheck {
  label: string;
  raw: number;
  ratio: number;
  adjusted: boolean;
  pass: boolean;
}

export function contrastReport(t: ThemeConfig): ContrastCheck[] {
  const e = effectiveTokens(t);
  const mk = (label: string, rawFg: string, effFg: string, bg: string): ContrastCheck => {
    const raw = contrast(rawFg, bg);
    const ratio = contrast(effFg, bg);
    return { label, raw, ratio, adjusted: rawFg.toUpperCase() !== effFg.toUpperCase(), pass: ratio >= 4.5 };
  };
  return [
    mk("Body ink", t.ink, e.ink, e.cardBg),
    mk("Secondary ink", t.ink2, e.ink2, e.cardBg),
    mk("Muted ink", t.muted, e.muted, t.canvas),
    mk("Accent", t.accent, e.accent, e.cardBg),
  ];
}

const FONTS = {
  jakarta: "'Plus Jakarta Sans Variable', Inter, system-ui, sans-serif",
  system: "system-ui, -apple-system, Roboto, sans-serif",
  serif: "Charter, 'Iowan Old Style', Georgia, serif",
  mono: "'JetBrains Mono Variable', ui-monospace, monospace",
};

export function cssVars(t: ThemeConfig): Record<string, string> {
  const e = effectiveTokens(t);
  const alpha = Math.round((t.cardOpacity / 100) * 100);
  const mixBg = (c: string) => `color-mix(in srgb, ${c} ${alpha}%, transparent)`;
  return {
    "--canvas": t.canvas,
    "--ambient": t.surfaceMode === "oled" ? "rgba(0,0,0,0)" : t.ambient,
    "--card": mixBg(t.card),
    "--elevated": mixBg(t.elevated),
    "--solid": t.elevated,
    "--line": t.line,
    "--ink": e.ink,
    "--ink2": e.ink2,
    "--muted": e.muted,
    "--ring": t.ring,
    "--focus-ink": e.focusInk,
    "--accent": e.accent,
    "--accent-ink": readableInk(e.accent),
    "--fill": t.fill,
    "--radius": `${(t.radius / 14).toFixed(3)}rem`,
    "--font": FONTS[t.font],
    "--stroke": String(t.iconStroke),
    "--ui-scale": String(t.uiScale / 100),
  };
}
