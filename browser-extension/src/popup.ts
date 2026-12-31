import {
  isValidPin,
  normalizeTvBaseUrl,
  pingTv,
  sendToTv,
  type SendToTvType,
  type SentHistoryItem,
  type TvDevice,
} from "./lib/protocol";
import { appendHistory, clearHistory, loadState, saveTvs, setActiveTv, type ExtensionState } from "./lib/storage";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const tvSelect = $<HTMLSelectElement>("tvSelect");
const pingBtn = $<HTMLButtonElement>("pingBtn");
const statusBar = $("statusBar");
const statusTitle = $("statusTitle");
const statusMeta = $("statusMeta");
const toggleAddTvBtn = $<HTMLButtonElement>("toggleAddTvBtn");
const tvManager = $("tvManager");
const tvForm = $<HTMLFormElement>("tvForm");
const tvIdInput = $<HTMLInputElement>("tvId");
const tvNicknameInput = $<HTMLInputElement>("tvNickname");
const tvAddressInput = $<HTMLInputElement>("tvAddress");
const tvPinInput = $<HTMLInputElement>("tvPin");
const cancelTvBtn = $<HTMLButtonElement>("cancelTvBtn");
const savedTvList = $("savedTvList");
const urlInput = $<HTMLInputElement>("urlInput");
const useTabBtn = $<HTMLButtonElement>("useTabBtn");
const typeSelect = $<HTMLSelectElement>("typeSelect");
const sendBtn = $<HTMLButtonElement>("sendBtn");
const feedback = $("feedback");
const historyList = $("historyList");
const clearHistoryBtn = $<HTMLButtonElement>("clearHistoryBtn");

let state: ExtensionState = { tvs: [], activeTvId: null, history: [] };
let pingSeq = 0;

function getActiveTv(): TvDevice | null {
  return state.tvs.find((t) => t.id === state.activeTvId) ?? state.tvs[0] ?? null;
}

function showFeedback(msg: string, ok: boolean): void {
  feedback.textContent = msg;
  feedback.className = `feedback ${ok ? "ok" : "err"}`;
}

function clearFeedback(): void {
  feedback.className = "feedback hidden";
  feedback.textContent = "";
}

function setStatus(mode: "online" | "offline" | "checking", title: string, meta: string): void {
  statusBar.className = `status-bar ${mode}`;
  statusTitle.textContent = title;
  statusMeta.textContent = meta;
}

function relativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const m = Math.round(diffSec / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

function renderTvs(): void {
  tvSelect.innerHTML = "";
  if (state.tvs.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No TVs saved yet";
    tvSelect.appendChild(opt);
    tvSelect.disabled = true;
    tvManager.classList.remove("hidden");
  } else {
    tvSelect.disabled = false;
    for (const tv of state.tvs) {
      const opt = document.createElement("option");
      opt.value = tv.id;
      opt.textContent = `${tv.nickname} (${tv.address})`;
      if (tv.id === state.activeTvId) opt.selected = true;
      tvSelect.appendChild(opt);
    }
  }

  savedTvList.innerHTML = "";
  for (const tv of state.tvs) {
    const row = document.createElement("div");
    row.className = "tv-item";

    const info = document.createElement("div");
    info.className = "tv-item-info";
    const name = document.createElement("div");
    name.className = "tv-item-name";
    name.textContent = tv.nickname;
    const sub = document.createElement("div");
    sub.className = "tv-item-sub mono";
    sub.textContent = `${tv.address}${tv.pin ? " · PIN set" : " · No PIN"}`;
    info.append(name, sub);

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "mini-btn";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => {
      tvIdInput.value = tv.id;
      tvNicknameInput.value = tv.nickname;
      tvAddressInput.value = tv.address;
      tvPinInput.value = tv.pin || "";
      cancelTvBtn.classList.remove("hidden");
      tvNicknameInput.focus();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "mini-btn";
    delBtn.textContent = "×";
    delBtn.title = "Remove TV";
    delBtn.addEventListener("click", async () => {
      const nextTvs = state.tvs.filter((x) => x.id !== tv.id);
      const nextActive = state.activeTvId === tv.id ? (nextTvs[0]?.id ?? null) : state.activeTvId;
      state.tvs = nextTvs;
      state.activeTvId = nextActive;
      await saveTvs(nextTvs, nextActive);
      if (tvIdInput.value === tv.id) resetTvForm();
      renderTvs();
      void refreshPing();
    });

    row.append(info, editBtn, delBtn);
    savedTvList.appendChild(row);
  }
}

function renderHistory(): void {
  historyList.innerHTML = "";
  if (state.history.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Nothing sent yet. Right-click any link, video, or page!";
    historyList.appendChild(empty);
    return;
  }

  for (const item of state.history) {
    const row = document.createElement("div");
    row.className = `history-row${item.ok ? "" : " fail"}`;

    const badge = document.createElement("span");
    badge.className = `badge${item.ok ? "" : " err"}`;
    badge.textContent = item.ok ? item.resolvedType : "err";

    const copy = document.createElement("div");
    copy.className = "hist-copy";
    const title = document.createElement("div");
    title.className = "hist-title";
    title.textContent = item.title;
    title.title = item.url;
    const meta = document.createElement("div");
    meta.className = "hist-meta";
    meta.textContent = item.ok
      ? `${item.tvName} · ${relativeTime(item.sentAt)}`
      : `${item.tvName} · ${item.error || "Failed"}`;
    copy.append(title, meta);

    const resendBtn = document.createElement("button");
    resendBtn.type = "button";
    resendBtn.className = "mini-btn";
    resendBtn.textContent = "Resend";
    resendBtn.addEventListener("click", () => {
      void performSend(item.url, item.type, item.title, true);
    });

    row.append(badge, copy, resendBtn);
    historyList.appendChild(row);
  }
}

async function refreshPing(): Promise<void> {
  const seq = ++pingSeq;
  const tv = getActiveTv();
  if (!tv) {
    setStatus("offline", "No TV configured", "Add your Fire TV / Android TV IP:8088 below");
    return;
  }
  setStatus("checking", `Checking ${tv.nickname}…`, tv.address);
  const res = await pingTv(tv.address);
  if (seq !== pingSeq) return; // Discard stale ping from previously selected TV
  if (res.ok) {
    const missingPin = res.info.pinRequired && !tv.pin;
    const pinNote = res.info.pinRequired
      ? tv.pin
        ? "PIN set"
        : "PIN required!"
      : "Open LAN";
    setStatus(
      missingPin ? "checking" : "online",
      missingPin ? `${res.info.device} · PIN Needed` : `${res.info.device} · Online`,
      `v${res.info.version} · ${res.info.ip || tv.address} · ${pinNote}`,
    );
  } else {
    setStatus("offline", `${tv.nickname} · Offline`, res.error);
  }
}

async function performSend(
  rawUrl: string,
  sendType: SendToTvType,
  explicitTitle?: string,
  fromHistory = false,
): Promise<void> {
  clearFeedback();
  const tv = getActiveTv();
  if (!tv) {
    showFeedback("Add a TV (IP:port) first before sending.", false);
    tvManager.classList.remove("hidden");
    return;
  }
  const url = rawUrl.trim();
  if (!url) {
    showFeedback("Paste a URL or click Use Current Tab.", false);
    return;
  }

  sendBtn.disabled = true;
  sendBtn.textContent = "Sending…";
  try {
    const res = await sendToTv(tv, { url, type: sendType, title: explicitTitle });
    const entry: SentHistoryItem = {
      id: res.id || `hist-${Date.now()}`,
      url: res.url,
      title: res.title,
      type: sendType,
      resolvedType: res.resolvedType,
      tvId: tv.id,
      tvName: tv.nickname,
      ok: res.ok,
      error: res.error,
      sentAt: Date.now(),
    };
    state.history = await appendHistory(entry);
    renderHistory();

    if (res.ok) {
      showFeedback(`Sent as ${res.resolvedType.toUpperCase()} → ${tv.nickname}`, true);
      if (!fromHistory && rawUrl === urlInput.value) urlInput.value = "";
    } else {
      showFeedback(res.error || "Failed to send URL to TV.", false);
    }
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = "Send to TV";
  }
}

function resetTvForm(): void {
  tvIdInput.value = "";
  tvNicknameInput.value = "";
  tvAddressInput.value = "";
  tvPinInput.value = "";
  cancelTvBtn.classList.add("hidden");
}

toggleAddTvBtn.addEventListener("click", () => {
  tvManager.classList.toggle("hidden");
});

cancelTvBtn.addEventListener("click", () => {
  resetTvForm();
});

tvSelect.addEventListener("change", async () => {
  const id = tvSelect.value;
  if (!id) return;
  state.activeTvId = id;
  await setActiveTv(id);
  void refreshPing();
});

tvForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  clearFeedback();
  const rawAddr = tvAddressInput.value.trim();
  const normalized = normalizeTvBaseUrl(rawAddr);
  if (!normalized) {
    showFeedback("Enter a valid TV address like 192.168.1.45:8088", false);
    return;
  }
  const cleanAddr = normalized.startsWith("https://")
    ? normalized
    : normalized.replace(/^http:\/\//i, "");
  const pin = tvPinInput.value.trim();
  if (pin && !isValidPin(pin)) {
    showFeedback("Pairing PIN must be exactly 4 digits (or leave blank).", false);
    return;
  }
  let defaultHost = cleanAddr;
  try {
    defaultHost = new URL(normalized).hostname || cleanAddr;
  } catch {
    /* fallback to cleanAddr */
  }
  const nickname = tvNicknameInput.value.trim() || `OmniVault TV (${defaultHost})`;
  const existingId = tvIdInput.value.trim();

  let nextTvs: TvDevice[];
  let nextActive: string;
  if (existingId && state.tvs.some((t) => t.id === existingId)) {
    nextTvs = state.tvs.map((t) =>
      t.id === existingId ? { ...t, nickname, address: cleanAddr, pin: pin || undefined } : t,
    );
    nextActive = existingId;
  } else {
    const id = `tv-${Date.now()}`;
    nextTvs = [...state.tvs, { id, nickname, address: cleanAddr, pin: pin || undefined }];
    nextActive = id;
  }
  state.tvs = nextTvs;
  state.activeTvId = nextActive;
  await saveTvs(nextTvs, nextActive);
  resetTvForm();
  renderTvs();
  tvManager.classList.add("hidden");
  showFeedback(`Saved ${nickname}`, true);
  void refreshPing();
});

pingBtn.addEventListener("click", () => {
  void refreshPing();
});

useTabBtn.addEventListener("click", async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /^https?:\/\//i.test(tab.url)) {
      urlInput.value = tab.url;
      clearFeedback();
    } else {
      showFeedback("Current tab is not an http(s) webpage.", false);
    }
  } catch {
    showFeedback("Could not read active tab URL.", false);
  }
});

sendBtn.addEventListener("click", () => {
  void performSend(urlInput.value, typeSelect.value as SendToTvType);
});

urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    void performSend(urlInput.value, typeSelect.value as SendToTvType);
  }
});

clearHistoryBtn.addEventListener("click", async () => {
  await clearHistory();
  state.history = [];
  renderHistory();
});

void (async () => {
  state = await loadState();
  renderTvs();
  renderHistory();
  void refreshPing();
})();
