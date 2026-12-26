import { useEffect, useRef, useState } from "react";
import { Check, Cloud, Copy, ExternalLink, FolderOpen, Globe, LogOut, Network, Plus, RefreshCw, ShieldCheck, Trash2, Upload, Wifi } from "lucide-react";
import { Btn, Ltr, Modal, PinPad, QR, Seg, Toggle } from "@/components/ui";
import { createStore, go, toast, ui } from "@/lib/store";
import { add, ensureCloudMount, ingestFiles, removeCloudMount, uniqueName, vfsStore } from "@/lib/vfs";
import {
  clearOAuthToken,
  cloudStore,
  connectWebDav,
  getOAuthClientId,
  getOAuthClientSource,
  getOAuthRedirectUri,
  getOAuthToken,
  isNativeCloudEnv,
  OAUTH_META,
  OAUTH_PROVIDERS,
  openOAuthPopup,
  removeWebDav,
  setOAuthClientId,
  type OAuthProvider,
} from "@/lib/cloud";
import { fmtSize } from "@/lib/util";

const getNativeBridge = () => (typeof window !== "undefined" ? window.OmniVaultNative : undefined);
const isNativeEnv = () => isNativeCloudEnv();
const getLanIp = (): string => {
  const ip = getNativeBridge()?.getDeviceIp?.();
  if (ip && ip !== "0.0.0.0") return ip;
  return "127.0.0.1";
};

const xfer = createStore({
  server: false,
  serverUrl: "",
  pin: "4821",
  idle: 300,
  autoStop: 300,
});

const genPin = () => String(1000 + Math.floor(Math.random() * 9000));

setInterval(() => {
  const s = xfer.get();
  if (!s.server) return;
  if (s.idle <= 1) {
    getNativeBridge()?.stopWebConnect?.();
    xfer.set({ server: false, serverUrl: "" });
    toast("Web Connect stopped after being idle");
  } else xfer.set({ idle: s.idle - 1 });
}, 1000);

function WebConnect() {
  const s = xfer.use();
  const [auth, setAuth] = useState(false);
  const [err, setErr] = useState("");
  const [up, setUp] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nativeBridge = getNativeBridge();
  const hasRealServer = Boolean(nativeBridge?.startWebConnect);
  const previewUrl = "http://127.0.0.1:4173";
  const realUrl = s.serverUrl || `http://${getLanIp()}:8088`;
  const url = hasRealServer ? realUrl : previewUrl;

  useEffect(() => {
    window.__onNativeUpload = (name: string, size: number, path?: string) => {
      add("downloads", {
        name: uniqueName("downloads", name),
        size: size || 0,
        mtime: Date.now(),
        note: path ? `Received via Web Connect (${path})` : "Received via Web Connect",
      });
      setUp((u) => [`${name} · ${fmtSize(size || 0)} (phone)`, ...u]);
      xfer.set({ idle: xfer.get().autoStop });
      toast(`Received ${name} in Download`);
    };
    return () => {
      delete window.__onNativeUpload;
    };
  }, []);

  const toggleServer = (on: boolean) => {
    const newPin = genPin();
    if (on) {
      let startedUrl = "";
      if (nativeBridge?.startWebConnect) {
        try {
          const ret = nativeBridge.startWebConnect(newPin, 8088, s.autoStop);
          startedUrl = ret && /^https?:\/\//i.test(ret) ? ret : `http://${getLanIp()}:8088`;
          toast(`Web Connect live at ${startedUrl}`);
        } catch (e) {
          toast(`Could not start Web Connect: ${e instanceof Error ? e.message : String(e)}`);
          return;
        }
      }
      xfer.set({ server: true, serverUrl: startedUrl, idle: s.autoStop, pin: newPin });
      setAuth(false);
      setUp([]);
    } else {
      nativeBridge?.stopWebConnect?.();
      xfer.set({ server: false, serverUrl: "" });
      setAuth(false);
    }
  };

  const regeneratePin = () => {
    const p = genPin();
    if (hasRealServer && s.server && nativeBridge?.startWebConnect) {
      try {
        const ret = nativeBridge.startWebConnect(p, 8088, s.autoStop);
        if (ret && /^https?:\/\//i.test(ret)) xfer.set({ serverUrl: ret });
      } catch {
        /* ignore */
      }
    }
    xfer.set({ pin: p, idle: s.autoStop });
    setAuth(false);
    setErr("");
    toast(`New Web Connect PIN: ${p}`);
  };

  const receive = (files: FileList | File[]) => {
    const list = Array.from(files);
    ingestFiles(list, "downloads");
    setUp((u) => [...list.map((f) => `${f.name} · ${fmtSize(f.size)}`), ...u]);
    xfer.set({ idle: s.autoStop });
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.15fr] gap-5">
      <div className="card flex flex-col p-6">
        <Toggle
          label="Local HTTP server"
          desc={hasRealServer ? "Embedded LAN server (port 8088+) — scan from your phone" : "Live preview mode (laptop) — real LAN server runs inside the APK"}
          on={s.server}
          onChange={toggleServer}
        />
        {s.server ? (
          <div className="mt-4 flex flex-1 items-center gap-5">
            <QR value={`${url}/?pin=${s.pin}`} size={138} />
            <div className="min-w-0 flex-1">
              {hasRealServer ? (
                <>
                  <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[0.75rem] font-semibold text-emerald-300">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" /> Live LAN Server
                  </div>
                  <Ltr className="mono block text-[1.06rem] font-bold break-all">{url}</Ltr>
                </>
              ) : (
                <>
                  <div className="mb-1 inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[0.75rem] font-semibold text-accent">
                    Live preview mode (laptop)
                  </div>
                  <Ltr className="mono block truncate text-[1.1rem] font-bold text-ink">{previewUrl}</Ltr>
                  <div className="mt-1 text-[0.8rem] leading-snug text-muted">
                    Browser mode cannot bind a raw LAN socket. The real LAN HTTP server (<span className="mono">:8088</span>) starts automatically inside the OmniVault APK on Fire TV / Android TV.
                  </div>
                </>
              )}
              <div className="mt-3 flex items-center gap-2 text-[0.86rem] text-muted">
                <span>Session PIN</span>
                <Btn sm onClick={regeneratePin}>
                  <RefreshCw size={12} /> Regenerate PIN
                </Btn>
              </div>
              <div className="mono text-[3rem] leading-none font-bold tracking-[0.18em] text-accent" dir="ltr">{s.pin}</div>
              <div className="mono mt-2.5 text-[0.84rem] text-ink2">Idle auto-stop in {Math.floor(s.idle / 60)}:{String(s.idle % 60).padStart(2, "0")}</div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-[0.94rem] text-muted">
            <div>Server is off. Nothing is listening on the network.</div>
            {!hasRealServer && (
              <div className="text-[0.82rem]">Turn on to test the interactive phone upload flow right here in laptop preview mode.</div>
            )}
          </div>
        )}
        <Seg label="Idle auto-stop" value={s.autoStop} options={[[300, "5m"], [900, "15m"], [1800, "30m"]]} onChange={(v) => xfer.set({ autoStop: v, idle: v })} />
      </div>
      <div className="card flex min-h-0 flex-col overflow-hidden" dir="ltr">
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[0.86rem] text-muted">
          <Globe size={13} /> <span className="mono">{hasRealServer ? url : previewUrl}</span>
          <span className="ms-auto">{hasRealServer ? "Phone upload preview" : "Live preview mode (laptop)"}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center p-4">
          {!s.server ? (
            <div className="text-center text-muted">
              <div>Server is stopped</div>
              <div className="mt-1 text-[0.82rem]">Toggle “Local HTTP server” on the left to {hasRealServer ? "listen on port 8088" : "try the local dropzone"}.</div>
            </div>
          ) : !auth ? (
            <>
              <div className="mb-2 text-[1rem] font-bold">Enter the PIN shown on {hasRealServer ? "your TV" : "the left"}</div>
              <div className="origin-top scale-[.82] -mb-12">
                <PinPad auto={false} error={err} onSubmit={(p) => { if (p === xfer.get().pin) { setAuth(true); setErr(""); } else setErr("Incorrect PIN"); }} />
              </div>
            </>
          ) : (
            <>
              <button
                onClick={() => input.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(true); }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); receive(e.dataTransfer.files); }}
                className={`f-row flex w-full flex-1 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed ${over ? "border-accent" : "border-line"}`}
              >
                <Upload size={32} />
                <span className="text-[1.07rem] font-bold">Drop files here to import into Download</span>
                <span className="text-[0.86rem] text-muted">{hasRealServer ? "or scan the QR on your phone to upload over Wi-Fi" : "or click to browse local files"}</span>
              </button>
              <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && receive(e.target.files)} />
              <div className="mt-2 max-h-20 w-full overflow-auto">
                {up.map((u, i) => <div key={i} className="mono text-[0.86rem] text-ink2">✓ {u}</div>)}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function WebDavModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("My Nextcloud");
  const [url, setUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [rememberPw, setRememberPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      const { conn, entries } = await connectWebDav({
        name,
        url,
        username,
        password,
        persistPassword: rememberPw,
      });
      const mountId = ensureCloudMount({
        cloudProvider: "webdav",
        cloudId: conn.id,
        name: `${conn.name} (WebDAV)`,
        rootPath: conn.url,
        rootHref: conn.url,
        entries,
      });
      toast(`Connected to ${conn.name} · ${entries.length} item${entries.length === 1 ? "" : "s"}`);
      onClose();
      go("Files", { dir: mountId });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Connect WebDAV / Nextcloud / ownCloud"
      sub="Real HTTP PROPFIND — zero API keys required"
      onClose={onClose}
      width={600}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="solid" disabled={busy || !url.trim()} onClick={() => void submit()}>
            {busy ? <RefreshCw size={14} className="animate-spin" /> : <Cloud size={14} />}
            {busy ? "Connecting…" : "Connect & browse"}
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-muted">Display name</span>
            <input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="Home Nextcloud" />
          </label>
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-muted">Username</span>
            <input className="input w-full" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="user" autoComplete="username" />
          </label>
        </div>
        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">WebDAV Server URL</span>
          <input
            className="input mono w-full"
            dir="ltr"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://cloud.example.com/remote.php/dav/files/user/"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">Password / App password</span>
          <input
            className="input w-full"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="App password recommended"
            autoComplete="current-password"
          />
        </label>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-fill/50 px-3 py-2 text-[0.82rem] text-ink2">
          <input
            type="checkbox"
            className="mt-0.5 accent-amber-400"
            checked={rememberPw}
            onChange={(e) => setRememberPw(e.target.checked)}
          />
          <span>
            Remember password in browser storage on this device. Leave unchecked to keep the password in session memory only.
          </span>
        </label>
        {err && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[0.84rem] text-accent">
            {err}
          </div>
        )}
      </div>
    </Modal>
  );
}

function OAuthModal({ provider, onClose }: { provider: OAuthProvider; onClose: () => void }) {
  const meta = OAUTH_META[provider];
  const native = isNativeEnv();
  const [clientId, setClientId] = useState(() => getOAuthClientId(provider));
  const [copied, setCopied] = useState(false);
  const [launchState, setLaunchState] = useState<null | { mode: "popup" | "native"; url: string; blocked?: boolean }>(null);
  const [err, setErr] = useState("");
  const redirectUri = getOAuthRedirectUri(provider);
  const source = getOAuthClientSource(provider);

  const saveId = () => {
    setOAuthClientId(provider, clientId);
    toast(`Saved ${meta.label} Client ID locally`);
  };

  const signIn = () => {
    const trimmed = clientId.trim();
    if (!trimmed) {
      setErr(`Paste your ${meta.label} OAuth Client ID first.`);
      return;
    }
    setErr("");
    setOAuthClientId(provider, trimmed);
    try {
      const res = openOAuthPopup(provider, trimmed);
      setLaunchState(res);
      if (res.mode === "popup" && res.blocked) {
        setErr("Browser blocked the popup window. Allow popups for this site and click Sign in again.");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const copyUri = () => {
    void navigator.clipboard?.writeText(redirectUri).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <Modal
      title={`${clientId.trim() ? "Sign in to" : "Setup"} ${meta.label}`}
      sub="Bring your own OAuth 2.0 Client ID — zero hardcoded secrets"
      onClose={onClose}
      width={620}
      footer={
        <>
          <Btn onClick={onClose}>Close</Btn>
          <Btn onClick={saveId} disabled={!clientId.trim()}>Save Client ID</Btn>
          <Btn kind="solid" disabled={!clientId.trim()} onClick={signIn}>
            <ExternalLink size={14} /> Sign in with {meta.shortLabel}
          </Btn>
        </>
      }
    >
      <div className="space-y-3 text-[0.88rem]">
        <div className="rounded-xl bg-fill/50 px-3.5 py-2.5 text-ink2">
          <div>{meta.setupHint}</div>
          <div className="mt-1.5 text-[0.8rem] text-muted">
            Env variable option: <span className="mono text-ink">{meta.envKey}</span> (source: <span className="mono text-ink">{source}</span>).
          </div>
        </div>

        <div>
          <span className="mb-1 block text-[0.8rem] text-muted">Authorized Redirect URI (copy into your OAuth app)</span>
          <div className="flex items-center gap-2">
            <input className="input mono min-w-0 flex-1 text-[0.8rem]" dir="ltr" readOnly value={redirectUri} />
            <Btn sm onClick={copyUri}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</Btn>
          </div>
        </div>

        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">{meta.label} OAuth Client ID</span>
          <input
            className="input mono w-full"
            dir="ltr"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Paste your OAuth Client ID (stored in localStorage)"
          />
        </label>

        {launchState && launchState.mode === "popup" && !launchState.blocked && (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-emerald-200">
            <RefreshCw size={15} className="shrink-0 animate-spin" />
            <span>Waiting for sign-in inside the centered popup window… It will close automatically when approved.</span>
          </div>
        )}

        {launchState && launchState.mode === "native" && (
          <div className="flex items-center gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
            <QR value={launchState.url} size={110} />
            <div className="text-[0.84rem] text-ink2">
              <div className="font-semibold text-emerald-300">Loopback Sign-In Bridge Active</div>
              <div className="mt-1">
                Opened securely outside the WebView to avoid Google’s <span className="mono">disallowed_useragent</span> block. Complete sign-in in the browser or scan the QR code on your phone.
              </div>
            </div>
          </div>
        )}

        {native && !launchState && (
          <div className="text-[0.8rem] text-muted">
            On Android TV / Fire TV, OmniVault uses its local loopback callback bridge (<span className="mono">127.0.0.1:8088</span>) so OAuth never triggers WebView blocks.
          </div>
        )}

        {err && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[0.84rem] text-accent">
            {err}
          </div>
        )}

        <div className="text-[0.8rem] text-muted">
          Developer console:{" "}
          <button
            type="button"
            className="underline decoration-dotted hover:text-ink"
            onClick={() => {
              if (native && getNativeBridge()?.openBrowser) getNativeBridge()!.openBrowser(meta.docsUrl);
              else window.open(meta.docsUrl, "_blank", "noopener,noreferrer");
            }}
          >
            {meta.docsUrl}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function LanCloud() {
  const cs = cloudStore.use();
  vfsStore.use();
  const [webdavOpen, setWebdavOpen] = useState(false);
  const [oauthOpen, setOauthOpen] = useState<OAuthProvider | null>(null);

  useEffect(() => {
    const onDone = () => setOauthOpen(null);
    window.addEventListener("omnivault-oauth-done", onDone);
    return () => window.removeEventListener("omnivault-oauth-done", onDone);
  }, []);

  const openOAuthDrive = (p: OAuthProvider) => {
    const label = OAUTH_META[p].label;
    const mountId = ensureCloudMount({
      cloudProvider: p,
      cloudId: `oauth:${p}`,
      name: `${label} (Live)`,
      rootPath: p === "dropbox" ? "" : "root",
    });
    go("Files", { dir: mountId });
  };

  const openWebDavMount = (id: string, displayName: string, url: string) => {
    const mountId = ensureCloudMount({
      cloudProvider: "webdav",
      cloudId: id,
      name: `${displayName} (WebDAV)`,
      rootPath: url,
      rootHref: url,
    });
    go("Files", { dir: mountId });
  };

  const signOutOAuth = (p: OAuthProvider) => {
    clearOAuthToken(p);
    removeCloudMount(`oauth:${p}`);
    toast(`Signed out of ${OAUTH_META[p].label}`);
  };

  const deleteWebDav = (id: string, displayName: string) => {
    removeWebDav(id);
    removeCloudMount(id);
    toast(`Removed ${displayName}`);
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-2 gap-5">
      <div className="card flex min-h-0 flex-col p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[1.21rem] font-bold"><Network size={18} /> WebDAV / Nextcloud</div>
          <Btn sm kind="primary" data-autofocus onClick={() => setWebdavOpen(true)}><Plus size={13} /> Add Server</Btn>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-auto">
          {cs.webdavs.map((w) => (
            <div key={w.id} className="flex items-center gap-1.5">
              <button className="f-row flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-start" onClick={() => openWebDavMount(w.id, w.name, w.url)}>
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-[0.98rem] font-semibold">
                    <span className="truncate">{w.name}</span>
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-emerald-300">Live</span>
                  </span>
                  <Ltr className="mono block truncate text-[0.76rem] text-muted">WebDAV · {w.url}</Ltr>
                </span>
                <span className="text-[0.84rem] text-emerald-300">Open ›</span>
              </button>
              <Btn sm aria-label={`Remove ${w.name}`} onClick={() => deleteWebDav(w.id, w.name)}><Trash2 size={12} /></Btn>
            </div>
          ))}
          {!cs.webdavs.length && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[0.92rem] text-muted">
              <div>No WebDAV, Nextcloud, or ownCloud servers connected yet.</div>
              <div className="text-[0.8rem]">Uses real HTTP PROPFIND with zero API keys required.</div>
            </div>
          )}
        </div>
      </div>

      <div className="card flex min-h-0 flex-col p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[1.21rem] font-bold"><Cloud size={18} /> Cloud Drives (OAuth 2.0)</div>
        </div>
        <div className="min-h-0 flex-1 space-y-1.5 overflow-auto">
          {OAUTH_PROVIDERS.map((p) => {
            const meta = OAUTH_META[p];
            const authed = Boolean(getOAuthToken(p));
            const configured = Boolean(getOAuthClientId(p));
            return (
              <div key={p} className="flex items-center gap-1.5">
                <button
                  className="f-row flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-start"
                  onClick={() => (authed ? openOAuthDrive(p) : setOauthOpen(p))}
                >
                  <span className={`h-2 w-2 shrink-0 rounded-full ${authed ? "bg-emerald-400" : "bg-muted"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[0.98rem] font-semibold">
                      <span>{meta.label}</span>
                      {authed ? (
                        <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-emerald-300">Live</span>
                      ) : (
                        <span className="rounded-full bg-fill px-2 py-0.5 text-[0.68rem] font-semibold uppercase text-muted">
                          {configured ? "Ready" : "OAuth"}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[0.76rem] text-muted">
                      {authed ? "Authenticated — click to browse live files" : configured ? "Client ID configured — click to sign in" : "BYO OAuth Client ID (zero hardcoded secrets)"}
                    </span>
                  </span>
                  <span className="shrink-0 text-[0.84rem] text-muted">
                    {authed ? "Open ›" : configured ? "Sign in" : "Setup OAuth"}
                  </span>
                </button>
                {authed && (
                  <Btn sm aria-label={`Sign out ${meta.label}`} title="Sign out" onClick={() => signOutOAuth(p)}>
                    <LogOut size={12} />
                  </Btn>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {webdavOpen && <WebDavModal onClose={() => setWebdavOpen(false)} />}
      {oauthOpen && <OAuthModal provider={oauthOpen} onClose={() => setOauthOpen(null)} />}
    </div>
  );
}

export default function Transfer() {
  const s = xfer.use();
  const { params, nonce } = ui.use();
  const [view, setView] = useState<"hub" | "web" | "lan">((params.view as "lan") ?? "web");
  useEffect(() => {
    if (params.view) setView(params.view as "lan");
  }, [nonce]);
  const native = isNativeEnv();
  const tile = "f-card card flex min-h-0 flex-col justify-between p-5 text-start";
  return (
    <div className="flex h-full flex-col gap-4 pt-5">
      <Seg value={view} options={[["web", "Web Connect"], ["lan", "LAN & Cloud"], ["hub", "Overview"]]} onChange={setView} />
      {view === "hub" && (
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-5">
          <button data-autofocus className={tile} onClick={() => setView("web")}>
            <div className="flex items-center gap-3 text-[1.45rem] font-bold"><Globe size={24} className="text-accent" /> Web Connect</div>
            <div className="mt-2 space-y-2 text-[0.95rem] text-ink2">
              <div>Upload photos, videos, PDFs & APKs straight from your phone or laptop browser to <span className="mono">/sdcard/Download</span>.</div>
              <div className="flex items-center gap-2 text-[0.86rem] text-muted">
                <Wifi size={14} /> {s.server ? `Live at ${s.serverUrl || `http://${getLanIp()}:8088`} · PIN ${s.pin}` : native ? `LAN IP ${getLanIp()} · Port 8088` : "Laptop browser preview"}
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2 text-[0.9rem] font-semibold text-accent">
              <ShieldCheck size={15} /> PIN-protected local HTTP server ›
            </div>
          </button>
          <button className={tile} onClick={() => setView("lan")}>
            <div className="flex items-center gap-3 text-[1.45rem] font-bold"><Cloud size={24} className="text-accent" /> LAN & Cloud Drives</div>
            <div className="mt-2 space-y-2 text-[0.95rem] text-ink2">
              <div>Mount real WebDAV / Nextcloud / ownCloud servers or sign in to Google Drive, OneDrive & Dropbox inside OmniVault.</div>
              <div className="flex items-center gap-2 text-[0.86rem] text-muted">
                <FolderOpen size={14} /> Mounted drives appear natively in Files ›
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2 text-[0.9rem] font-semibold text-accent">
              <Network size={15} /> Manage connections ›
            </div>
          </button>
        </div>
      )}
      {view === "web" && <WebConnect />}
      {view === "lan" && <LanCloud />}
    </div>
  );
}
