import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Header, HoldRingHud, RemoteHud, Toasts, VolumeHud } from "@/components/Chrome";
import { SendToTvOverlay } from "@/components/SendToTvOverlay";
import { PinPad } from "@/components/ui";
import {
  cancelPendingHold,
  focusActiveTab,
  focusTabContent,
  handleEnterCapture,
  handleKey,
  handleKeyboardClickGuard,
  handleKeyPressCapture,
  handleKeyUp,
  handlePointerDown,
  installNativeRemoteHooks,
  overlayOpen,
  useRemote,
} from "@/lib/dpad";
import { go, type Tab, toast, ui } from "@/lib/store";
import {
  patchSendToTvItem,
  syncLanPinToNative,
  upsertSendToTvItem,
  validateSendPayload,
  type ResolvedSendType,
} from "@/lib/sendToTv";
import { cssVars, theme } from "@/lib/theme";
import { getPermissions, isNativeRuntime, requestNativePermissions } from "@/lib/native";
import { add, ensureCloudMount, findOrCreateNativeNode, get, ingestFiles, loadCloudDir, loadNativeDirAsync, refreshNativeStorage } from "@/lib/vfs";
import {
  cloudStore,
  exchangeAccountOAuthCode,
  fetchAccountProfile,
  getAccount,
  getAccountsByProvider,
  getCloudDisplayName,
  isAccountAuthed,
  OAUTH_META,
  parseOAuthCallback,
  saveAccountToken,
  upsertCloudAccount,
  verifyGoogleDriveScope,
  type OAuthProvider,
} from "@/lib/cloud";
import { kindOf } from "@/lib/util";
import { JobsPanel } from "@/files/jobs";
import { openItem, playVideo } from "@/media/engine";
import Home from "@/tabs/Home";
import Files from "@/tabs/Files";
import Media, { MusicBar } from "@/tabs/Media";
import Apps, { installApk, InstallerHost } from "@/tabs/Apps";

const AnalyzerScreen = lazy(() => import("@/components/Analyzer").then((m) => ({ default: m.AnalyzerScreen })));
const Viewer = lazy(() => import("@/files/viewers").then((m) => ({ default: m.Viewer })));
const VideoPlayer = lazy(() => import("@/media/VideoPlayer").then((m) => ({ default: m.VideoPlayer })));
const AudioPlayer = lazy(() => import("@/media/AudioPlayer").then((m) => ({ default: m.AudioPlayer })));
const Transfer = lazy(() => import("@/tabs/Transfer"));
const Downloader = lazy(() => import("@/tabs/Downloader"));
const Settings = lazy(() => import("@/tabs/Settings"));

function AppLock({ onUnlock }: { onUnlock: () => void }) {
  const [fails, setFails] = useState(0);
  const [until, setUntil] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 500);
    return () => clearInterval(t);
  }, []);
  const wait = Math.ceil((until - Date.now()) / 1000);
  return (
    <div data-scope className="pointer-events-auto absolute inset-0 z-[70] flex flex-col items-center justify-center gap-4 bg-canvas">
      <div className="text-[1.7rem] font-bold">OmniVault is locked</div>
      <PinPad
        error={wait > 0 ? `Too many attempts — wait ${wait}s` : fails ? "Wrong PIN" : ""}
        onSubmit={(p) => {
          if (Date.now() < until) return;
          if (p === theme.get().appPin) return onUnlock();
          const f = fails + 1;
          setFails(f);
          if (f >= 3) setUntil(Date.now() + 5000 * 2 ** (f - 3));
        }}
      />
    </div>
  );
}

function RootBack() {
  const { tab } = ui.use();
  useRemote("back", () => {
    const a = document.activeElement as HTMLElement | null;
    const onNav = !!a?.dataset.nav;
    // Step 4: If focused inside tab content (not on top nav bar), lift focus cleanly up to active tab pill
    if (!onNav && !overlayOpen()) {
      focusActiveTab();
      return;
    }
    // Step 5: If already focused on a top nav tab other than Home, return to Home
    if (tab !== "Home") {
      go("Home", {}, { navSwitch: true });
      setTimeout(() => document.querySelector<HTMLElement>('[data-nav="Home"]')?.focus({ preventScroll: true }), 20);
    } else {
      document.querySelector<HTMLElement>('[data-nav="Home"]')?.focus({ preventScroll: true });
    }
  });
  return null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error("OmniVault render error:", error);
    try {
      window.OmniVaultNative?.logError?.(`${error.name}: ${error.message}\n${error.stack ?? ""}`);
    } catch {
      /* ignore */
    }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-[#090A0D] p-10 text-center text-white">
          <div className="text-2xl font-bold text-[#E5A952]">OmniVault encountered an error</div>
          <pre className="max-h-60 max-w-3xl overflow-auto whitespace-pre-wrap rounded-xl border border-white/15 bg-black/50 p-4 text-start font-mono text-xs text-white/80">
            {this.state.error.name}: {this.state.error.message}
            {"\n"}
            {this.state.error.stack ?? ""}
          </pre>
          <button
            type="button"
            onClick={() => {
              this.setState({ error: null });
              window.location.reload();
            }}
            className="rounded-full bg-[#E5A952] px-6 py-2.5 text-sm font-bold text-black"
          >
            Reload OmniVault
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const t = theme.use();
  const { tab, navSwitch, nonce } = ui.use();
  const [locked, setLocked] = useState(!!theme.get().appPin);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const [dragging, setDragging] = useState(false);
  const [visitedFiles, setVisitedFiles] = useState(tab === "Files");
  const hidden = useRef(0);

  useEffect(() => {
    try {
      window.OmniVaultNative?.setAppLocked?.(locked);
    } catch {
      /* ignore */
    }
  }, [locked]);

  useEffect(() => {
    if (tab === "Files" && !visitedFiles) setVisitedFiles(true);
  }, [tab, visitedFiles]);

  // Sync root --ui-scale so html { font-size: calc(min(100vw, 177.7778vh) / 96 * var(--ui-scale)); } updates crisply
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--ui-scale", String(t.uiScale / 100));
  }, [t.uiScale]);

  useEffect(() => {
    window.addEventListener("keydown", handleEnterCapture, true);
    window.addEventListener("keypress", handleKeyPressCapture, true);
    window.addEventListener("click", handleKeyboardClickGuard, true);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("blur", cancelPendingHold);
    const cleanupNative = installNativeRemoteHooks();
    const vis = () => {
      if (document.hidden) {
        hidden.current = Date.now();
        cancelPendingHold();
      } else if (hidden.current && theme.get().appPin && Date.now() - hidden.current >= theme.get().pinGrace * 1000) {
        setLocked(true);
      }
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("keydown", handleEnterCapture, true);
      window.removeEventListener("keypress", handleKeyPressCapture, true);
      window.removeEventListener("click", handleKeyboardClickGuard, true);
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("blur", cancelPendingHold);
      cleanupNative();
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  // Forward uncaught errors to native Logcat on Fire TV
  useEffect(() => {
    const onErr = (e: ErrorEvent) => {
      try {
        window.OmniVaultNative?.logError?.(`window.error: ${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`);
      } catch {
        /* ignore */
      }
    };
    const onRej = (e: PromiseRejectionEvent) => {
      try {
        window.OmniVaultNative?.logError?.(`unhandledrejection: ${String(e.reason)}`);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  // Native Fire TV startup: async storage + dirs (do NOT load installed apps on cold start)
  useEffect(() => {
    if (!isNativeRuntime()) return;
    const syncAll = async () => {
      try {
        refreshNativeStorage();
        await Promise.all([loadNativeDirAsync("internal"), loadNativeDirAsync("downloads")]);
      } catch (err) {
        try {
          window.OmniVaultNative?.logError?.(`startup sync error: ${String(err)}`);
        } catch {
          /* ignore */
        }
      }
    };
    const timer = window.setTimeout(() => {
      void syncAll();
      try {
        const p = getPermissions();
        if (p && !p.storage) requestNativePermissions();
      } catch {
        /* ignore */
      }
    }, 60);
    const prevPerm = window.__onPermissionsUpdated;
    window.__onPermissionsUpdated = () => {
      void syncAll();
    };
    return () => {
      window.clearTimeout(timer);
      window.__onPermissionsUpdated = prevPerm;
    };
  }, []);

  // Auto-mount all saved signed-in cloud accounts on startup
  useEffect(() => {
    for (const acct of cloudStore.get().accounts) {
      if (isAccountAuthed(acct)) {
        ensureCloudMount({
          cloudProvider: acct.provider,
          cloudId: acct.id,
          name: `${OAUTH_META[acct.provider].shortLabel} · ${acct.email || acct.label}`,
          rootPath: acct.provider === "dropbox" ? "" : "root",
        });
      }
    }
  }, []);

  // OAuth 2.0 callback handler (popup postMessage + native PKCE loopback bridge)
  useEffect(() => {
    const completeOAuth = async (
      provider: OAuthProvider,
      accountId: string,
      accessToken?: string,
      expiresIn?: number,
      code?: string,
      error?: string,
    ) => {
      const label = OAUTH_META[provider]?.label ?? getCloudDisplayName(provider);
      if (error) {
        toast(`${label} sign-in cancelled or failed: ${error}`);
        return;
      }
      const target = getAccount(accountId) ?? getAccountsByProvider(provider).slice(-1)[0];
      if (!target) {
        toast(`No ${label} account found to link.`);
        return;
      }
      if (accessToken) {
        const profile = await fetchAccountProfile(provider, accessToken).catch(() => undefined);
        saveAccountToken(target.id, accessToken, expiresIn, undefined, profile);
      } else if (code) {
        try {
          toast(`Completing ${label} sign-in…`);
          await exchangeAccountOAuthCode(target.id, code);
        } catch (err) {
          toast(`${label} sign-in failed: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
      } else {
        return;
      }
      const fresh = getAccount(target.id)!;
      if (provider === "gdrive" && fresh.accessToken) {
        const okScope = await verifyGoogleDriveScope(fresh.accessToken);
        if (!okScope) {
          toast("Warning: Google Drive read permission wasn't granted — re-sign in and check the Drive box.", undefined, 7000);
        }
      }
      const mountId = ensureCloudMount({
        cloudProvider: provider,
        cloudId: fresh.id,
        name: `${OAUTH_META[provider].shortLabel} · ${fresh.email || fresh.label}`,
        rootPath: provider === "dropbox" ? "" : "root",
      });
      toast(`${fresh.email || fresh.label} connected!`);
      window.dispatchEvent(new CustomEvent("omnivault-oauth-done", { detail: { provider, accountId: fresh.id, mountId } }));
      try {
        await loadCloudDir(mountId);
      } catch (err) {
        toast(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    // Detect if this window itself is the OAuth redirect popup
    const cb = parseOAuthCallback(window.location);
    if (cb) {
      if (window.opener && window.opener !== window) {
        try {
          window.opener.postMessage(
            {
              type: "omnivault-oauth",
              provider: cb.provider,
              accountId: cb.accountId,
              accessToken: cb.accessToken,
              expiresIn: cb.expiresIn,
              code: cb.code,
              error: cb.error,
            },
            window.location.origin,
          );
          window.close();
          return;
        } catch {
          /* fall through to same-window completion */
        }
      }
      window.history.replaceState({}, "", "/");
      void completeOAuth(cb.provider, cb.accountId, cb.accessToken, cb.expiresIn, cb.code, cb.error);
    }

    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data as {
        type?: string;
        provider?: string;
        accountId?: string;
        accessToken?: string;
        expiresIn?: number;
        code?: string;
        error?: string;
      } | null;
      if (!d || d.type !== "omnivault-oauth") return;
      if (d.provider !== "gdrive" && d.provider !== "onedrive" && d.provider !== "dropbox") return;
      void completeOAuth(d.provider, d.accountId || "", d.accessToken, d.expiresIn, d.code, d.error);
    };

    window.addEventListener("message", onMessage);
    window.__onNativeOAuth = (provider: string, accountId: string, accessToken: string, code?: string) => {
      if (provider === "gdrive" || provider === "onedrive" || provider === "dropbox") {
        void completeOAuth(provider, accountId || "", accessToken || undefined, undefined, code || undefined);
      }
    };
    window.__onNativeCloudClientId = (provider: string, cid: string, csec?: string, lbl?: string, ctype?: string) => {
      if (provider !== "gdrive" && provider !== "onedrive" && provider !== "dropbox") return;
      const parsedType = ctype === "desktop" || ctype === "web" ? ctype : undefined;
      const acct = upsertCloudAccount({ provider, clientId: cid, clientSecret: csec, label: lbl, clientType: parsedType });
      toast(`${acct.label} added! Click Sign in to connect.`);
      window.dispatchEvent(new CustomEvent("omnivault-clientid-received", { detail: { provider, account: acct } }));
    };
    let fsTimer: number | null = null;
    window.__onNativeFsChanged = (action: string, path: string) => {
      if (fsTimer !== null) window.clearTimeout(fsTimer);
      fsTimer = window.setTimeout(() => {
        fsTimer = null;
        try {
          refreshNativeStorage();
          void Promise.all([loadNativeDirAsync("internal"), loadNativeDirAsync("downloads")]);
          window.dispatchEvent(new CustomEvent("omnivault-fs-changed", { detail: { action, path } }));
        } catch {
          /* ignore */
        }
      }, 250);
    };
    window.__onNativeSendToTv = (rawJson: string) => {
      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        const checked = validateSendPayload(parsed);
        if (!checked.ok) {
          toast(`Send to TV rejected: ${checked.error}`);
          return;
        }
        const id = typeof parsed.id === "string" && parsed.id ? parsed.id : `stv-${Date.now()}`;
        const { url, type, title } = checked.value;
        const nativeResolved = parsed.resolvedType;
        const resolvedType: ResolvedSendType =
          nativeResolved === "video" || nativeResolved === "pdf" || nativeResolved === "apk" || nativeResolved === "download"
            ? nativeResolved
            : checked.value.resolvedType;
        const safeName = title.replace(/[\\/:*?"<>|]/g, "_");
        let fileId: string | undefined;
        let status: "arrived" | "downloading" | "ready" | "playing" = "arrived";

        if (resolvedType === "video") {
          if (type === "video" && !lockedRef.current) {
            const mediaName = /\.(mp4|mkv|m3u8|mpd|webm|mov|avi|m4v|ts|flv|wmv)$/i.test(safeName) ? safeName : `${safeName}.mp4`;
            fileId = add("downloads", {
              name: mediaName,
              size: 0,
              mtime: Date.now(),
              url,
              note: "Beamed via Send to TV",
            });
            playVideo(fileId);
            status = "playing";
          }
        } else {
          status = isNativeRuntime() ? "downloading" : "arrived";
        }

        upsertSendToTvItem({
          id,
          url,
          title,
          requestedType: type,
          resolvedType,
          status,
          downloadedBytes: 0,
          totalBytes: 0,
          ...(fileId ? { fileId } : {}),
          createdAt: Date.now(),
        });
        window.dispatchEvent(new CustomEvent("omnivault-send-to-tv", { detail: { id, url, type, resolvedType, title, fileId } }));
      } catch (err) {
        toast(`Send to TV error: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    window.__onNativeSendToTvProgress = (rawJson: string) => {
      try {
        const data = JSON.parse(rawJson) as {
          id?: string;
          status?: "downloading" | "ready" | "error";
          downloadedBytes?: number;
          totalBytes?: number;
          path?: string;
          error?: string;
        };
        if (!data.id) return;
        let fileId: string | undefined;
        if (data.status === "ready" && data.path) {
          const isCachePdf = /[\\/]send-to-tv-pdfs[\\/]/i.test(data.path);
          if (!isCachePdf) {
            fileId = findOrCreateNativeNode(
              data.path,
              data.path.split(/[\\/]/).pop() || "download",
              data.downloadedBytes || 0,
              Date.now(),
              "downloads",
            );
            void loadNativeDirAsync("downloads");
          }
        }
        patchSendToTvItem(data.id, {
          status: data.status || "downloading",
          downloadedBytes: data.downloadedBytes ?? 0,
          totalBytes: data.totalBytes ?? 0,
          ...(data.path ? { path: data.path } : {}),
          ...(fileId ? { fileId } : {}),
          ...(data.error ? { error: data.error } : {}),
          createdAt: Date.now(),
        });
      } catch {
        /* ignore malformed progress payloads */
      }
    };
    syncLanPinToNative();
    return () => {
      if (fsTimer !== null) window.clearTimeout(fsTimer);
      window.removeEventListener("message", onMessage);
      delete window.__onNativeOAuth;
      delete window.__onNativeCloudClientId;
      delete window.__onNativeFsChanged;
      delete window.__onNativeSendToTv;
      delete window.__onNativeSendToTvProgress;
    };
  }, []);

  /* Keep focus clean after tab changes */
  useLayoutEffect(() => {
    if (navSwitch) return; // user is actively moving along top nav bar
    const id = setTimeout(() => {
      const a = document.activeElement as HTMLElement | null;
      const inActivePanel = !!a?.closest(`[data-tab-panel="${tab}"]`);
      const onNav = !!a?.dataset.nav;
      if (!overlayOpen() && (!a || a === document.body || !a.isConnected || (!inActivePanel && !onNav))) {
        focusTabContent(tab);
      }
    }, 45);
    return () => clearTimeout(id);
  }, [tab, nonce, navSwitch]);

  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!e.dataTransfer.files.length) return;
    const ids = ingestFiles(e.dataTransfer.files);
    const first = get(ids[0])!;
    if (kindOf(first.name) === "apk") installApk(first.name, first.size, first.id);
    else if (kindOf(first.name) === "archive") go("Files", { dir: "downloads" });
    else openItem(first.id, ids);
  };

  const wall = t.wallpaper
    ? t.wallpaper.startsWith("linear") || t.wallpaper.startsWith("radial")
      ? t.wallpaper
      : `url("${t.wallpaper}") center / cover`
    : "";

  const padX = `${(t.overscan * 0.96).toFixed(3)}rem`;
  const padY = `${Math.min(t.overscan * 0.54, 4.32).toFixed(3)}rem`;

  const renderTab = (name: Tab) => {
    switch (name) {
      case "Home":
        return <Home />;
      case "Files":
        return <Files />;
      case "Media":
        return <Media />;
      case "Transfer":
        return <Transfer />;
      case "Downloader":
        return <Downloader />;
      case "Apps":
        return <Apps />;
      case "Settings":
        return <Settings onLock={() => setLocked(true)} />;
    }
  };

  return (
    <AppErrorBoundary>
    <div
      className="ov-root fixed inset-0 flex items-center justify-center overflow-hidden"
      style={cssVars(t) as React.CSSProperties}
      data-surface={t.surfaceMode}
      data-native={isNativeRuntime() ? "true" : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer.types.includes("Files")) setDragging(true);
      }}
      onDragLeave={(e) => !e.relatedTarget && setDragging(false)}
      onDrop={drop}
    >
      {wall && (
        <>
          <div className="pointer-events-none absolute inset-0" style={{ background: wall }} />
          <div className="pointer-events-none absolute inset-0 bg-canvas" style={{ opacity: t.dim / 100 }} />
        </>
      )}
      {!isNativeRuntime() && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: "radial-gradient(ellipse 65% 38% at 50% 0%, var(--ambient), transparent 72%)" }}
        />
      )}

      {/* Crisp native rem 16:9 stage (zero transform: scale() blur) */}
      <div
        id="ov-stage"
        dir={t.rtl ? "rtl" : "ltr"}
        className="relative h-[54rem] w-[96rem] max-h-full max-w-full shrink-0 overflow-clip"
      >
        <div
          className="flex h-full flex-col"
          style={{ padding: `${padY} ${padX}` }}
          inert={locked}
        >
          <Header />
          <main className="relative min-h-0 flex-1">
            {/* Keep only Home and Files mounted once visited; unmount heavy secondary tabs when inactive */}
            <div
              data-tab-panel="Home"
              inert={tab !== "Home" || locked}
              className="h-full w-full flex-col"
              style={{ display: tab === "Home" ? "flex" : "none" }}
            >
              <Home />
            </div>
            {visitedFiles && (
              <div
                data-tab-panel="Files"
                inert={tab !== "Files" || locked}
                className="h-full w-full flex-col"
                style={{ display: tab === "Files" ? "flex" : "none" }}
              >
                <Files />
              </div>
            )}
            {tab !== "Home" && tab !== "Files" && (
              <div data-tab-panel={tab} inert={locked} className="flex h-full w-full flex-col">
                <Suspense fallback={null}>{renderTab(tab)}</Suspense>
              </div>
            )}
          </main>
        </div>

        <RootBack />
        <MusicBar />
        <JobsPanel />
        <div id="ov-layer" className="pointer-events-none absolute inset-0 z-30" />
        <Suspense fallback={null}>
          <AnalyzerScreen />
          <Viewer />
          <VideoPlayer />
          <AudioPlayer />
        </Suspense>
        <InstallerHost />
        <SendToTvOverlay />
        <Toasts />
        {locked && t.appPin && <AppLock onUnlock={() => setLocked(false)} />}
        {dragging && (
          <div className="pointer-events-none absolute inset-4 z-[65] flex items-center justify-center rounded-3xl border-2 border-dashed border-accent bg-canvas/85 text-[1.7rem] font-bold backdrop-blur-md">
            Drop to add to Download — video, audio, images, PDF, text, ZIP, APK
          </div>
        )}
      </div>

      <VolumeHud />
      <HoldRingHud />
      <RemoteHud />
    </div>
    </AppErrorBoundary>
  );
}
