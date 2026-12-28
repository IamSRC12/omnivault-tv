import { useEffect, useRef } from "react";
import { adjustVolume, createStore, go, type Tab, ui } from "./store";

/* 10-foot spatial navigation + Fire TV / Mi TV minimalist remote engine */
export type RemoteKey = "back" | "menu" | "play" | "pane" | "rew" | "ff" | "home";

const stacks: Record<RemoteKey, { current: () => void }[]> = {
  back: [],
  menu: [],
  play: [],
  pane: [],
  rew: [],
  ff: [],
  home: [],
};

export const HOLD_MS = 450;

export const holdHud = createStore<{ active: boolean; progress: number; rect: { x: number; y: number; w: number; h: number } | null }>({
  active: false,
  progress: 0,
  rect: null,
});

export function useRemote(key: RemoteKey, fn: () => void, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const h = { current: () => ref.current() };
    stacks[key].push(h);
    return () => {
      const i = stacks[key].indexOf(h);
      if (i >= 0) stacks[key].splice(i, 1);
    };
  }, [key, enabled]);
}

const SEL = 'button:not([disabled]), input:not([type="file"]):not([disabled]), textarea, [data-focus]';

/** True while a modal or full-screen overlay owns the remote. */
export const overlayOpen = () => !!document.querySelector("[data-scope]");

function scopeEl(): HTMLElement {
  const scopes = document.querySelectorAll<HTMLElement>("[data-scope]");
  return scopes.length ? scopes[scopes.length - 1] : document.body;
}

function visible(el: HTMLElement) {
  if (el.closest("[data-nofocus]") || el.closest("[inert]") || el.closest("[hidden]")) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  if (getComputedStyle(el).visibility === "hidden") return false;
  return true;
}

export function focusables(root: HTMLElement = scopeEl()) {
  return Array.from(root.querySelectorAll<HTMLElement>(SEL)).filter(visible);
}

export function focusFirst(root: HTMLElement = scopeEl()) {
  const scoped = Array.from(root.querySelectorAll<HTMLElement>("[data-autofocus]")).filter(visible);
  const target = scoped.find((el) => !el.closest("header")) ?? scoped[0] ?? focusables(root).find((el) => !el.closest("header")) ?? focusables(root)[0];
  if (target) {
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

export function focusActiveTab() {
  const tab = ui.get().tab;
  const nav = document.querySelector<HTMLElement>(`[data-nav="${tab}"]`);
  if (nav && visible(nav)) {
    nav.focus({ preventScroll: true });
    return true;
  }
  return false;
}

export function focusTabContent(tab?: Tab) {
  const active = tab ?? ui.get().tab;
  const panel = document.querySelector<HTMLElement>(`[data-tab-panel="${active}"]`);
  if (panel) {
    focusFirst(panel);
    return true;
  }
  const main = document.querySelector("main");
  if (main) {
    focusFirst(main);
    return true;
  }
  return false;
}

export function callRemote(r: RemoteKey): boolean {
  const h = stacks[r][stacks[r].length - 1];
  if (!h) return false;
  h.current();
  return true;
}

export function move(dir: "up" | "down" | "left" | "right") {
  const scope = scopeEl();
  const cur = document.activeElement as HTMLElement | null;

  if (!cur || cur === document.body || !scope.contains(cur) || cur.offsetParent === null) {
    focusFirst(scope);
    return;
  }

  // Top-nav ergonomics: ArrowDown from the Liquid Glass nav bar lands predictably on primary [data-autofocus]
  if (!overlayOpen() && cur.dataset.nav) {
    if (dir === "down") {
      ui.set({ lastInput: "key", navSwitch: false });
      focusTabContent();
      return;
    }
    if (dir === "up") return;
  }

  // O(1) fast-path for ArrowUp/ArrowDown inside file lists (avoids full querySelectorAll layout thrash)
  if ((dir === "up" || dir === "down") && cur.dataset.row && cur.dataset.pane !== undefined) {
    const pane = cur.dataset.pane;
    const rowWrap = cur.parentElement?.parentElement;
    if (rowWrap && rowWrap.parentElement) {
      const siblingWrap = dir === "down" ? rowWrap.nextElementSibling : rowWrap.previousElementSibling;
      const nextBtn = siblingWrap?.querySelector<HTMLElement>(`[data-row][data-pane="${pane}"]`);
      if (nextBtn && nextBtn.offsetParent !== null) {
        ui.set({ lastInput: "key" });
        nextBtn.focus({ preventScroll: true });
        nextBtn.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
    }
  }

  // Single-pass geometry measurement (skip getComputedStyle() and second getBoundingClientRect() call)
  const inOverlay = overlayOpen();
  const horizontal = dir === "left" || dir === "right";
  const candidates: { el: HTMLElement; rect: DOMRect }[] = [];
  for (const el of scope.querySelectorAll<HTMLElement>(SEL)) {
    if (el === cur || el.offsetParent === null) continue;
    if (el.closest("[data-nofocus],[inert],[hidden]")) continue;
    // Never let ArrowUp or horizontal ArrowLeft/ArrowRight inside tab content accidentally jump into the top nav bar
    if (!inOverlay && !cur.dataset.nav && el.dataset.nav && (dir === "up" || horizontal)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    candidates.push({ el, rect });
  }

  // Inside tab content: ArrowUp from top row cleanly returns to the currently active tab pill
  const a = cur.getBoundingClientRect();
  const sign = dir === "right" || dir === "down" ? 1 : -1;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const { el, rect: b } of candidates) {
    const ac = horizontal ? a.left + a.width / 2 : a.top + a.height / 2;
    const bc = horizontal ? b.left + b.width / 2 : b.top + b.height / 2;
    if ((bc - ac) * sign <= 2) continue;
    const gap = horizontal
      ? sign > 0 ? b.left - a.right : a.left - b.right
      : sign > 0 ? b.top - a.bottom : a.top - b.bottom;
    if (gap < -Math.min(horizontal ? a.width : a.height, horizontal ? b.width : b.height) * 0.5) continue;
    const [a1, a2, b1, b2] = horizontal ? [a.top, a.bottom, b.top, b.bottom] : [a.left, a.right, b.left, b.right];
    const orthoGap = Math.max(0, Math.max(a1, b1) - Math.min(a2, b2));
    const centerOff = Math.abs((a1 + a2) / 2 - (b1 + b2) / 2);
    // Strongly favor same-row neighbors horizontally so flex-1 spacers jump straight across to right-side buttons
    const score = Math.max(0, gap) + orthoGap * (horizontal ? 24 : 3) + centerOff * 0.25;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  // If moving up inside root scope and nothing above in content, lift cleanly to the active tab pill
  if (!best && !inOverlay && dir === "up" && !cur.dataset.nav) {
    ui.set({ lastInput: "key" });
    focusActiveTab();
    return;
  }

  if (best) {
    ui.set({ lastInput: "key" });
    best.focus({ preventScroll: true });
    best.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Instant Top-Nav Switching: moving Left/Right in the 7-tab bar switches tab immediately
    if (horizontal && best.dataset.nav && !inOverlay) {
      const targetTab = best.dataset.nav as Tab;
      if (targetTab !== ui.get().tab) {
        go(targetTab, {}, { navSwitch: true });
      }
    }
  }
}

export function isText(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    return !["range", "checkbox", "button", "color", "file", "radio"].includes((el as HTMLInputElement).type);
  }
  return (el as HTMLElement).isContentEditable;
}

/* ---------- Enter Long-Press (450ms) state machine ---------- */
let holdTimer: number | null = null;
let holdRaf: number | null = null;
let holdStart = 0;
let holdFired = false;
let holdTarget: HTMLElement | null = null;
let allowShortClick = false;
let suppressClickUntil = 0;
let suppressAllClicks = false;

function clearHold() {
  if (holdTimer !== null) {
    window.clearTimeout(holdTimer);
    holdTimer = null;
  }
  if (holdRaf !== null) {
    window.cancelAnimationFrame(holdRaf);
    holdRaf = null;
  }
  holdTarget = null;
  holdHud.set({ active: false, progress: 0, rect: null });
}

function startEnterHold(el: HTMLElement | null) {
  clearHold();
  holdFired = false;
  holdTarget = el;
  holdStart = performance.now();
  const isNative = typeof window !== "undefined" && Boolean(window.OmniVaultNative?.isNative?.());
  if (!isNative) {
    const updateRect = () => {
      const r = el && visible(el) ? el.getBoundingClientRect() : null;
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height } : null;
    };
    const tick = () => {
      if (!holdTarget) return;
      const elapsed = performance.now() - holdStart;
      const p = Math.min(1, elapsed / HOLD_MS);
      if (elapsed > 110) {
        holdHud.set({ active: true, progress: p, rect: updateRect() });
      }
      if (p < 1) holdRaf = window.requestAnimationFrame(tick);
    };
    holdRaf = window.requestAnimationFrame(tick);
  }
  holdTimer = window.setTimeout(() => {
    holdFired = true;
    suppressAllClicks = true;
    suppressClickUntil = performance.now() + 900;
    clearHold();
    // Open contextual ActionMenu for the focused item
    callRemote("menu");
  }, HOLD_MS);
}

function endEnterHold() {
  const fired = holdFired;
  const target = holdTarget;
  clearHold();
  holdFired = false;
  if (!fired && target && target.isConnected && !isText(target)) {
    allowShortClick = true;
    try {
      target.click();
    } finally {
      allowShortClick = false;
    }
  }
}

function isNativeEnter(el: Element | null): boolean {
  if (document.querySelector('[data-osd-hidden="true"]')) return true;
  if (!el) return false;
  if (el.closest("[data-native-enter]")) return true;
  return false;
}

export function handleEnterCapture(e: KeyboardEvent) {
  if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = document.activeElement as HTMLElement | null;
  if (isText(el) || isNativeEnter(el)) return;
  // Always prevent native browser button keydown->click so Enter distinguishes short (<450ms) vs long (>=450ms) press
  e.preventDefault();
  e.stopPropagation();
  ui.set({ lastInput: "key" });
  if (e.repeat) return;
  startEnterHold(el);
}

export function handleKeyPressCapture(e: KeyboardEvent) {
  if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = document.activeElement;
  if (!isText(el) && !isNativeEnter(el)) {
    e.preventDefault();
    e.stopPropagation();
  }
}

export function handleKeyboardClickGuard(e: MouseEvent) {
  // Block any synthetic/delayed click triggered while a long-press hold is active or right after menu fired
  if (!allowShortClick && (holdTarget !== null || (suppressAllClicks && performance.now() < suppressClickUntil))) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation?.();
  }
  if (suppressAllClicks && performance.now() >= suppressClickUntil) {
    suppressAllClicks = false;
  }
}

export function handleKeyUp(e: KeyboardEvent) {
  if (e.key !== "Enter") return;
  const el = document.activeElement;
  if (isNativeEnter(el) && holdTarget === null && !suppressAllClicks) return;
  if (holdTarget !== null) {
    e.preventDefault();
    e.stopPropagation();
    endEnterHold();
  } else if (performance.now() < suppressClickUntil) {
    e.preventDefault();
    e.stopPropagation();
  }
}

export function handleKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = document.activeElement as HTMLElement | null;
  const text = isText(el);
  const k = e.key;

  const call = (r: RemoteKey) => {
    const ok = callRemote(r);
    if (ok) e.preventDefault();
    return ok;
  };

  ui.set({ lastInput: "key" });

  // Escape / Backspace = TV Back button
  if (k === "Escape" || (k === "Backspace" && !text)) {
    if (text) {
      (el as HTMLElement).blur();
      e.preventDefault();
      return;
    }
    call("back");
    e.preventDefault();
    return;
  }

  if (k.startsWith("Arrow")) {
    const dir = k.slice(5).toLowerCase() as "up" | "down" | "left" | "right";
    if (text) {
      const t = el as HTMLInputElement;
      const pos = t.selectionStart ?? 0;
      if (el!.tagName === "TEXTAREA") return;
      if (dir === "left" && pos > 0) return;
      if (dir === "right" && pos < t.value.length) return;
    }
    if (el instanceof HTMLInputElement && el.type === "range" && (dir === "left" || dir === "right")) return;
    // Allow sliders / tree rows / editors to intercept ArrowLeft/Right/Up/Down via React onKeyDown first
    e.preventDefault();
    move(dir);
    return;
  }

  if (text) return;

  // Fire TV / Mi TV power shortcuts
  if (k === "h" || k === "H") {
    if (!call("home")) {
      e.preventDefault();
      if (!overlayOpen()) {
        go("Home");
        setTimeout(() => document.querySelector<HTMLElement>('[data-home="hero"], [data-tab-panel="Home"] [data-autofocus]')?.focus({ preventScroll: true }), 40);
      }
    }
    return;
  }
  if (k === "m" || k === "M" || k === "ContextMenu") return void call("menu");
  if (k === " " || k === "p" || k === "P" || k === "MediaPlayPause") {
    if (!call("play") && k === " " && el) {
      e.preventDefault();
      el.click();
    }
    return;
  }
  if (k === "[" || k === "," || k === "MediaRewind") {
    if (call("rew")) return;
  }
  if (k === "]" || k === "." || k === "MediaFastForward") {
    if (call("ff")) return;
  }
  if (k === "-" || k === "_") {
    e.preventDefault();
    adjustVolume(-5);
    return;
  }
  if (k === "=" || k === "+") {
    e.preventDefault();
    adjustVolume(5);
    return;
  }
  if (k === "Tab" && !e.shiftKey && stacks.pane.length) return void call("pane");
}

export function handlePointerDown() {
  if (ui.get().lastInput !== "mouse") ui.set({ lastInput: "mouse" });
}

export function cancelPendingHold() {
  clearHold();
}

export function pressRemote(key: string) {
  const target = (document.activeElement as HTMLElement) ?? document.body;
  if (key === "Enter") {
    if (!isText(target) && !isNativeEnter(target) && target !== document.body) {
      allowShortClick = true;
      try {
        target.click();
      } finally {
        allowShortClick = false;
      }
      return;
    }
  }
  const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(ev);
}

export function isNativeEnterActive(el: Element | null = document.activeElement): boolean {
  return isText(el) || isNativeEnter(el);
}

export function installNativeRemoteHooks() {
  if (typeof window === "undefined") return () => {};
  let lastPassthrough: boolean | null = null;
  const syncPassthrough = () => {
    const next = isNativeEnterActive(document.activeElement);
    if (next === lastPassthrough) return;
    lastPassthrough = next;
    try {
      window.OmniVaultNative?.setNativeEnterPassthrough?.(next);
    } catch {
      /* ignore */
    }
  };
  window.__ovNativeOk = () => {
    const el = document.activeElement as HTMLElement | null;
    if (isNativeEnterActive(el)) {
      pressRemote("Enter");
      return;
    }
    if (el && el !== document.body && el.isConnected) {
      ui.set({ lastInput: "key" });
      allowShortClick = true;
      try {
        el.click();
      } finally {
        allowShortClick = false;
      }
    }
    syncPassthrough();
  };
  window.__ovNativeMenu = () => {
    clearHold();
    suppressAllClicks = true;
    suppressClickUntil = performance.now() + 900;
    ui.set({ lastInput: "key" });
    callRemote("menu");
    setTimeout(syncPassthrough, 40);
  };
  document.addEventListener("focusin", syncPassthrough, true);
  document.addEventListener("focusout", syncPassthrough, true);
  syncPassthrough();
  return () => {
    document.removeEventListener("focusin", syncPassthrough, true);
    document.removeEventListener("focusout", syncPassthrough, true);
    delete window.__ovNativeOk;
    delete window.__ovNativeMenu;
  };
}

export function pressRemoteMenu() {
  if (!callRemote("menu")) {
    pressRemote("m");
  }
}
