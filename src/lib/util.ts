import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { ThemeConfig } from "./theme";

export function fmtSize(b: number, units: ThemeConfig["units"] = "GB") {
  const k = units === "GiB" ? 1024 : 1000;
  const u = units === "GiB" ? ["B", "KiB", "MiB", "GiB", "TiB"] : ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = b;
  while (n >= k && i < u.length - 1) {
    n /= k;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)} ${u[i]}`;
}

export function fmtDate(ts: number, f: ThemeConfig["dateFormat"]) {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  const M = d.toLocaleString("en-US", { month: "short" });
  if (f === "yyyy-MM-dd") return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  if (f === "dd/MM/yyyy") return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
  if (f === "MM/dd/yy HH:mm") return `${p(d.getMonth() + 1)}/${p(d.getDate())}/${String(d.getFullYear()).slice(2)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${M} ${d.getDate()}, ${d.getFullYear()}`;
}

export function fmtTime(s: number) {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export const ext = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

export type Kind = "video" | "audio" | "image" | "pdf" | "text" | "archive" | "apk" | "db" | "other";
export function kindOf(name: string): Kind {
  const e = ext(name);
  if (/\.(zip|7z)\.\d{3}$/i.test(name)) return "archive";
  if (["mp4", "mkv", "webm", "mov", "avi", "m3u8", "mpd", "ts"].includes(e)) return "video";
  if (["mp3", "flac", "wav", "ogg", "m4a", "m4b", "aac", "opus"].includes(e)) return "audio";
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(e)) return "image";
  if (e === "pdf") return "pdf";
  if (["txt", "md", "json", "js", "ts", "tsx", "html", "htm", "css", "xml", "srt", "vtt", "ass", "lrc", "log", "ini", "csv", "yaml", "yml", "conf", "sh", "py", "kt", "java", "prop"].includes(e)) return "text";
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "cab", "z01"].includes(e)) return "archive";
  if (["apk", "apks", "xapk"].includes(e)) return "apk";
  if (["db", "sqlite", "sqlite3"].includes(e)) return "db";
  return "other";
}

export function seeded(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
}

/** Deterministic sample bytes for demo files that have no real payload. */
export function synthBytes(seed: string, name: string, n = 65536) {
  const r = seeded(seed);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (r() * 256) | 0;
  const magic: Record<string, number[]> = {
    zip: [0x50, 0x4b, 3, 4], apk: [0x50, 0x4b, 3, 4], mkv: [0x1a, 0x45, 0xdf, 0xa3], mp4: [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70],
    flac: [0x66, 0x4c, 0x61, 0x43], mp3: [0x49, 0x44, 0x33], rar: [0x52, 0x61, 0x72, 0x21], "7z": [0x37, 0x7a, 0xbc, 0xaf], jpg: [0xff, 0xd8, 0xff, 0xe0],
  };
  out.set(magic[ext(name)] ?? []);
  return out;
}

export const toHex = (u: Uint8Array) => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");

export function crc32(data: Uint8Array) {
  let c = ~0;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c >>> 0).toString(16).padStart(8, "0");
}

export function allHashes(d: Uint8Array) {
  return { MD5: toHex(md5(d)), "SHA-1": toHex(sha1(d)), "SHA-256": toHex(sha256(d)), CRC32: crc32(d) };
}
export const sha256hex = (d: Uint8Array) => toHex(sha256(d));

/** Build a small but fully valid PDF with real text pages. */
export function makePdf(pages: string[][]) {
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ");
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  pages.forEach((lines, i) => {
    const esc = (s: string) => s.replace(/[\\()]/g, "\\$&");
    const body = lines.map((l, j) => `BT /F1 ${j === 0 ? 22 : 12} Tf 56 ${780 - j * 24 - (j ? 14 : 0)} Td (${esc(l)}) Tj ET`).join("\n");
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  });
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return out;
}

/** Synthesise a short ambient loop as WAV so the EQ processes real audio. */
export function makeWav(seed: string, seconds = 32) {
  const rate = 22050;
  const n = rate * seconds;
  const r = seeded(seed);
  const root = [110, 123.47, 130.81, 98, 146.83][Math.floor(r() * 5)];
  const prog = [[1, 1.25, 1.5], [1.333, 1.667, 2], [1.125, 1.333, 1.667], [1.5, 1.875, 2.25]];
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  const beat = 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const chord = prog[Math.floor(t / 4) % 4];
    let s = 0;
    for (const m of chord) s += Math.sin(2 * Math.PI * root * 2 * m * t) * 0.09 + Math.sin(2 * Math.PI * root * 4 * m * t) * 0.025;
    const step = Math.floor(t / (beat / 2));
    const note = chord[step % 3] * 8 * root;
    const env = Math.exp(-((t % (beat / 2)) * 14));
    s += Math.sin(2 * Math.PI * note * t) * env * 0.12;
    const kt = t % beat;
    s += Math.sin(2 * Math.PI * (50 + 60 * Math.exp(-kt * 30)) * kt) * Math.exp(-kt * 9) * 0.35;
    if (step % 2) s += (Math.random() - 0.5) * Math.exp(-((t % (beat / 2)) * 60)) * 0.18;
    const fade = Math.min(1, t * 2, (seconds - t) * 2);
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s * fade)) * 32000, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}
