export type SendToTvType = "auto" | "video" | "download" | "pdf" | "apk";
export type ResolvedSendType = Exclude<SendToTvType, "auto">;

export interface TvDevice {
  id: string;
  nickname: string;
  address: string; // e.g. "192.168.1.45:8088" or "http://192.168.1.45:8088"
  pin?: string;
}

export interface PingResponse {
  ok: boolean;
  name: string;
  device: string;
  version: string;
  ip?: string;
  port?: number;
  pinRequired: boolean;
}

export interface SendToTvPayload {
  url: string;
  type: SendToTvType;
  title?: string;
  pin?: string;
}

export interface SendToTvResult {
  ok: boolean;
  id?: string;
  url: string;
  type: SendToTvType;
  resolvedType: ResolvedSendType;
  title: string;
  status?: string;
  error?: string;
  httpStatus?: number;
}

export interface SentHistoryItem {
  id: string;
  url: string;
  title: string;
  type: SendToTvType;
  resolvedType: ResolvedSendType;
  tvId: string;
  tvName: string;
  ok: boolean;
  error?: string;
  sentAt: number;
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

export function buildPinHeaders(pin?: string | null, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const cleaned = typeof pin === "string" ? pin.trim() : "";
  if (cleaned) {
    headers["X-Pin"] = cleaned;
  }
  return headers;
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

export function normalizeTvBaseUrl(rawAddress: string, defaultPort = 8088): string | null {
  if (typeof rawAddress !== "string") return null;
  let cleaned = rawAddress.trim().replace(/\/+$/, "");
  if (!cleaned) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned) && !/^https?:\/\//i.test(cleaned)) {
    return null;
  }
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  try {
    const u = new URL(cleaned);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname) return null;
    const port = u.port || String(defaultPort);
    return `${u.protocol}//${u.hostname}:${port}`;
  } catch {
    return null;
  }
}

export function validateSendPayload(
  input: unknown,
): { ok: true; value: { url: string; type: SendToTvType; resolvedType: ResolvedSendType; title: string; pin?: string } } | { ok: false; error: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Payload must be an object" };
  }
  const obj = input as Record<string, unknown>;
  const rawUrl = typeof obj.url === "string" ? obj.url.trim() : "";
  if (!isValidHttpUrl(rawUrl)) {
    return { ok: false, error: "Enter a valid http:// or https:// URL" };
  }
  const rawType = typeof obj.type === "string" ? obj.type.trim().toLowerCase() : "auto";
  if (!VALID_TYPES.has(rawType as SendToTvType)) {
    return { ok: false, error: "type must be auto, video, download, pdf, or apk" };
  }
  const type = rawType as SendToTvType;
  const resolvedType = resolveSendType(rawUrl, type);
  const title = deriveTitleFromUrl(rawUrl, typeof obj.title === "string" ? obj.title : undefined);
  const rawPin = typeof obj.pin === "string" ? obj.pin.trim() : "";
  if (rawPin && !isValidPin(rawPin)) {
    return { ok: false, error: "Pairing PIN must be 4 digits" };
  }
  return {
    ok: true,
    value: { url: rawUrl, type, resolvedType, title, pin: rawPin || undefined },
  };
}

export function parsePingResponse(data: unknown): PingResponse | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.ok !== true) return null;
  return {
    ok: true,
    name: typeof d.name === "string" && d.name.trim() ? d.name.trim() : "OmniVault TV",
    device: typeof d.device === "string" && d.device.trim() ? d.device.trim() : "OmniVault TV",
    version: typeof d.version === "string" && d.version.trim() ? d.version.trim() : "3.0.0",
    ip: typeof d.ip === "string" ? d.ip : undefined,
    port: typeof d.port === "number" ? d.port : undefined,
    pinRequired: Boolean(d.pinRequired),
  };
}

export function friendlyFetchError(err: unknown, httpStatus?: number, serverMsg?: string): string {
  if (httpStatus === 429) {
    return serverMsg || "Too many failed PIN attempts — wait a moment before retrying.";
  }
  if (httpStatus === 403) {
    return serverMsg && /pin/i.test(serverMsg)
      ? "PIN mismatch — check the 4-digit pairing PIN on your TV."
      : serverMsg || "Access denied by TV (HTTP 403).";
  }
  if (httpStatus === 400) {
    return serverMsg || "Invalid URL or request rejected by TV.";
  }
  if (httpStatus && httpStatus >= 500) {
    return `TV server error (HTTP ${httpStatus}).`;
  }
  if (err instanceof DOMException && err.name === "AbortError") {
    return "TV unreachable or asleep (connection timed out).";
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/abort|timeout/i.test(msg)) {
    return "TV unreachable or asleep (connection timed out).";
  }
  if (/failed to fetch|networkerror|econnrefused/i.test(msg)) {
    return "Cannot reach TV — verify OmniVault Web Connect is ON and on the same Wi-Fi.";
  }
  return serverMsg || msg || "Could not connect to TV.";
}

export async function pingTv(
  address: string,
  timeoutMs = 2800,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; info: PingResponse; baseUrl: string } | { ok: false; error: string }> {
  const baseUrl = normalizeTvBaseUrl(address);
  if (!baseUrl) {
    return { ok: false, error: "Invalid TV IP:port address (example: 192.168.1.45:8088)" };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl}/api/ping`, {
      method: "GET",
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      return { ok: false, error: friendlyFetchError(null, res.status) };
    }
    let raw: unknown;
    try {
      raw = (await res.json()) as unknown;
    } catch {
      return { ok: false, error: "Device responded, but does not look like OmniVault TV." };
    }
    const info = parsePingResponse(raw);
    if (!info) {
      return { ok: false, error: "Device responded, but does not look like OmniVault TV." };
    }
    return { ok: true, info, baseUrl };
  } catch (err) {
    return { ok: false, error: friendlyFetchError(err) };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendToTv(
  tv: TvDevice,
  payload: SendToTvPayload,
  timeoutMs = 5000,
  fetchImpl: typeof fetch = fetch,
): Promise<SendToTvResult> {
  const baseUrl = normalizeTvBaseUrl(tv.address);
  if (!baseUrl) {
    return {
      ok: false,
      url: payload.url,
      type: payload.type,
      resolvedType: resolveSendType(payload.url, payload.type),
      title: deriveTitleFromUrl(payload.url, payload.title),
      error: "Invalid TV IP:port address.",
    };
  }
  const checked = validateSendPayload({
    url: payload.url,
    type: payload.type,
    title: payload.title,
    pin: payload.pin ?? tv.pin,
  });
  if (!checked.ok) {
    return {
      ok: false,
      url: payload.url,
      type: payload.type,
      resolvedType: resolveSendType(payload.url, payload.type),
      title: deriveTitleFromUrl(payload.url, payload.title),
      error: checked.error,
    };
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const bodyObj: Record<string, string> = {
      url: checked.value.url,
      type: checked.value.type,
      title: checked.value.title,
    };
    if (checked.value.pin) bodyObj.pin = checked.value.pin;

    const res = await fetchImpl(`${baseUrl}/api/send-to-tv`, {
      method: "POST",
      headers: buildPinHeaders(checked.value.pin, { "Content-Type": "application/json" }),
      body: JSON.stringify(bodyObj),
      signal: ac.signal,
    });

    let data: Record<string, unknown> | null = null;
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      /* handled below */
    }

    if (!res.ok) {
      const serverMsg = data && typeof data.error === "string" ? data.error : undefined;
      return {
        ok: false,
        url: checked.value.url,
        type: checked.value.type,
        resolvedType: checked.value.resolvedType,
        title: checked.value.title,
        httpStatus: res.status,
        error: friendlyFetchError(null, res.status, serverMsg),
      };
    }

    if (!data || data.ok !== true) {
      const serverMsg = data && typeof data.error === "string" ? data.error : undefined;
      return {
        ok: false,
        url: checked.value.url,
        type: checked.value.type,
        resolvedType: checked.value.resolvedType,
        title: checked.value.title,
        httpStatus: res.status,
        error: serverMsg || "Device responded, but does not look like OmniVault TV.",
      };
    }

    const resolvedRaw = typeof data.resolvedType === "string" ? data.resolvedType : checked.value.resolvedType;
    const resolvedType = VALID_TYPES.has(resolvedRaw as SendToTvType) && resolvedRaw !== "auto"
      ? (resolvedRaw as ResolvedSendType)
      : checked.value.resolvedType;

    return {
      ok: true,
      id: typeof data.id === "string" ? data.id : undefined,
      url: checked.value.url,
      type: checked.value.type,
      resolvedType,
      title: typeof data.title === "string" && data.title ? data.title : checked.value.title,
      status: typeof data.status === "string" ? data.status : "queued",
      httpStatus: res.status,
    };
  } catch (err) {
    return {
      ok: false,
      url: checked.value.url,
      type: checked.value.type,
      resolvedType: checked.value.resolvedType,
      title: checked.value.title,
      error: friendlyFetchError(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
