import { describe, expect, it } from "vitest";
import {
  buildPinHeaders,
  classifyUrl,
  deriveTitleFromUrl,
  extractUrlExtension,
  isValidHttpUrl,
  isValidPin,
  patchSendToTvItem,
  resolveSendType,
  sendToTvItems,
  upsertSendToTvItem,
  validateSendPayload,
} from "../sendToTv";

describe("sendToTv URL classification", () => {
  it("extracts extensions cleanly while ignoring query strings and hashes", () => {
    expect(extractUrlExtension("https://cdn.example.com/movies/dune.MKV?token=abc#t=10")).toBe("mkv");
    expect(extractUrlExtension("https://example.com/stream/master.m3u8?exp=999")).toBe("m3u8");
    expect(extractUrlExtension("https://example.com/docs/manual%20v2.pdf")).toBe("pdf");
    expect(extractUrlExtension("https://example.com/no-extension/page")).toBe("");
  });

  it("auto-classifies video, pdf, apk, and fallback download URLs", () => {
    expect(classifyUrl("https://cdn.example.com/clip.mp4")).toBe("video");
    expect(classifyUrl("https://cdn.example.com/live/playlist.m3u8?sig=1")).toBe("video");
    expect(classifyUrl("https://cdn.example.com/show.mkv")).toBe("video");
    expect(classifyUrl("https://cdn.example.com/demo.webm")).toBe("video");
    expect(classifyUrl("https://docs.example.com/guide.pdf")).toBe("pdf");
    expect(classifyUrl("https://dl.example.com/app-release.apk")).toBe("apk");
    expect(classifyUrl("https://dl.example.com/bundle.xapk")).toBe("apk");
    expect(classifyUrl("https://example.com/archive.zip")).toBe("download");
    expect(classifyUrl("https://example.com/article")).toBe("download");
  });

  it("honors explicit route overrides over auto-detection", () => {
    expect(resolveSendType("https://example.com/watch?v=123", "video")).toBe("video");
    expect(resolveSendType("https://example.com/clip.mp4", "download")).toBe("download");
    expect(resolveSendType("https://example.com/clip.mp4", "auto")).toBe("video");
  });
});

describe("sendToTv payload validation", () => {
  it("validates http/https URLs and rejects unsafe schemes", () => {
    expect(isValidHttpUrl("http://192.168.1.5:8088/file.mp4")).toBe(true);
    expect(isValidHttpUrl("https://example.com/doc.pdf")).toBe(true);
    expect(isValidHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isValidHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isValidHttpUrl("")).toBe(false);
  });

  it("accepts valid payloads and fills defaults", () => {
    const res = validateSendPayload({
      url: "https://cdn.example.com/test%20video.mp4?token=1",
      type: "auto",
      pin: "4821",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.resolvedType).toBe("video");
      expect(res.value.title).toBe("test video.mp4");
      expect(res.value.pin).toBe("4821");
    }
  });

  it("rejects invalid payloads, types, and malformed PINs", () => {
    expect(validateSendPayload(null).ok).toBe(false);
    expect(validateSendPayload({ url: "ftp://example.com/a.mp4" }).ok).toBe(false);
    expect(validateSendPayload({ url: "https://example.com/a.mp4", type: "torrent" }).ok).toBe(false);
    expect(validateSendPayload({ url: "https://example.com/a.mp4", pin: "12ab" }).ok).toBe(false);
    expect(validateSendPayload({ url: "https://example.com/a.mp4", pin: "123" }).ok).toBe(false);
  });

  it("derives readable titles cleanly", () => {
    expect(deriveTitleFromUrl("https://example.com/a.pdf", "My Manual")).toBe("My Manual");
    expect(deriveTitleFromUrl("https://example.com/")).toBe("example.com");
  });
});

describe("sendToTv PIN header handling", () => {
  it("validates 4-digit PINs strictly", () => {
    expect(isValidPin("0000")).toBe(true);
    expect(isValidPin("4821")).toBe(true);
    expect(isValidPin("482")).toBe(false);
    expect(isValidPin("48210")).toBe(false);
    expect(isValidPin("abcd")).toBe(false);
  });

  it("attaches X-Pin header only when PIN is non-empty", () => {
    expect(buildPinHeaders(" 4821 ", { "Content-Type": "application/json" })).toEqual({
      "Content-Type": "application/json",
      "X-Pin": "4821",
    });
    expect(buildPinHeaders("", { "Content-Type": "application/json" })).toEqual({
      "Content-Type": "application/json",
    });
    expect(buildPinHeaders(undefined)).toEqual({});
  });
});

describe("sendToTv toast queue & progress resilience", () => {
  it("preserves prior fileId when intermediate progress patch omits it", () => {
    sendToTvItems.set({ items: [] });
    upsertSendToTvItem({
      id: "stv-keep-id",
      url: "https://example.com/a.pdf",
      title: "a.pdf",
      requestedType: "auto",
      resolvedType: "pdf",
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: 100,
      fileId: "node-123",
      createdAt: 1,
    });
    patchSendToTvItem("stv-keep-id", {
      status: "downloading",
      downloadedBytes: 50,
      totalBytes: 100,
      fileId: undefined,
    });
    const item = sendToTvItems.get().items.find((x) => x.id === "stv-keep-id");
    expect(item?.fileId).toBe("node-123");
    expect(item?.downloadedBytes).toBe(50);
  });

  it("does not drop out-of-order ready progress emitted before item arrival", () => {
    sendToTvItems.set({ items: [] });
    patchSendToTvItem("stv-early", {
      status: "ready",
      downloadedBytes: 2048,
      totalBytes: 2048,
      path: "/storage/emulated/0/Download/tiny.pdf",
    });
    upsertSendToTvItem({
      id: "stv-early",
      url: "https://example.com/tiny.pdf",
      title: "tiny.pdf",
      requestedType: "auto",
      resolvedType: "pdf",
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: 0,
      createdAt: 2,
    });
    const item = sendToTvItems.get().items.find((x) => x.id === "stv-early");
    expect(item?.status).toBe("ready");
    expect(item?.downloadedBytes).toBe(2048);
    expect(item?.path).toBe("/storage/emulated/0/Download/tiny.pdf");
  });

  it("evicts oldest finished toast instead of an active download when capped at 3", () => {
    sendToTvItems.set({ items: [] });
    upsertSendToTvItem({
      id: "stv-active",
      url: "https://example.com/big.apk",
      title: "big.apk",
      requestedType: "apk",
      resolvedType: "apk",
      status: "downloading",
      downloadedBytes: 10,
      totalBytes: 100,
      createdAt: 1,
    });
    for (let i = 1; i <= 3; i++) {
      upsertSendToTvItem({
        id: `stv-done-${i}`,
        url: `https://example.com/done${i}.pdf`,
        title: `done${i}.pdf`,
        requestedType: "pdf",
        resolvedType: "pdf",
        status: "ready",
        downloadedBytes: 10,
        totalBytes: 10,
        createdAt: 1 + i,
      });
    }
    const ids = sendToTvItems.get().items.map((x) => x.id);
    expect(ids).toContain("stv-active");
    expect(ids.length).toBe(3);
  });
});
