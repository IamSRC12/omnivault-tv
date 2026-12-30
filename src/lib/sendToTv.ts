import { createStore, load, save } from "./store";

export type SendToTvType = "auto" | "video" | "download" | "pdf" | "apk";
export type ResolvedSendType = Exclude<SendToTvType, "auto">;

export interface SendToTvPayload {
  url: string;
  type?: SendToTvType;
  title?: string;
  pin?: string;
}

export interface ValidatedSendPayload {
  url: string;
  type: SendToTvType;
  resolvedType: ResolvedSendType;
  title: string;
  pin?: string;
}

export interface SendToTvToastItem {
  id: string;
  url: string;
  title: string;
  requestedType: SendToTvType;
  resolvedType: ResolvedSendType;
  status: "arrived" | "downloading" | "ready" | "playing" | "error";
  downloadedBytes: number;
  totalBytes: number;
  path?: string;
  fileId?: string;
  error?: string;
  createdAt: number;
}

const VALID_TYPES = new Set<SendToTvType>(["auto", "video", "download", "pdf", "apk"]);
const VIDEO_EXTS = new Set(["mp4", "mkv", "m3u8", "mpd", "webm", "mov", "avi", "m4v", "ts", "flv", "wmv"]);
const PDF_EXTS = new Set(["pdf"]);
const APK_EXTS = new Set(["apk", "apks", "xapk"]);

export function extractUrlExtension(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const pathname = decodeURIComponent(parsed.pathname || "");
    const last = pathname.split("/").pop() || "";
    const dot = last.lastIndexOf(".");
    if (dot <= 0 || dot === last.length - 1) return "";
    return last.slice(dot + 1).toLowerCase();
  } catch {
    const clean = rawUrl.split(/[?#]/)[0];
    const last = clean.split("/").pop() || "";
    const dot = last.lastIndexOf(".");
    if (dot <= 0 || dot === last.length - 1) return "";
    return last.slice(dot + 1).toLowerCase();
  }
}

export function classifyUrl(rawUrl: string): ResolvedSendType {
  const e = extractUrlExtension(rawUrl);
  if (VIDEO_EXTS.has(e)) return "video";
  if (PDF_EXTS.has(e)) return "pdf";
  if (APK_EXTS.has(e)) return "apk";
  return "download";
}

export function resolveSendType(url: string, requestedType: SendToTvType = "auto"): ResolvedSendType {
  return requestedType === "auto" ? classifyUrl(url) : requestedType;
}

export function deriveTitleFromUrl(rawUrl: string, explicitTitle?: string): string {
  const cleanExplicit = typeof explicitTitle === "string" ? explicitTitle.trim() : "";
  if (cleanExplicit) return cleanExplicit.slice(0, 140);
  try {
    const parsed = new URL(rawUrl);
    const last = decodeURIComponent((parsed.pathname || "").split("/").pop() || "").trim();
    if (last && last !== "/") return last.slice(0, 140);
    return parsed.hostname || rawUrl.slice(0, 140);
  } catch {
    return rawUrl.slice(0, 140);
  }
}

export function isValidHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 4096) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidPin(pin: string): boolean {
  return /^\d{4}$/.test(pin.trim());
}

export function normalizePin(pin?: string | null): string {
  if (typeof pin !== "string") return "";
  return pin.trim();
}

export function buildPinHeaders(pin?: string | null, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const cleaned = normalizePin(pin);
  if (cleaned) headers["X-Pin"] = cleaned;
  return headers;
}

export function validateSendPayload(
  input: unknown,
): { ok: true; value: ValidatedSendPayload } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Payload must be a JSON object" };
  }
  const obj = input as Record<string, unknown>;
  const rawUrl = typeof obj.url === "string" ? obj.url.trim() : "";
  if (!isValidHttpUrl(rawUrl)) {
    return { ok: false, error: "URL must be a valid http:// or https:// address" };
  }

  const rawType = typeof obj.type === "string" ? obj.type.trim().toLowerCase() : "auto";
  if (!VALID_TYPES.has(rawType as SendToTvType)) {
    return { ok: false, error: "type must be one of: auto, video, download, pdf, apk" };
  }
  const type = rawType as SendToTvType;
  const resolvedType = resolveSendType(rawUrl, type);
  const title = deriveTitleFromUrl(rawUrl, typeof obj.title === "string" ? obj.title : undefined);
  const pin = typeof obj.pin === "string" && obj.pin.trim() ? obj.pin.trim() : undefined;

  if (pin !== undefined && !isValidPin(pin)) {
    return { ok: false, error: "PIN must be exactly 4 digits" };
  }

  return {
    ok: true,
    value: { url: rawUrl, type, resolvedType, title, pin },
  };
}

export function genPairingPin(): string {
  return String(1000 + Math.floor(Math.random() * 9000));
}

export interface LanPairingState {
  pinEnabled: boolean;
  pin: string;
}

const initialPairing = load<Partial<LanPairingState>>("ov.lanPairing", {});
export const lanPairing = createStore<LanPairingState>({
  pinEnabled: typeof initialPairing.pinEnabled === "boolean" ? initialPairing.pinEnabled : true,
  pin: typeof initialPairing.pin === "string" && isValidPin(initialPairing.pin) ? initialPairing.pin : "4821",
});

lanPairing.subscribe(() => {
  save("ov.lanPairing", lanPairing.get());
});

export function getEffectiveLanPin(): string {
  const s = lanPairing.get();
  return s.pinEnabled ? s.pin : "";
}

export function syncLanPinToNative(): void {
  if (typeof window === "undefined") return;
  try {
    window.OmniVaultNative?.setWebConnectPin?.(getEffectiveLanPin());
  } catch {
    /* ignore */
  }
}

export function setLanPinEnabled(enabled: boolean): void {
  lanPairing.set({ pinEnabled: enabled });
  syncLanPinToNative();
}

export function setLanPin(pin: string): boolean {
  if (!isValidPin(pin)) return false;
  lanPairing.set({ pin: pin.trim() });
  syncLanPinToNative();
  return true;
}

export function regenerateLanPin(): string {
  const next = genPairingPin();
  lanPairing.set({ pin: next });
  syncLanPinToNative();
  return next;
}

/* ---------- Active Send-to-TV toast overlay state ---------- */
export const sendToTvItems = createStore<{ items: SendToTvToastItem[] }>({ items: [] });

export function upsertSendToTvItem(item: SendToTvToastItem): void {
  sendToTvItems.set((s) => {
    const idx = s.items.findIndex((x) => x.id === item.id);
    if (idx >= 0) {
      const copy = [...s.items];
      copy[idx] = { ...copy[idx], ...item };
      return { items: copy };
    }
    return { items: [item, ...s.items].slice(0, 3) };
  });
}

export function patchSendToTvItem(id: string, patch: Partial<SendToTvToastItem>): void {
  sendToTvItems.set((s) => ({
    items: s.items.map((x) => (x.id === id ? { ...x, ...patch } : x)),
  }));
}

export function dismissSendToTvItem(id: string): void {
  sendToTvItems.set((s) => ({ items: s.items.filter((x) => x.id !== id) }));
}
