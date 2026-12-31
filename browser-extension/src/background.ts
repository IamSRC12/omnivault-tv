import { deriveTitleFromUrl, sendToTv, type SendToTvType } from "./lib/protocol";
import { appendHistory, loadState } from "./lib/storage";

const MENU_IDS = {
  parent: "omnivault-root",
  auto: "omnivault-send-auto",
  video: "omnivault-send-video",
  download: "omnivault-send-download",
} as const;

const CONTEXTS: ["link", "video", "audio", "page"] = ["link", "video", "audio", "page"];

function setupMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_IDS.parent,
      title: "Send to OmniVault TV",
      contexts: CONTEXTS,
    });
    chrome.contextMenus.create({
      id: MENU_IDS.auto,
      parentId: MENU_IDS.parent,
      title: "Send to OmniVault TV → Auto (Smart Route)",
      contexts: CONTEXTS,
    });
    chrome.contextMenus.create({
      id: MENU_IDS.video,
      parentId: MENU_IDS.parent,
      title: "Play on TV Now",
      contexts: CONTEXTS,
    });
    chrome.contextMenus.create({
      id: MENU_IDS.download,
      parentId: MENU_IDS.parent,
      title: "Download on TV",
      contexts: CONTEXTS,
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupMenus();
});

chrome.runtime.onStartup.addListener(() => {
  setupMenus();
});

let badgeGen = 0;

function setBadge(text: string, color: string): void {
  const gen = ++badgeGen;
  void chrome.action.setBadgeBackgroundColor({ color });
  void chrome.action.setBadgeText({ text });
  setTimeout(() => {
    if (badgeGen === gen) {
      void chrome.action.setBadgeText({ text: "" });
    }
  }, 3000);
}

function menuTypeForId(id: string | number): SendToTvType | null {
  if (id === MENU_IDS.auto) return "auto";
  if (id === MENU_IDS.video) return "video";
  if (id === MENU_IDS.download) return "download";
  return null;
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const sendType = menuTypeForId(info.menuItemId);
  if (!sendType) return;

  const url = info.linkUrl || info.srcUrl || info.pageUrl || tab?.url || "";
  if (!url) return;

  const title = info.selectionText?.trim()
    || ((info.linkUrl || info.srcUrl) ? deriveTitleFromUrl(url) : tab?.title || deriveTitleFromUrl(url));

  void (async () => {
    const state = await loadState();
    const activeTv = state.tvs.find((t) => t.id === state.activeTvId) ?? state.tvs[0];
    if (!activeTv) {
      setBadge("TV?", "#E5A952");
      void chrome.action.setTitle({ title: "OmniVault Send to TV — Open popup to add your TV IP:port first" });
      return;
    }

    const res = await sendToTv(activeTv, { url, type: sendType, title });
    await appendHistory({
      id: res.id || `hist-${Date.now()}`,
      url: res.url,
      title: res.title,
      type: sendType,
      resolvedType: res.resolvedType,
      tvId: activeTv.id,
      tvName: activeTv.nickname,
      ok: res.ok,
      error: res.error,
      sentAt: Date.now(),
    });

    if (res.ok) {
      setBadge("OK", "#22C55E");
      void chrome.action.setTitle({ title: `Sent to ${activeTv.nickname}: ${res.title}` });
    } else {
      setBadge("ERR", "#EF4444");
      void chrome.action.setTitle({ title: `Send failed (${activeTv.nickname}): ${res.error || "Unknown error"}` });
    }
  })();
});
