import { useEffect, useRef } from "react";
import { Download, ExternalLink, FileText, Film, PackagePlus, Play, Wifi, X } from "lucide-react";
import { dismissSendToTvItem, sendToTvItems, type SendToTvToastItem } from "@/lib/sendToTv";
import { focusTabContent } from "@/lib/dpad";
import { isNativeRuntime, nativeInstallApk } from "@/lib/native";
import { go, toast } from "@/lib/store";
import { add, findOrCreateNativeNode } from "@/lib/vfs";
import { fmtSize } from "@/lib/util";
import { openItem, playVideo } from "@/media/engine";
import { installApk } from "@/tabs/Apps";

function hostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl;
  }
}

function typeMeta(item: SendToTvToastItem) {
  switch (item.resolvedType) {
    case "video":
      return { Icon: Film, label: "Video Stream" };
    case "pdf":
      return { Icon: FileText, label: "PDF Document" };
    case "apk":
      return { Icon: PackagePlus, label: "APK Package" };
    default:
      return { Icon: Download, label: "Download" };
  }
}

function statusText(item: SendToTvToastItem): string {
  if (item.status === "error") return item.error || "Failed to transfer";
  if (item.status === "playing") return "Playing in Media Player";
  if (item.status === "downloading") {
    if (item.totalBytes > 0) {
      const pct = Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100));
      return `Downloading ${pct}% · ${fmtSize(item.downloadedBytes)} / ${fmtSize(item.totalBytes)}`;
    }
    return item.downloadedBytes > 0 ? `Downloading · ${fmtSize(item.downloadedBytes)}` : "Connecting…";
  }
  if (item.status === "ready") {
    return item.resolvedType === "apk"
      ? "Ready to install"
      : item.resolvedType === "pdf"
        ? "Saved · Ready to open"
        : `Saved${item.downloadedBytes ? ` · ${fmtSize(item.downloadedBytes)}` : ""}`;
  }
  return item.resolvedType === "video" ? "Beamed from browser" : "Queued from browser";
}

function quickActionLabel(item: SendToTvToastItem): { label: string; Icon: typeof Play } | null {
  if (item.status === "error") return null;
  if (item.resolvedType === "video") {
    return { label: item.status === "playing" ? "Open Media" : "Play Now", Icon: Play };
  }
  if (item.resolvedType === "pdf") {
    if (item.status !== "ready") return null;
    return { label: "Open PDF", Icon: ExternalLink };
  }
  if (item.resolvedType === "apk") {
    if (item.status !== "ready") return null;
    return { label: "Install APK", Icon: PackagePlus };
  }
  return { label: item.status === "ready" ? "Open Files" : "Downloads", Icon: Download };
}

function runQuickAction(item: SendToTvToastItem) {
  dismissSendToTvItem(item.id);
  if (item.resolvedType === "video") {
    if (item.status === "playing") {
      go("Media", { view: "video" });
      return;
    }
    if (item.fileId) {
      playVideo(item.fileId);
      return;
    }
    const safeName = item.title.replace(/[\\/:*?"<>|]/g, "_");
    const mediaName = /\.(mp4|mkv|m3u8|mpd|webm|mov|avi|m4v|ts|flv|wmv)$/i.test(safeName) ? safeName : `${safeName}.mp4`;
    const streamId = add("downloads", {
      name: mediaName,
      size: 0,
      mtime: Date.now(),
      url: item.url,
      note: "Beamed via Send to TV",
    });
    playVideo(streamId);
    return;
  }

  if (item.resolvedType === "pdf") {
    if (item.path && isNativeRuntime()) {
      const openedExternal = window.OmniVaultNative?.openPdfFile?.(item.path);
      if (openedExternal) return;
      const baseName = item.path.split(/[\\/]/).pop() || (item.title.toLowerCase().endsWith(".pdf") ? item.title : `${item.title}.pdf`);
      const nodeId = findOrCreateNativeNode(item.path, baseName, item.downloadedBytes, Date.now(), "downloads");
      openItem(nodeId, [nodeId]);
      return;
    }
    if (item.fileId) {
      openItem(item.fileId, [item.fileId]);
      return;
    }
    go("Files", { dir: "downloads" });
    return;
  }

  if (item.resolvedType === "apk") {
    if (item.path && isNativeRuntime()) {
      if (!nativeInstallApk(item.path)) {
        toast("Enable Install Unknown Apps for OmniVault");
      }
      return;
    }
    installApk(item.title, item.downloadedBytes || 0, item.fileId);
    return;
  }

  if (item.status === "ready") {
    go("Files", { dir: "downloads" });
  } else {
    go("Downloader", { view: "dl" });
  }
}

export function SendToTvOverlay() {
  const { items } = sendToTvItems.use();
  const hasItems = items.length > 0;
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hasItems) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      let dismissedFocused = false;
      for (const it of sendToTvItems.get().items) {
        if (it.status === "downloading") continue;
        if (now - it.createdAt > 14000) {
          const el = rootRef.current;
          if (el && document.activeElement && el.contains(document.activeElement)) {
            dismissedFocused = true;
          }
          dismissSendToTvItem(it.id);
        }
      }
      if (dismissedFocused) {
        setTimeout(() => focusTabContent(), 20);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasItems]);

  if (!items.length) return null;

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute right-[2rem] bottom-[2.2rem] z-[62] flex w-[26rem] max-w-[calc(100%-4rem)] flex-col gap-2.5"
      aria-live="polite"
    >
      {items.map((item) => {
        const { Icon, label } = typeMeta(item);
        const action = quickActionLabel(item);
        const pct = item.totalBytes > 0 ? Math.min(100, Math.round((item.downloadedBytes / item.totalBytes) * 100)) : 0;
        const ActionIcon = action?.Icon ?? Play;

        return (
          <div
            key={item.id}
            role="status"
            onKeyDown={(e) => {
              if (e.key === "Escape" || e.key === "Backspace") {
                e.preventDefault();
                e.stopPropagation();
                dismissSendToTvItem(item.id);
                setTimeout(() => focusTabContent(), 20);
              }
            }}
            className="rise pointer-events-auto rounded-2xl border border-white/12 bg-[#131419]/95 p-3.5 text-white shadow-[0_18px_48px_rgba(0,0,0,0.68)] backdrop-blur-xl"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E5A952]/18 text-[#E5A952]">
                <Icon size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[0.72rem] font-semibold uppercase tracking-[0.08em] text-[#E5A952]">
                  <Wifi size={11} />
                  <span>Send to TV · {label}</span>
                </div>
                <div className="mt-0.5 truncate text-[0.98rem] font-bold text-white">{item.title}</div>
                <div className="mono truncate text-[0.76rem] text-[#9CA3AF]">
                  {hostOf(item.url)} · {statusText(item)}
                </div>
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => dismissSendToTvItem(item.id)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/8 text-white/70 transition hover:bg-white/20 hover:text-white focus:bg-white focus:text-[#0A0B0E]"
              >
                <X size={14} />
              </button>
            </div>

            {item.status === "downloading" && (
              <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={`h-full rounded-full bg-[#E5A952] transition-all duration-150 ${item.totalBytes > 0 ? "" : "w-1/3 animate-pulse"}`}
                  style={item.totalBytes > 0 ? { width: `${pct}%` } : undefined}
                />
              </div>
            )}

            <div className="mt-3 flex items-center justify-end gap-2">
              {action && (
                <button
                  type="button"
                  onClick={() => runQuickAction(item)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#E5A952] px-4 py-1.5 text-[0.82rem] font-bold text-[#090A0D] transition hover:brightness-110 focus:bg-white focus:text-[#0A0B0E] focus:ring-2 focus:ring-white/60"
                >
                  <ActionIcon size={13} />
                  {action.label}
                </button>
              )}
              <button
                type="button"
                onClick={() => dismissSendToTvItem(item.id)}
                className="inline-flex items-center rounded-full border border-white/12 bg-white/6 px-3 py-1.5 text-[0.8rem] font-semibold text-white/80 transition hover:bg-white/15 focus:bg-white focus:text-[#0A0B0E]"
              >
                Dismiss
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
