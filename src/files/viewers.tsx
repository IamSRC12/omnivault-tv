import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import PdfWorker from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&inline";
import initSqlJs, { type Database } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { ArrowUpToLine, ChevronLeft, ChevronRight, Code2, ExternalLink, FlipHorizontal2, FlipVertical2, MousePointerClick, Pause, Play, Redo2, RefreshCw, RotateCw, Save, Undo2, ZoomIn, ZoomOut, FileWarning, Folder } from "lucide-react";
import { Btn, Ltr, Screen, Seg } from "@/components/ui";
import { focusFirst, useRemote } from "@/lib/dpad";
import { isNativeRuntime, localFileStreamUrl, nativeOpenWith, nativeShareFile } from "@/lib/native";
import { toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { add, children, get, getBlob, getText, isWritable, mountZip, resolveImageUrl, sizeOf, uniqueName, update, vfsStore, VNode } from "@/lib/vfs";
import { ext, fmtDate, fmtSize, kindOf } from "@/lib/util";
import { openItem } from "@/media/engine";
import { ApkInspector } from "@/tabs/Apps";

const writableDir = (n: VNode) => (isWritable(n.parent!) ? n.parent! : "downloads");

/* ---------- Hex ---------- */
function HexView({ n }: { n: VNode }) {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [off, setOff] = useState(0);
  const [bytes, setBytes] = useState<Uint8Array>(new Uint8Array());
  const [jump, setJump] = useState("");
  const [q, setQ] = useState("");
  const [hit, setHit] = useState<[number, number]>([-1, 0]);
  const PAGE = 16 * 15;
  useEffect(() => void getBlob(n).then(setBlob), [n.id]);
  useEffect(() => void blob?.slice(off, off + PAGE).arrayBuffer().then((a) => setBytes(new Uint8Array(a))), [blob, off]);
  const goto = (o: number) => setOff(Math.max(0, Math.min((Math.ceil((blob?.size ?? 1) / 16) - 1) * 16, Math.floor(o / 16) * 16)));
  const search = async () => {
    if (!blob || !q) return;
    const data = new Uint8Array(await blob.slice(0, 16e6).arrayBuffer());
    const isHex = /^([0-9a-f]{2}\s*)+$/i.test(q);
    const pat = isHex ? q.replace(/\s/g, "").match(/../g)!.map((h) => parseInt(h, 16)) : [...new TextEncoder().encode(q)];
    const from = hit[0] >= 0 ? hit[0] + 1 : 0;
    const find = (start: number) => {
      for (let i = start; i <= data.length - pat.length; i++) if (pat.every((b, k) => data[i + k] === b)) return i;
      return -1;
    };
    let i = find(from);
    if (i < 0) i = find(0);
    setHit([i, pat.length]);
    if (i >= 0) goto(i);
    else toast("Pattern not found");
  };
  const inHit = (o: number) => hit[0] >= 0 && o >= hit[0] && o < hit[0] + hit[1];
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input mono w-40" dir="ltr" placeholder="Offset 0x…" value={jump} onChange={(e) => setJump(e.target.value)} onKeyDown={(e) => e.key === "Enter" && goto(Number(jump.startsWith("0x") ? jump : `0x${jump}`) || 0)} />
        <Btn sm onClick={() => goto(Number(jump.startsWith("0x") ? jump : `0x${jump}`) || 0)}>Jump</Btn>
        <input className="input mono w-52" dir="ltr" placeholder="Search hex or ASCII" value={q} onChange={(e) => { setQ(e.target.value); setHit([-1, 0]); }} onKeyDown={(e) => e.key === "Enter" && search()} />
        <Btn sm onClick={search}>Find next</Btn>
        <span className="flex-1" />
        <Btn sm onClick={() => goto(off - PAGE)} disabled={off === 0}><ChevronLeft size={14} /> Prev</Btn>
        <Btn sm data-autofocus onClick={() => goto(off + PAGE)} disabled={!blob || off + PAGE >= blob.size}>Next <ChevronRight size={14} /></Btn>
      </div>
      <div className="card mono min-h-0 flex-1 overflow-auto p-4 text-[0.93rem] leading-[1.57rem]" dir="ltr">
        {Array.from({ length: Math.ceil(bytes.length / 16) }, (_, r) => {
          const row = bytes.subarray(r * 16, r * 16 + 16);
          return (
            <div key={r} className="flex gap-6 whitespace-pre">
              <span className="text-accent">{(off + r * 16).toString(16).padStart(8, "0")}</span>
              <span className="w-[28.57rem]">
                {Array.from(row, (b, i) => (
                  <span key={i} className={inHit(off + r * 16 + i) ? "hex-hit" : ""}>{b.toString(16).padStart(2, "0")}{i === 7 ? "  " : " "}</span>
                ))}
              </span>
              <span className="text-ink2">
                {Array.from(row, (b, i) => (
                  <span key={i} className={inHit(off + r * 16 + i) ? "hex-hit" : ""}>{b >= 32 && b < 127 ? String.fromCharCode(b) : "·"}</span>
                ))}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mono text-[0.82rem] text-muted">{blob?.size.toLocaleString()} bytes{!n.blob && n.text == null && !n.url ? " (sample payload)" : ""} · windowed read {PAGE} B</div>
    </div>
  );
}

/* ---------- Text / code / HTML editor ---------- */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function highlight(src: string, e: string) {
  if (!["js", "ts", "tsx", "json", "html", "css", "py", "java", "kt", "sh"].includes(e)) return esc(src);
  const re = /(\/\/[^\n]*|<!--[\s\S]*?-->|#[^\n]*(?=\n|$))|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`)|\b(const|let|var|function|return|export|import|from|async|await|if|else|for|def|class|new|true|false|null|print)\b|\b(\d+(?:\.\d+)?)\b|(<\/?[a-zA-Z][\w-]*|\/?>)/g;
  let out = "";
  let last = 0;
  for (const m of src.matchAll(re)) {
    if (m[1]?.startsWith("#") && !["py", "sh"].includes(e)) continue;
    out += esc(src.slice(last, m.index));
    const color = m[1] ? "var(--muted)" : m[2] ? "#b5cf8f" : m[3] ? "var(--accent)" : m[4] ? "#d6a6a0" : "#c8b7e8";
    out += `<span style="color:${color}">${esc(m[0])}</span>`;
    last = m.index! + m[0].length;
  }
  return out + esc(src.slice(last));
}

function TextView({ n }: { n: VNode }) {
  const [val, setVal] = useState("");
  const [hist, setHist] = useState<{ past: string[]; future: string[] }>({ past: [], future: [] });
  const [eol, setEol] = useState<"LF" | "CRLF">("LF");
  const [enc, setEnc] = useState("utf-8");
  const [find, setFind] = useState("");
  const [rep, setRep] = useState("");
  const [preview, setPreview] = useState(false);
  const [dirty, setDirty] = useState(false);
  const pre = useRef<HTMLPreElement>(null);
  const isHtml = ["html", "htm"].includes(ext(n.name));
  useEffect(() => {
    getBlob(n).then(async (b) => {
      const t = new TextDecoder(enc).decode(await b.arrayBuffer());
      setEol(t.includes("\r\n") ? "CRLF" : "LF");
      setVal(t.replace(/\r\n/g, "\n"));
      setHist({ past: [], future: [] });
      setDirty(false);
    });
  }, [n.id, enc]);
  const change = (next: string) => {
    setHist((h) => ({ past: [...h.past.slice(-100), val], future: [] }));
    setVal(next);
    setDirty(true);
  };
  const undo = () => {
    if (!hist.past.length) return;
    setHist({ past: hist.past.slice(0, -1), future: [val, ...hist.future] });
    setVal(hist.past[hist.past.length - 1]);
  };
  const redo = () => {
    if (!hist.future.length) return;
    setHist({ past: [...hist.past, val], future: hist.future.slice(1) });
    setVal(hist.future[0]);
  };
  const save = () => {
    const text = eol === "CRLF" ? val.replace(/\n/g, "\r\n") : val;
    let data: BlobPart = text;
    if (enc === "utf-16le") data = new Uint16Array([...text].map((c) => c.charCodeAt(0)));
    if (enc === "iso-8859-1") data = new Uint8Array([...text].map((c) => c.charCodeAt(0) & 255));
    const blob = new Blob([data]);
    if (isWritable(n.parent!)) update(n.id, { blob, text: enc === "utf-8" ? text : undefined, size: blob.size, mtime: Date.now() });
    else add("downloads", { name: uniqueName("downloads", n.name), blob, text });
    setDirty(false);
    toast(isWritable(n.parent!) ? "Saved" : "Source is read-only — saved a copy to Download");
  };
  const count = find ? val.split(find).length - 1 : 0;
  const font = "mono whitespace-pre p-4 text-[0.96rem] leading-[1.5rem] m-0";
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Btn sm kind={dirty ? "primary" : undefined} onClick={save}><Save size={14} /> Save</Btn>
        <Btn sm onClick={undo} disabled={!hist.past.length}><Undo2 size={14} /> Undo</Btn>
        <Btn sm onClick={redo} disabled={!hist.future.length}><Redo2 size={14} /> Redo</Btn>
        <Seg value={eol} options={["LF", "CRLF"] as const} onChange={(v) => { setEol(v); setDirty(true); }} />
        <Btn sm onClick={() => setEnc(enc === "utf-8" ? "utf-16le" : enc === "utf-16le" ? "iso-8859-1" : "utf-8")}>{enc.toUpperCase()}</Btn>
        {isHtml && <Btn sm on={preview} onClick={() => setPreview(!preview)}>HTML preview</Btn>}
        <input className="input w-36 !py-1" dir="ltr" placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} />
        <input className="input w-36 !py-1" dir="ltr" placeholder="Replace" value={rep} onChange={(e) => setRep(e.target.value)} />
        <Btn sm disabled={!count} onClick={() => change(val.split(find).join(rep))}>Replace all{find ? ` (${count})` : ""}</Btn>
      </div>
      <div className="flex min-h-0 flex-1 gap-3" dir="ltr">
        <div className="card relative min-h-0 flex-1 overflow-hidden">
          <pre ref={pre} aria-hidden className={`${font} pointer-events-none absolute inset-0 overflow-hidden`} dangerouslySetInnerHTML={{ __html: highlight(val, ext(n.name)) + "\n" }} />
          <textarea
            data-autofocus
            spellCheck={false}
            wrap="off"
            aria-label="Editor"
            className={`${font} absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent text-transparent`}
            style={{ caretColor: "var(--ink)" }}
            value={val}
            onChange={(e) => change(e.target.value)}
            onScroll={(e) => {
              pre.current!.scrollTop = e.currentTarget.scrollTop;
              pre.current!.scrollLeft = e.currentTarget.scrollLeft;
            }}
          />
        </div>
        {preview && <iframe sandbox="" title="HTML preview" srcDoc={val} className="card w-[45%] bg-white" />}
      </div>
    </div>
  );
}

/* ---------- Dedicated Fullscreen HTML Viewer ---------- */
const HTML_INTERACTIVE_SEL =
  'button:not([disabled]), a[href], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [role="button"], [onclick]';

function HtmlView({ n }: { n: VNode }) {
  const [val, setVal] = useState("");
  const [showSource, setShowSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [btnMode, setBtnMode] = useState(false);
  const [btnIdx, setBtnIdx] = useState(0);
  const [btnCount, setBtnCount] = useState(0);
  const [scrollPct, setScrollPct] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const nativeUrl = isNativeRuntime() && n.realPath ? localFileStreamUrl(n.realPath) : "";

  useEffect(() => {
    if (nativeUrl && !showSource) return;
    let dead = false;
    void getBlob(n)
      .then((b) => b.text())
      .then((t) => {
        if (!dead) setVal(t);
      })
      .catch(() => {
        if (!dead) setVal("");
      });
    return () => {
      dead = true;
    };
  }, [n.id, nativeUrl, showSource, reloadKey]);

  const getIframeDoc = (): Document | null => {
    try {
      return frameRef.current?.contentDocument ?? null;
    } catch {
      return null;
    }
  };

  const getInteractiveEls = (): HTMLElement[] => {
    const doc = getIframeDoc();
    if (!doc) return [];
    return Array.from(doc.querySelectorAll<HTMLElement>(HTML_INTERACTIVE_SEL)).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
    });
  };

  const clearIframeHighlight = () => {
    const doc = getIframeDoc();
    if (!doc) return;
    doc.querySelectorAll<HTMLElement>("[data-ov-hl]").forEach((el) => {
      el.style.outline = el.dataset.ovPrevOutline ?? "";
      el.style.outlineOffset = el.dataset.ovPrevOffset ?? "";
      delete el.dataset.ovHl;
      delete el.dataset.ovPrevOutline;
      delete el.dataset.ovPrevOffset;
    });
  };

  const highlightIframeBtn = (idx: number) => {
    clearIframeHighlight();
    const els = getInteractiveEls();
    setBtnCount(els.length);
    if (!els.length) return;
    const clamped = Math.max(0, Math.min(els.length - 1, idx));
    const el = els[clamped];
    el.dataset.ovHl = "1";
    el.dataset.ovPrevOutline = el.style.outline;
    el.dataset.ovPrevOffset = el.style.outlineOffset;
    el.style.outline = "3px solid #E5A952";
    el.style.outlineOffset = "2px";
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    setBtnIdx(clamped);
  };

  const exitBtnMode = () => {
    clearIframeHighlight();
    setBtnMode(false);
  };

  const enterBtnMode = () => {
    const els = getInteractiveEls();
    setBtnCount(els.length);
    if (!els.length) {
      if (nativeUrl && window.OmniVaultNative?.openBrowser) {
        toast("No buttons detected — opening TV Browser cursor");
        window.OmniVaultNative.openBrowser(nativeUrl);
      } else {
        toast("No clickable buttons found on this page");
      }
      return;
    }
    setBtnMode(true);
    setTimeout(() => highlightIframeBtn(0), 20);
  };

  const focusToolbar = () => {
    const btn = toolbar.current?.querySelector<HTMLElement>("button:not([disabled])");
    btn?.focus({ preventScroll: true });
  };

  const syncScrollPct = () => {
    try {
      const fr = frameRef.current;
      const doc = fr?.contentDocument;
      const win = fr?.contentWindow;
      if (doc && win) {
        const maxY = Math.max(0, doc.documentElement.scrollHeight - win.innerHeight);
        setScrollPct(maxY > 0 ? Math.min(100, Math.round((win.scrollY / maxY) * 100)) : 0);
        return;
      }
    } catch {
      /* cross-origin fallback */
    }
    const el = wrap.current;
    if (el) {
      const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
      setScrollPct(maxY > 0 ? Math.min(100, Math.round((el.scrollTop / maxY) * 100)) : 0);
    }
  };

  const scrollToTop = () => {
    try {
      const win = frameRef.current?.contentWindow;
      if (win) {
        win.scrollTo({ top: 0, behavior: "smooth" });
        setTimeout(syncScrollPct, 220);
      }
    } catch {
      /* ignore */
    }
    if (wrap.current) wrap.current.scrollTo({ top: 0, behavior: "smooth" });
    setScrollPct(0);
  };

  const scrollFrameOrWrap = (dy: number, smooth = true): boolean => {
    try {
      const fr = frameRef.current;
      const doc = fr?.contentDocument;
      const win = fr?.contentWindow;
      if (doc && win) {
        const curY = win.scrollY;
        const maxY = Math.max(0, doc.documentElement.scrollHeight - win.innerHeight);
        if (dy < 0 && curY > 4) {
          win.scrollBy({ top: dy, behavior: smooth ? "smooth" : "auto" });
          setScrollPct(maxY > 0 ? Math.max(0, Math.round(((curY + dy) / maxY) * 100)) : 0);
          return true;
        }
        if (dy > 0 && curY < maxY - 4) {
          win.scrollBy({ top: dy, behavior: smooth ? "smooth" : "auto" });
          setScrollPct(maxY > 0 ? Math.min(100, Math.round(((curY + dy) / maxY) * 100)) : 100);
          return true;
        }
        if (maxY > 4) return false;
      }
    } catch {
      /* cross-origin sandbox fallback */
    }
    const el = wrap.current;
    if (el) {
      const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
      if (dy < 0 && el.scrollTop > 4) {
        el.scrollBy({ top: dy, behavior: smooth ? "smooth" : "auto" });
        setScrollPct(maxY > 0 ? Math.max(0, Math.round(((el.scrollTop + dy) / maxY) * 100)) : 0);
        return true;
      }
      if (dy > 0 && el.scrollTop < maxY - 4) {
        el.scrollBy({ top: dy, behavior: smooth ? "smooth" : "auto" });
        setScrollPct(maxY > 0 ? Math.min(100, Math.round(((el.scrollTop + dy) / maxY) * 100)) : 100);
        return true;
      }
    }
    return false;
  };

  // Menu key jumps straight to HtmlView toolbar from ANY scroll position
  useRemote("menu", () => {
    exitBtnMode();
    focusToolbar();
  }, !showSource);

  // Back exits Button Selection mode before closing the viewer
  useRemote("back", () => {
    exitBtnMode();
    wrap.current?.focus({ preventScroll: true });
  }, btnMode && !showSource);

  // Rewind / FF keys scroll full pages smoothly
  useRemote("rew", () => {
    scrollFrameOrWrap(-Math.round((wrap.current?.clientHeight ?? 520) * 0.78), true);
  }, !showSource);
  useRemote("ff", () => {
    scrollFrameOrWrap(Math.round((wrap.current?.clientHeight ?? 520) * 0.78), true);
  }, !showSource);

  useEffect(() => () => clearIframeHighlight(), [n.id, reloadKey, showSource]);

  const onFrameLoad = () => {
    setBtnCount(getInteractiveEls().length);
    syncScrollPct();
    try {
      const win = frameRef.current?.contentWindow;
      if (win) {
        win.addEventListener("scroll", syncScrollPct, { passive: true });
      }
    } catch {
      /* cross-origin sandbox */
    }
  };

  if (showSource) {
    return (
      <div className="flex h-full flex-col gap-2">
        <div className="flex items-center gap-2">
          <Btn sm kind="solid" onClick={() => setShowSource(false)}>
            Rendered View
          </Btn>
          <span className="text-[0.82rem] text-muted">Viewing HTML source code</span>
        </div>
        <div className="min-h-0 flex-1">
          <TextView n={n} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-2.5">
      <div
        ref={toolbar}
        className="flex flex-wrap items-center gap-2"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            wrap.current?.focus({ preventScroll: true });
          }
          // ArrowUp lets dpad.ts move cleanly up to the Viewer top bar (Open With… / Share / Hex / Back)
        }}
      >
        <Btn sm onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))} aria-label="Zoom out">
          <ZoomOut size={14} />
        </Btn>
        <Btn sm onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </Btn>
        <Btn sm onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.15).toFixed(2)))} aria-label="Zoom in">
          <ZoomIn size={14} />
        </Btn>
        <Btn
          sm
          on={btnMode}
          kind={btnMode ? "solid" : undefined}
          onClick={() => {
            if (btnMode) {
              exitBtnMode();
              wrap.current?.focus({ preventScroll: true });
            } else {
              enterBtnMode();
              wrap.current?.focus({ preventScroll: true });
            }
          }}
        >
          <MousePointerClick size={14} /> {btnMode ? `Buttons (${btnIdx + 1}/${btnCount})` : `Buttons${btnCount ? ` (${btnCount})` : ""}`}
        </Btn>
        <Btn sm onClick={scrollToTop} aria-label="Scroll to top">
          <ArrowUpToLine size={14} /> Top
        </Btn>
        <span className="mono rounded-full bg-fill/70 px-2 py-0.5 text-[0.76rem] text-ink2">{scrollPct}%</span>
        <Btn sm onClick={() => setReloadKey((k) => k + 1)} aria-label="Reload page">
          <RefreshCw size={14} /> Reload
        </Btn>
        {nativeUrl && window.OmniVaultNative?.openBrowser && (
          <Btn sm kind="primary" onClick={() => window.OmniVaultNative?.openBrowser(nativeUrl)}>
            <ExternalLink size={14} /> TV Browser
          </Btn>
        )}
        <span className="flex-1" />
        <span className="text-[0.74rem] text-muted">
          {btnMode ? "◀/▶ Next button · OK Click · Back Exit" : "OK = Click buttons · ◀/Menu = Toolbar"}
        </span>
        <Btn sm onClick={() => { exitBtnMode(); setShowSource(true); }}>
          <Code2 size={14} /> View Source
        </Btn>
      </div>

      <div
        ref={wrap}
        data-focus
        data-autofocus
        data-native-enter="true"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (!btnMode) {
              enterBtnMode();
            } else {
              const els = getInteractiveEls();
              const target = els[btnIdx];
              if (target) {
                target.click();
                target.focus?.();
                setTimeout(() => {
                  const updated = getInteractiveEls();
                  setBtnCount(updated.length);
                  if (updated.length) highlightIframeBtn(Math.min(btnIdx, updated.length - 1));
                }, 80);
              }
            }
            return;
          }
          if (btnMode) {
            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
              e.preventDefault();
              e.stopPropagation();
              highlightIframeBtn(btnIdx + 1);
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
              e.preventDefault();
              e.stopPropagation();
              if (btnIdx <= 0 && e.key === "ArrowUp") {
                exitBtnMode();
                focusToolbar();
              } else {
                highlightIframeBtn(btnIdx - 1);
              }
            }
            return;
          }
          // Scroll mode
          if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            scrollFrameOrWrap(e.repeat ? 340 : 220, !e.repeat);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            if (!scrollFrameOrWrap(e.repeat ? -340 : -220, !e.repeat)) {
              focusToolbar();
            }
          } else if (e.key === "ArrowLeft") {
            // Instant escape to toolbar from ANY scroll position
            e.preventDefault();
            e.stopPropagation();
            focusToolbar();
          } else if (e.key === "ArrowRight") {
            // Page down shortcut or enter button selection
            e.preventDefault();
            e.stopPropagation();
            scrollFrameOrWrap(Math.round((wrap.current?.clientHeight ?? 520) * 0.72), true);
          }
        }}
        className="card min-h-0 flex-1 overflow-auto rounded-2xl border-2 border-transparent bg-white focus:!border-ring"
      >
        <div
          className="h-full w-full origin-top-left"
          style={
            zoom === 1
              ? { width: "100%", height: "100%" }
              : {
                  width: `${(100 / zoom).toFixed(2)}%`,
                  height: `${(100 / zoom).toFixed(2)}%`,
                  transform: `scale(${zoom})`,
                  transformOrigin: "top left",
                }
          }
        >
          {nativeUrl ? (
            <iframe
              key={`${n.id}-${reloadKey}`}
              ref={frameRef}
              title={n.name}
              src={nativeUrl}
              onLoad={onFrameLoad}
              className="block h-full w-full border-0 bg-white"
            />
          ) : (
            <iframe
              key={`${n.id}-${reloadKey}`}
              ref={frameRef}
              title={n.name}
              sandbox="allow-scripts allow-forms allow-popups"
              srcDoc={val}
              onLoad={onFrameLoad}
              className="block h-full w-full border-0 bg-white"
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- SQLite ---------- */
let SQL: ReturnType<typeof initSqlJs> | null = null;
function SqliteView({ n }: { n: VNode }) {
  const [db, setDb] = useState<Database | null>(null);
  const [tables, setTables] = useState<string[]>([]);
  const [table, setTable] = useState("");
  const [page, setPage] = useState(0);
  const [sql, setSql] = useState("SELECT title, year, size_gb FROM movies WHERE watched = 0 ORDER BY size_gb DESC");
  const [result, setResult] = useState<{ cols: string[]; rows: unknown[][] } | null>(null);
  const [err, setErr] = useState("");
  const PAGE = 8;
  useEffect(() => {
    let dead = false;
    let d: Database | null = null;
    (async () => {
      try {
        SQL ??= initSqlJs({ locateFile: () => wasmUrl });
        const S = await SQL;
        if (n.note === "sql-script" || (!n.blob && n.text != null)) {
          d = new S.Database();
          d.run(n.text!);
        } else d = new S.Database(new Uint8Array(await (await getBlob(n)).arrayBuffer()));
        const t = (d.exec("SELECT name FROM sqlite_master WHERE type='table'")[0]?.values ?? []).map((r) => String(r[0]));
        if (dead) return;
        setDb(d);
        setTables(t);
        setTable(t[0] ?? "");
      } catch (e) {
        setErr(`Cannot open database: ${(e as Error).message}`);
      }
    })();
    return () => {
      dead = true;
    };
  }, [n.id]);
  const query = (q: string) => {
    const r = db!.exec(q)[0];
    return r ? { cols: r.columns, rows: r.values as unknown[][] } : { cols: [], rows: [] };
  };
  let grid = result;
  let total = 0;
  if (db && !result && table) {
    total = Number(query(`SELECT COUNT(*) FROM "${table}"`).rows[0][0]);
    grid = query(`SELECT * FROM "${table}" LIMIT ${PAGE} OFFSET ${page * PAGE}`);
  }
  const run = () => {
    if (!/^\s*(select|with|pragma|explain)\b/i.test(sql) || /;\s*\S/.test(sql) || /pragma[^;]*=/i.test(sql)) return setErr("Read-only viewer: single SELECT / WITH / PRAGMA statements only.");
    try {
      setResult(query(sql));
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="flex h-full flex-col gap-3" dir="ltr">
      <div className="flex gap-2">
        <input className="input mono flex-1" value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} aria-label="SQL query" />
        <Btn kind="solid" onClick={run} disabled={!db}>Run</Btn>
      </div>
      {err && <div className="text-[0.93rem] text-accent">{err}</div>}
      <div className="flex flex-wrap gap-2">
        {tables.map((t, i) => (
          <Btn key={t} sm data-autofocus={i === 0 || undefined} kind={t === table && !result ? "solid" : undefined} onClick={() => { setTable(t); setPage(0); setResult(null); setErr(""); }}>{t}</Btn>
        ))}
        {result && <Btn sm kind="solid">Query result · {result.rows.length} rows</Btn>}
      </div>
      <div className="card min-h-0 flex-1 overflow-auto">
        <table className="mono w-full text-[0.93rem]">
          <thead>
            <tr>{grid?.cols.map((c) => <th key={c} className="border-b border-line px-4 py-2 text-start text-accent">{c}</th>)}</tr>
          </thead>
          <tbody>
            {grid?.rows.slice(0, 200).map((r, i) => (
              <tr key={i} className="border-b border-line">{r.map((v, j) => <td key={j} className="px-4 py-1.5">{String(v ?? "NULL")}</td>)}</tr>
            ))}
          </tbody>
        </table>
        {!db && !err && <div className="p-4 text-muted">Opening read-only…</div>}
      </div>
      {!result && total > 0 && (
        <div className="flex items-center justify-center gap-3">
          <Btn sm disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /> Prev</Btn>
          <span className="mono text-[0.86rem] text-ink2">Rows {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}</span>
          <Btn sm disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Next <ChevronRight size={14} /></Btn>
        </div>
      )}
    </div>
  );
}

/* ---------- PDF (crash isolated) ---------- */
let workerReady = false;
const Fallback = () => (
  <div className="flex h-full flex-col items-center justify-center gap-3 text-center" role="alert">
    <FileWarning size={56} className="text-accent" />
    <div className="text-[1.57rem] font-bold">Corrupted or unsupported PDF</div>
    <div className="max-w-md text-[1rem] text-ink2">The viewer isolated the failure. OmniVault and your files are unaffected.</div>
  </div>
);
class PdfBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <Fallback /> : this.props.children;
  }
}
function PdfPages({ n }: { n: VNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [fitMode, setFitMode] = useState<"page" | "width">("page");
  const [mode, setMode] = useState<"Original" | "Night" | "Sepia">("Original");
  const [failed, setFailed] = useState(false);
  const [boxSize, setBoxSize] = useState({ w: 1200, h: 640 });
  const totalPages = doc?.numPages ?? 0;

  useRemote("rew", () => setPage((p) => Math.max(1, p - 1)));
  useRemote("ff", () => setPage((p) => (totalPages ? Math.min(totalPages, p + 1) : p)));

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        if (!workerReady) {
          pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
          workerReady = true;
        }
        const data = new Uint8Array(await (await getBlob(n)).arrayBuffer());
        const d = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
        await d.getPage(1);
        if (!dead) setDoc(d);
      } catch {
        if (!dead) setFailed(true);
      }
    })();
    return () => {
      dead = true;
    };
  }, [n.id]);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const padT = parseFloat(cs.paddingTop) || 0;
      const padB = parseFloat(cs.paddingBottom) || 0;
      const w = Math.floor(el.clientWidth - padL - padR - 8);
      const h = Math.floor(el.clientHeight - padT - padB - 8);
      if (w > 10 && h > 10) setBoxSize({ w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    let task: pdfjs.RenderTask | null = null;
    let dead = false;
    doc
      ?.getPage(page)
      .then((p) => {
        const c = canvas.current;
        if (!c || dead) return;
        const base = p.getViewport({ scale: 1 });
        const fit =
          fitMode === "width"
            ? boxSize.w / base.width
            : Math.min(boxSize.w / base.width, boxSize.h / base.height);
        const cssScale = Math.max(0.25, fit * zoom);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const vp = p.getViewport({ scale: cssScale * dpr });
        c.width = Math.floor(vp.width);
        c.height = Math.floor(vp.height);
        c.style.width = `${Math.floor(base.width * cssScale)}px`;
        c.style.height = `${Math.floor(base.height * cssScale)}px`;
        task = p.render({ canvas: c, viewport: vp });
        task.promise.catch(() => {});
      })
      .catch(() => {
        if (!dead) setFailed(true);
      });
    return () => {
      dead = true;
      task?.cancel();
    };
  }, [doc, page, zoom, fitMode, boxSize]);

  const onFitClick = () => {
    const el = wrap.current;
    if (el) {
      el.scrollTop = 0;
      el.scrollLeft = 0;
    }
    if (zoom !== 1) {
      setZoom(1);
    } else {
      setFitMode((m) => (m === "page" ? "width" : "page"));
    }
  };

  if (failed) return <Fallback />;
  const filter = mode === "Night" ? "invert(.9) hue-rotate(180deg)" : mode === "Sepia" ? "sepia(.45) contrast(.96)" : "none";

  const onStageKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (e.key === "ArrowRight") {
      if (zoom > 1.05 && el.scrollLeft + el.clientWidth < el.scrollWidth - 8) {
        e.preventDefault();
        e.stopPropagation();
        el.scrollLeft += 120;
      } else if (totalPages && page < totalPages) {
        e.preventDefault();
        e.stopPropagation();
        setPage((p) => p + 1);
      }
    } else if (e.key === "ArrowLeft") {
      if (zoom > 1.05 && el.scrollLeft > 8) {
        e.preventDefault();
        e.stopPropagation();
        el.scrollLeft -= 120;
      } else if (page > 1) {
        e.preventDefault();
        e.stopPropagation();
        setPage((p) => p - 1);
      }
    } else if (e.key === "ArrowUp") {
      if (el.scrollTop > 8) {
        e.preventDefault();
        e.stopPropagation();
        el.scrollTop -= 120;
      } else {
        const firstBtn = toolbar.current?.querySelector<HTMLElement>("button:not([disabled])");
        if (firstBtn) {
          e.preventDefault();
          e.stopPropagation();
          firstBtn.focus({ preventScroll: true });
        }
      }
    } else if (e.key === "ArrowDown") {
      if (el.scrollTop + el.clientHeight < el.scrollHeight - 8) {
        e.preventDefault();
        e.stopPropagation();
        el.scrollTop += 120;
      }
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div
        ref={toolbar}
        className="flex flex-wrap items-center gap-2"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            e.stopPropagation();
            wrap.current?.focus({ preventScroll: true });
          }
        }}
      >
        <Btn sm disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /> Page</Btn>
        <span className="mono text-[0.93rem]">{page} / {doc?.numPages ?? "…"}</span>
        <Btn sm disabled={!doc || page >= doc.numPages} onClick={() => setPage(page + 1)}>Page <ChevronRight size={14} /></Btn>
        <Btn sm onClick={() => setZoom(Math.max(0.6, +(zoom - 0.2).toFixed(1)))} aria-label="Zoom out"><ZoomOut size={14} /></Btn>
        <Btn sm onClick={() => setZoom(Math.min(2.4, +(zoom + 0.2).toFixed(1)))} aria-label="Zoom in"><ZoomIn size={14} /></Btn>
        <Btn sm on={zoom === 1} onClick={onFitClick}>
          {zoom !== 1 ? "Reset Fit" : fitMode === "page" ? "Fit: Page" : "Fit: Width"}
        </Btn>
        <span className="ms-2 text-[0.78rem] text-muted">▲ Toolbar · ◀/▶ Turn Pages (on page) · Back to close</span>
        <span className="flex-1" />
        <Seg value={mode} options={["Original", "Night", "Sepia"] as const} onChange={setMode} />
      </div>
      <div
        ref={wrap}
        data-focus
        data-pdf-stage
        data-autofocus
        tabIndex={0}
        onKeyDown={onStageKey}
        className="card flex min-h-0 flex-1 overflow-auto border-2 border-transparent p-3 focus:!border-ring"
      >
        <canvas ref={canvas} className="m-auto block shrink-0 rounded" style={{ filter }} />
      </div>
    </div>
  );
}

/* ---------- Image viewer & light editor ---------- */
const FILTERS: Record<string, string> = { None: "none", Mono: "grayscale(1)", Sepia: "sepia(.85)", Warm: "sepia(.3) saturate(1.35)", Cool: "hue-rotate(14deg) saturate(.9) brightness(1.04)", Vivid: "saturate(1.6) contrast(1.12)", Negative: "invert(1)" };

function ImageView({ n, step, siblings }: { n: VNode; step: (d: number) => void; siblings: string[] }) {
  const [url, setUrl] = useState("");
  const [zoom, setZoom] = useState(1);
  const [rot, setRot] = useState(0);
  const [fx, setFx] = useState(false);
  const [fy, setFy] = useState(false);
  const [crop, setCrop] = useState<"Full" | "1:1" | "4:3" | "16:9" | "9:16">("Full");
  const [filter, setFilter] = useState("None");
  const [show, setShow] = useState(false);
  const [exif, setExif] = useState(false);
  const [dim, setDim] = useState<[number, number]>([0, 0]);
  const { units, dateFormat } = theme.use();
  useEffect(() => {
    setZoom(1); setRot(0); setFx(false); setFy(false); setCrop("Full"); setFilter("None");
    if (n.blob) {
      const u = URL.createObjectURL(n.blob);
      setUrl(u);
      return () => URL.revokeObjectURL(u);
    }
    setUrl(resolveImageUrl(n, 1280, 720));
  }, [n.id]);
  useEffect(() => {
    if (!show) return;
    const t = setInterval(() => step(1), 3000);
    return () => clearInterval(t);
  }, [show, step]);
  const ratio = crop === "Full" ? 0 : crop.split(":").map(Number).reduce((a, b) => a / b);
  const save = async () => {
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = url;
      await img.decode();
      let [w, h] = [img.naturalWidth, img.naturalHeight];
      if (ratio) w / h > ratio ? (w = h * ratio) : (h = w / ratio);
      const c = document.createElement("canvas");
      const turned = rot % 180 !== 0;
      c.width = turned ? h : w;
      c.height = turned ? w : h;
      const g = c.getContext("2d")!;
      g.filter = FILTERS[filter];
      g.translate(c.width / 2, c.height / 2);
      g.rotate((rot * Math.PI) / 180);
      g.scale(fx ? -1 : 1, fy ? -1 : 1);
      g.drawImage(img, (img.naturalWidth - w) / 2, (img.naturalHeight - h) / 2, w, h, -w / 2, -h / 2, w, h);
      const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("export failed"))), "image/jpeg", 0.92));
      const dir = writableDir(n);
      const name = uniqueName(dir, n.name.replace(/(\.\w+)$/, "_edited.jpg"));
      add(dir, { name, blob, size: blob.size });
      toast(`Saved copy “${name}” — original untouched`);
    } catch {
      toast("Could not export this image (cross-origin or decode error)");
    }
  };
  const idx = siblings.indexOf(n.id);
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl bg-black">
        <div data-focus data-autofocus tabIndex={0} aria-label="Image; left and right change picture" className="flex h-full w-full items-center justify-center focus:ring-2 focus:ring-ring focus:ring-inset"
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              step(e.key === "ArrowLeft" ? -1 : 1);
            }
          }}>
          <div className="overflow-hidden" style={{ transform: `scale(${zoom}) rotate(${rot}deg) scale(${fx ? -1 : 1},${fy ? -1 : 1})`, transition: "transform .2s", height: ratio ? 400 : "100%", width: ratio ? 400 * ratio : "100%" }}>
            {url && <img src={url} alt={n.name} className={`h-full w-full ${ratio ? "object-cover" : "object-contain"}`} style={{ filter: FILTERS[filter] }} onLoad={(e) => setDim([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} />}
          </div>
        </div>
        {exif && (
          <div className="mono absolute end-3 top-3 rounded-xl bg-black/80 p-3 text-[0.86rem] leading-5 text-white" dir="ltr">
            {dim[0]}×{dim[1]} · {fmtSize(n.size, units)}
            <br />{fmtDate(n.mtime, dateFormat)}
            <br />{n.url ? "Sony ILCE-7M4 · 24 mm (sample)" : "No camera EXIF"}
            <br />{n.url ? "f/2.8 · 8 s · ISO 1600" : ext(n.name).toUpperCase()}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Btn sm onClick={() => step(-1)}><ChevronLeft size={14} /></Btn>
        <span className="mono text-[0.86rem] text-ink2">{idx + 1}/{siblings.length}</span>
        <Btn sm onClick={() => step(1)}><ChevronRight size={14} /></Btn>
        <Btn sm onClick={() => setShow(!show)}>{show ? <Pause size={14} /> : <Play size={14} />} Slideshow</Btn>
        <Btn sm onClick={() => setZoom(Math.max(1, zoom - 0.5))} aria-label="Zoom out"><ZoomOut size={14} /></Btn>
        <Btn sm onClick={() => setZoom(Math.min(4, zoom + 0.5))} aria-label="Zoom in"><ZoomIn size={14} /></Btn>
        <Btn sm onClick={() => setRot(rot + 90)}><RotateCw size={14} /> Rotate</Btn>
        <Btn sm on={fx} onClick={() => setFx(!fx)} aria-label="Flip horizontal"><FlipHorizontal2 size={14} /></Btn>
        <Btn sm on={fy} onClick={() => setFy(!fy)} aria-label="Flip vertical"><FlipVertical2 size={14} /></Btn>
        <Btn sm on={exif} onClick={() => setExif(!exif)}>EXIF</Btn>
        <Btn sm kind="primary" onClick={save}><Save size={14} /> Save copy</Btn>
      </div>
      <div className="flex flex-wrap justify-center gap-x-5 gap-y-1">
        <Seg label="Crop" value={crop} options={["Full", "1:1", "4:3", "16:9", "9:16"] as const} onChange={setCrop} />
        <Seg label="Filter" value={filter} options={Object.keys(FILTERS)} onChange={setFilter} />
      </div>
    </div>
  );
}

/* ---------- Archive listing ---------- */
function ArchiveList({ n }: { n: VNode }) {
  vfsStore.use();
  const [msg, setMsg] = useState("");
  useEffect(() => void mountZip(n.id).then((ok) => !ok && setMsg("Password protected — use Extract to unlock.")).catch(() => setMsg("Unable to read archive index.")), [n.id]);
  return (
    <div className="card h-full overflow-auto p-3">
      {msg && <div className="p-2 text-accent">{msg}</div>}
      {children(n.id).map((c) => (
        <div key={c.id} className="flex items-center gap-3 px-2 py-1 text-[0.96rem]">
          {c.dir && <Folder size={14} />}
          <Ltr className={`flex-1 truncate ${c.traversal ? "text-red-400 line-through" : ""}`}>{c.name}</Ltr>
          {c.traversal && <span className="text-[0.79rem] text-red-400">blocked: path traversal</span>}
          <span className="mono text-[0.86rem] text-muted">{fmtSize(sizeOf(c.id))}</span>
        </div>
      ))}
    </div>
  );
}

/* ---------- Host ---------- */
export function Viewer() {
  const { viewer } = ui.use();
  vfsStore.use();
  return viewer && get(viewer.id) ? <Host /> : null;
}

function Host() {
  const { viewer } = ui.use();
  const [hex, setHex] = useState(false);
  const { id, siblings, quick } = viewer!;
  const n = get(id)!;
  const close = () => ui.set({ viewer: null });
  const kind = kindOf(n.name);
  const step = useRef((d: number) => {
    const v = ui.get().viewer!;
    const list = v.siblings.filter((s) => get(s) && !get(s)!.dir);
    const i = list.indexOf(v.id);
    if (list.length) ui.set({ viewer: { ...v, id: list[(i + d + list.length) % list.length] } });
  }).current;
  useRemote("play", () => (quick ? close() : step(1)));
  useEffect(() => setHex(false), [id]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) focusFirst();
    }, 120);
    return () => clearTimeout(t);
  }, [quick, id, hex]);
  const open = () => {
    if (kind === "video" || kind === "audio") {
      close();
      openItem(id, siblings);
    } else ui.set({ viewer: { id, siblings, quick: false } });
  };

  let body: ReactNode;
  if (hex) body = <HexView key={id} n={n} />;
  else if (kind === "image") body = quick ? <QuickImage n={n} /> : <ImageView n={n} step={step} siblings={siblings.filter((s) => kindOf(get(s)?.name ?? "") === "image")} />;
  else if (kind === "pdf") body = <PdfBoundary key={id}><PdfPages n={n} /></PdfBoundary>;
  else if (kind === "db" && n.note !== "locked") body = <SqliteView key={id} n={n} />;
  else if (["html", "htm"].includes(ext(n.name))) body = <HtmlView key={id} n={n} />;
  else if (kind === "text") body = quick ? <QuickText n={n} /> : <TextView key={id} n={n} />;
  else if (kind === "archive") body = <ArchiveList key={id} n={n} />;
  else if (kind === "apk") body = <ApkInspector name={n.name} size={n.size} />;
  else if (quick || kind === "video" || kind === "audio")
    body = (
      <div className="card flex h-full flex-col items-center justify-center gap-4">
        <div className="text-[4.57rem] font-bold text-muted uppercase">{ext(n.name) || "file"}</div>
        <div className="text-ink2">{kind === "video" || kind === "audio" ? `${kind} · ${fmtSize(n.size)}` : `Binary file · ${fmtSize(n.size)}`}</div>
        {(kind === "video" || kind === "audio") && <Btn data-autofocus kind="solid" onClick={open}><Play size={15} /> Play</Btn>}
      </div>
    );
  else body = <HexView key={id} n={n} />;

  return (
    <Screen onClose={close} className={quick ? "!bg-black/80" : ""}>
      <div
        className={`flex h-full flex-col ${quick ? "p-14" : "p-8"}`}
        onKeyDown={(e) => {
          if (quick && !e.defaultPrevented && (e.key === "ArrowLeft" || e.key === "ArrowRight") && (e.target as HTMLElement).hasAttribute("data-ql")) {
            e.preventDefault();
            step(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <div className={`flex min-h-0 flex-1 flex-col ${quick ? "rise rounded-3xl border border-line bg-solid p-5" : ""}`}>
          <div className="mb-3 flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Ltr className="block truncate text-[1.36rem] font-bold">{n.name}</Ltr>
              <div className="text-[0.86rem] text-muted">{quick ? "QuickLook · ◀ ▶ step through · Space to close" : kind === "db" ? "SQLite · read-only" : fmtSize(n.size)}</div>
            </div>
            {quick && (
              <>
                <Btn sm onClick={() => step(-1)} aria-label="Previous"><ChevronLeft size={14} /></Btn>
                <Btn sm data-ql data-autofocus onClick={open}>Open</Btn>
                <Btn sm onClick={() => step(1)} aria-label="Next"><ChevronRight size={14} /></Btn>
              </>
            )}
            {n.realPath && isNativeRuntime() && (
              <>
                <Btn sm onClick={() => { if (!nativeOpenWith(n.realPath!)) toast("No external app found for this file"); }}>Open With…</Btn>
                <Btn sm onClick={() => { if (!nativeShareFile(n.realPath!)) toast("Could not open share dialog"); }}>Share</Btn>
              </>
            )}
            <Btn sm on={hex} onClick={() => setHex(!hex)}>Hex</Btn>
            <Btn sm onClick={close}>Back</Btn>
          </div>
          <div className="min-h-0 flex-1">{body}</div>
        </div>
      </div>
    </Screen>
  );
}

function QuickImage({ n }: { n: VNode }) {
  const [u, setU] = useState("");
  useEffect(() => {
    if (!n.blob) return setU(resolveImageUrl(n, 1024, 576));
    const x = URL.createObjectURL(n.blob);
    setU(x);
    return () => URL.revokeObjectURL(x);
  }, [n.id]);
  return <img src={u || undefined} alt={n.name} className="h-full w-full object-contain" />;
}
function QuickText({ n }: { n: VNode }) {
  const [t, setT] = useState("");
  useEffect(() => void getText(n).then((x) => setT(x.slice(0, 4000))), [n.id]);
  return <pre className="card mono h-full overflow-auto p-4 text-[0.93rem] whitespace-pre-wrap" dir="ltr">{t}</pre>;
}
