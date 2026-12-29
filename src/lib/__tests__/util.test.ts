import { describe, expect, it } from "vitest";
import { crc32, ext, fmtSize, fmtTime, kindOf, makePdf, seeded, sha256hex } from "../util";

describe("fmtSize", () => {
  it("formats decimal GB and binary GiB units", () => {
    expect(fmtSize(512, "GB")).toBe("512 B");
    expect(fmtSize(1500, "GB")).toBe("1.5 KB");
    expect(fmtSize(200_000_000, "GB")).toBe("200 MB");
    expect(fmtSize(1024, "GiB")).toBe("1.0 KiB");
    expect(fmtSize(1024 * 1024 * 1.5, "GiB")).toBe("1.5 MiB");
  });
});

describe("fmtTime", () => {
  it("formats minutes, hours, and clamps negative values", () => {
    expect(fmtTime(-5)).toBe("0:00");
    expect(fmtTime(65)).toBe("1:05");
    expect(fmtTime(3661)).toBe("1:01:01");
  });
});

describe("ext & kindOf", () => {
  it("classifies media, archive, split-archive, apk, and db files", () => {
    expect(ext("movie.MKV")).toBe("mkv");
    expect(ext("README")).toBe("");
    expect(kindOf("episode.mkv")).toBe("video");
    expect(kindOf("song.flac")).toBe("audio");
    expect(kindOf("photo.webp")).toBe("image");
    expect(kindOf("manual.pdf")).toBe("pdf");
    expect(kindOf("backup.zip.001")).toBe("archive");
    expect(kindOf("OmniVault.apk")).toBe("apk");
    expect(kindOf("data.sqlite3")).toBe("db");
    expect(kindOf("unknown.xyz")).toBe("other");
  });
});

describe("hashing helpers", () => {
  it("computes standard CRC32 and SHA-256 vectors", () => {
    const data = new TextEncoder().encode("123456789");
    expect(crc32(data)).toBe("cbf43926");
    expect(sha256hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("seeded PRNG produces deterministic sequences", () => {
    const a = seeded("omnivault");
    const b = seeded("omnivault");
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe("makePdf", () => {
  it("generates a valid PDF header, page count, and EOF marker", () => {
    const pdf = makePdf([["Page One", "Hello TV"], ["Page Two"]]);
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdf).toContain("/Count 2");
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
