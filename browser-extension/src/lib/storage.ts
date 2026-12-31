import type { SentHistoryItem, TvDevice } from "./protocol";

export interface ExtensionState {
  tvs: TvDevice[];
  activeTvId: string | null;
  history: SentHistoryItem[];
}

const KEYS = {
  tvs: "ov_tvs",
  activeTvId: "ov_active_tv_id",
  history: "ov_history",
} as const;

const MAX_HISTORY = 10;

export async function loadState(): Promise<ExtensionState> {
  const data = await chrome.storage.local.get([KEYS.tvs, KEYS.activeTvId, KEYS.history]);
  const tvs = Array.isArray(data[KEYS.tvs]) ? (data[KEYS.tvs] as TvDevice[]) : [];
  const rawActive = typeof data[KEYS.activeTvId] === "string" ? data[KEYS.activeTvId] : null;
  const activeTvId = tvs.some((t) => t.id === rawActive) ? rawActive : (tvs[0]?.id ?? null);
  const history = Array.isArray(data[KEYS.history]) ? (data[KEYS.history] as SentHistoryItem[]).slice(0, MAX_HISTORY) : [];
  return { tvs, activeTvId, history };
}

export async function saveTvs(tvs: TvDevice[], activeTvId: string | null): Promise<void> {
  await chrome.storage.local.set({
    [KEYS.tvs]: tvs,
    [KEYS.activeTvId]: activeTvId,
  });
}

export async function setActiveTv(activeTvId: string): Promise<void> {
  await chrome.storage.local.set({ [KEYS.activeTvId]: activeTvId });
}

let historyQueue: Promise<unknown> = Promise.resolve();

export async function appendHistory(item: SentHistoryItem): Promise<SentHistoryItem[]> {
  const run = async (): Promise<SentHistoryItem[]> => {
    const state = await loadState();
    const next = [item, ...state.history.filter((h) => !(h.url === item.url && h.type === item.type && h.tvId === item.tvId))].slice(0, MAX_HISTORY);
    await chrome.storage.local.set({ [KEYS.history]: next });
    return next;
  };
  const nextPromise = historyQueue.then(run, run);
  historyQueue = nextPromise.catch(() => {});
  return nextPromise;
}

export async function clearHistory(): Promise<void> {
  await chrome.storage.local.set({ [KEYS.history]: [] });
}
