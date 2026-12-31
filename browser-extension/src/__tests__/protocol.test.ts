import { describe, expect, it, vi } from "vitest";
import {
  buildPinHeaders,
  classifyUrl,
  friendlyFetchError,
  normalizeTvBaseUrl,
  parsePingResponse,
  pingTv,
  sendToTv,
  validateSendPayload,
} from "../lib/protocol";

describe("extension URL classification & payload validation", () => {
  it("classifies media, pdf, apk, and generic links accurately", () => {
    expect(classifyUrl("https://cdn.example.com/movie.mp4?hd=1")).toBe("video");
    expect(classifyUrl("https://cdn.example.com/live.m3u8")).toBe("video");
    expect(classifyUrl("https://cdn.example.com/film.mkv")).toBe("video");
    expect(classifyUrl("https://cdn.example.com/clip.webm")).toBe("video");
    expect(classifyUrl("https://example.com/whitepaper.pdf")).toBe("pdf");
    expect(classifyUrl("https://example.com/app.apk")).toBe("apk");
    expect(classifyUrl("https://example.com/page/index.html")).toBe("download");
  });

  it("normalizes TV LAN addresses with default port 8088", () => {
    expect(normalizeTvBaseUrl("192.168.1.45")).toBe("http://192.168.1.45:8088");
    expect(normalizeTvBaseUrl("192.168.1.45:9090/")).toBe("http://192.168.1.45:9090");
    expect(normalizeTvBaseUrl("http://10.0.0.12:8089")).toBe("http://10.0.0.12:8089");
    expect(normalizeTvBaseUrl("ftp://192.168.1.1")).toBeNull();
    expect(normalizeTvBaseUrl("")).toBeNull();
  });

  it("validates payload shape and PIN formatting", () => {
    expect(validateSendPayload({ url: "https://example.com/v.mp4", type: "auto", pin: "1234" }).ok).toBe(true);
    expect(validateSendPayload({ url: "data:text/html,hi", type: "auto" }).ok).toBe(false);
    expect(validateSendPayload({ url: "https://example.com/v.mp4", type: "invalid" }).ok).toBe(false);
    expect(validateSendPayload({ url: "https://example.com/v.mp4", type: "auto", pin: "12" }).ok).toBe(false);
  });

  it("sets X-Pin header cleanly when PIN is present", () => {
    expect(buildPinHeaders("9012", { "Content-Type": "application/json" })).toEqual({
      "Content-Type": "application/json",
      "X-Pin": "9012",
    });
    expect(buildPinHeaders("")).toEqual({});
  });
});

describe("extension HTTP protocol helpers", () => {
  it("parses valid /api/ping responses and rejects invalid payloads", () => {
    expect(
      parsePingResponse({ ok: true, device: "OmniVault TV (AFTSS)", version: "7.6", pinRequired: true, ip: "192.168.1.45", port: 8088 }),
    ).toEqual({
      ok: true,
      name: "OmniVault TV",
      device: "OmniVault TV (AFTSS)",
      version: "7.6",
      ip: "192.168.1.45",
      port: 8088,
      pinRequired: true,
    });
    expect(parsePingResponse({ ok: false })).toBeNull();
    expect(parsePingResponse(null)).toBeNull();
  });

  it("formats PIN mismatch and offline TV errors clearly", () => {
    expect(friendlyFetchError(null, 403, "Invalid or missing pairing PIN")).toMatch(/PIN mismatch/i);
    expect(friendlyFetchError(new Error("Failed to fetch"))).toMatch(/same Wi-Fi/i);
    expect(friendlyFetchError(new Error("timeout"))).toMatch(/unreachable or asleep/i);
  });

  it("pings active TV successfully with mocked fetch", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, device: "Fire TV Stick", version: "7.6", pinRequired: true }), { status: 200 }),
    );
    const res = await pingTv("192.168.1.50:8088", 1000, mockFetch as unknown as typeof fetch);
    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledWith("http://192.168.1.50:8088/api/ping", expect.objectContaining({ method: "GET" }));
  });

  it("posts send-to-tv payload with X-Pin header and handles 403 cleanly", async () => {
    const mockOk = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, id: "stv-1", resolvedType: "pdf", title: "Spec.pdf", status: "queued" }), { status: 200 }),
    );
    const okRes = await sendToTv(
      { id: "tv1", nickname: "Living Room", address: "192.168.1.50:8088", pin: "4821" },
      { url: "https://example.com/Spec.pdf", type: "auto" },
      1000,
      mockOk as unknown as typeof fetch,
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.resolvedType).toBe("pdf");
    expect(mockOk).toHaveBeenCalledWith(
      "http://192.168.1.50:8088/api/send-to-tv",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Pin": "4821" },
      }),
    );

    const mock403 = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: false, error: "Invalid or missing pairing PIN" }), { status: 403 }),
    );
    const badPin = await sendToTv(
      { id: "tv1", nickname: "Living Room", address: "192.168.1.50:8088", pin: "0000" },
      { url: "https://example.com/clip.mp4", type: "video" },
      1000,
      mock403 as unknown as typeof fetch,
    );
    expect(badPin.ok).toBe(false);
    expect(badPin.httpStatus).toBe(403);
    expect(badPin.error).toMatch(/PIN mismatch/i);
  });

  it("rejects non-JSON HTML 200 OK responses on both pingTv and sendToTv", async () => {
    const htmlFetch = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response("<html>Router Login</html>", { status: 200, headers: { "Content-Type": "text/html" } })),
    );
    const pingRes = await pingTv("192.168.1.1:8088", 1000, htmlFetch as unknown as typeof fetch);
    expect(pingRes.ok).toBe(false);
    if (!pingRes.ok) expect(pingRes.error).toMatch(/OmniVault TV/i);

    const sendRes = await sendToTv(
      { id: "tv1", nickname: "Router", address: "192.168.1.1:8088" },
      { url: "https://example.com/a.mp4", type: "auto" },
      1000,
      htmlFetch as unknown as typeof fetch,
    );
    expect(sendRes.ok).toBe(false);
    expect(sendRes.error).toMatch(/OmniVault TV/i);
  });

  it("preserves https:// scheme in normalizeTvBaseUrl and handles IPv6", () => {
    expect(normalizeTvBaseUrl("https://192.168.1.45:8443/")).toBe("https://192.168.1.45:8443");
    expect(normalizeTvBaseUrl("[::1]:8088")).toBe("http://[::1]:8088");
  });

  it("surfaces HTTP 429 lockout errors clearly", () => {
    expect(friendlyFetchError(null, 429, "Too many failed PIN attempts")).toMatch(/too many/i);
  });
});
