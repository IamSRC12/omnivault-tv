import { useSyncExternalStore } from "react";

export function createStore<T extends object>(init: T) {
  let state = init;
  const subs = new Set<() => void>();
  const get = () => state;
  const subscribe = (fn: () => void) => {
    subs.add(fn);
    return () => void subs.delete(fn);
  };
  const set = (patch: Partial<T> | ((s: T) => Partial<T>)) => {
    const p = typeof patch === "function" ? (patch as (s: T) => Partial<T>)(state) : patch;
    let changed = false;
    for (const k in p) {
      if (!Object.is(state[k], p[k])) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    state = { ...state, ...p };
    subs.forEach((f) => f());
  };
  const use = () => useSyncExternalStore(subscribe, get);
  const useSelect = <R,>(sel: (s: T) => R) => useSyncExternalStore(subscribe, () => sel(state));
  return { get, set, subscribe, use, useSelect };
}

export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function save(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable in sandbox */
  }
}

/* ---------- Global UI ---------- */
export type Tab = "Home" | "Files" | "Media" | "Transfer" | "Downloader" | "Apps" | "Settings";
export const TABS: Tab[] = ["Home", "Files", "Media", "Transfer", "Downloader", "Apps", "Settings"];

export interface Toast {
  id: number;
  msg: string;
  actions?: { label: string; run: () => void }[];
  ttl: number;
}

export interface UIState {
  tab: Tab;
  params: Record<string, string | undefined>;
  nonce: number;
  toasts: Toast[];
  viewer: { id: string; siblings: string[]; quick: boolean } | null;
  analyzer: string | null;
  lastInput: "key" | "mouse";
  volume: number;
  volumeHudAt: number;
  /** True when user switched tabs via Left/Right on top nav (keeps focus on nav pill). */
  navSwitch: boolean;
}

export const ui = createStore<UIState>({
  tab: "Home",
  params: {},
  nonce: 0,
  toasts: [],
  viewer: null,
  analyzer: null,
  lastInput: "key",
  volume: load<number>("ov.volume", 85),
  volumeHudAt: 0,
  navSwitch: false,
});

export function go(tab: Tab, params: Record<string, string | undefined> = {}, opts?: { navSwitch?: boolean }) {
  ui.set((s) => ({
    tab,
    params,
    nonce: s.nonce + 1,
    analyzer: null,
    navSwitch: !!opts?.navSwitch,
  }));
}

export function adjustVolume(delta: number) {
  const next = Math.max(0, Math.min(100, ui.get().volume + delta));
  save("ov.volume", next);
  ui.set({ volume: next, volumeHudAt: Date.now() });
  return next;
}

let tid = 1;
export function toast(msg: string, actions?: Toast["actions"], ttl = actions ? 9000 : 3200) {
  const id = tid++;
  ui.set((s) => ({ toasts: [...s.toasts.slice(-2), { id, msg, actions, ttl }] }));
  setTimeout(() => dismissToast(id), ttl);
}
export function dismissToast(id: number) {
  ui.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}
