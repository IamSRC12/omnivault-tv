import { useEffect, useRef, useState } from "react";
import { Check, Cloud, Copy, ExternalLink, FolderOpen, Globe, LogOut, Network, PackagePlus, PencilLine, Plus, RefreshCw, Server, Settings2, ShieldCheck, Trash2, Upload, Wifi } from "lucide-react";
import { Btn, Ltr, Modal, QR, Seg, Toggle } from "@/components/ui";
import { createStore, go, toast, ui } from "@/lib/store";
import { nativeInstallApk, promptNativeText } from "@/lib/native";
import { openItem } from "@/media/engine";
import { installApk } from "@/tabs/Apps";
import { add, ensureCloudMount, findOrCreateNativeNode, get as getNode, ingestFiles, loadNativeDirAsync, removeCloudMount, uniqueName, vfsStore } from "@/lib/vfs";
import {
  cloudStore,
  connectWebDav,
  getAccount,
  getActiveLoopbackPort,
  getEffectiveClientCredentials,
  getEffectiveGoogleClientType,
  getOAuthClientId,
  getOAuthClientSource,
  getOAuthRedirectUri,
  isAccountAuthed,
  isNativeCloudEnv,
  listCloudFolder,
  OAUTH_META,
  OAUTH_PROVIDERS,
  openAccountOAuth,
  pollOneDriveDeviceLogin,
  removeCloudAccount,
  removeWebDav,
  signOutAccount,
  startOneDriveDeviceLogin,
  upsertCloudAccount,
  type CloudAccount,
  type CloudEntry,
  type GoogleClientType,
  type OAuthProvider,
} from "@/lib/cloud";
import { fmtSize, kindOf } from "@/lib/util";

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

let xferTimer: number | null = null;
function ensureXferTimer() {
  if (xferTimer !== null) return;
  xferTimer = window.setInterval(() => {
    const s = xfer.get();
    if (!s.server) {
      if (xferTimer !== null) {
        window.clearInterval(xferTimer);
        xferTimer = null;
      }
      return;
    }
    if (s.idle <= 1) {
      getNativeBridge()?.stopWebConnect?.();
      xfer.set({ server: false, serverUrl: "" });
      toast("Web Connect stopped after being idle");
      if (xferTimer !== null) {
        window.clearInterval(xferTimer);
        xferTimer = null;
      }
    } else xfer.set({ idle: s.idle - 1 });
  }, 1000);
}
xfer.subscribe(() => {
  if (xfer.get().server) ensureXferTimer();
});

interface ReceivedItem {
  id: string;
  name: string;
  size: number;
  source: string;
  realPath?: string;
}

function WebConnect() {
  const s = xfer.use();
  const [up, setUp] = useState<ReceivedItem[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nativeBridge = getNativeBridge();
  const hasRealServer = Boolean(nativeBridge?.startWebConnect);
  const previewUrl = "http://127.0.0.1:4173";
  const realUrl = s.serverUrl || `http://${getLanIp()}:8088`;
  const url = hasRealServer ? realUrl : previewUrl;

  useEffect(() => {
    window.__onNativeUpload = (name: string, size: number, path?: string) => {
      const id = path
        ? findOrCreateNativeNode(path, name, size || 0, Date.now(), "downloads")
        : add("downloads", {
            name: uniqueName("downloads", name),
            size: size || 0,
            mtime: Date.now(),
            note: "Received via Web Connect",
          });
      if (path) void loadNativeDirAsync("downloads");
      setUp((u) => [{ id, name, size: size || 0, source: "phone", realPath: path }, ...u]);
      xfer.set({ idle: xfer.get().autoStop });
      toast(`Received ${name} in Download`);
    };
    return () => {
      delete window.__onNativeUpload;
    };
  }, []);

  const openReceived = (item: ReceivedItem) => {
    const node = getNode(item.id);
    if (node) {
      if (kindOf(item.name) === "apk") {
        if (hasRealServer && (item.realPath || node.realPath)) {
          nativeInstallApk((item.realPath || node.realPath)!);
        } else {
          installApk(node.name, node.size, node.id);
        }
        return;
      }
      openItem(node.id, [node.id]);
    } else {
      go("Files", { dir: "downloads" });
    }
  };

  const installReceived = (item: ReceivedItem) => {
    const node = getNode(item.id);
    const rp = item.realPath || node?.realPath;
    if (hasRealServer && rp) {
      nativeInstallApk(rp);
      return;
    }
    installApk(item.name, item.size, item.id);
  };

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
      setUp([]);
    } else {
      nativeBridge?.stopWebConnect?.();
      xfer.set({ server: false, serverUrl: "" });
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
    toast(`New Web Connect PIN: ${p}`);
  };

  const receive = (files: FileList | File[]) => {
    const list = Array.from(files);
    const ids = ingestFiles(list, "downloads");
    setUp((u) => [
      ...list.map((f, i) => ({ id: ids[i], name: f.name, size: f.size, source: "local" })),
      ...u,
    ]);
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
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <div className="flex items-center gap-2 text-[0.9rem] font-semibold text-ink">
            <FolderOpen size={15} className="text-accent" />
            <span>Received Files{up.length ? ` (${up.length})` : ""}</span>
          </div>
          <Btn sm onClick={() => go("Files", { dir: "downloads" })}>
            <FolderOpen size={12} /> Open Download
          </Btn>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          {up.length > 0 ? (
            <div className="min-h-0 flex-1 space-y-2 overflow-auto pr-1">
              {up.map((item, i) => {
                const isApk = /\.(apk|apks|xapk)$/i.test(item.name);
                return (
                  <div key={`${item.id}-${i}`} className="flex items-center gap-3 rounded-xl bg-fill/50 px-3.5 py-2.5">
                    <span className="min-w-0 flex-1 truncate text-[0.92rem] font-semibold text-ink">{item.name}</span>
                    <span className="mono shrink-0 pe-1 text-[0.8rem] text-muted">{fmtSize(item.size)}</span>
                    {isApk && (
                      <Btn sm kind="primary" onClick={() => installReceived(item)}>
                        <PackagePlus size={12} /> Install
                      </Btn>
                    )}
                    <Btn sm onClick={() => openReceived(item)}>
                      <FolderOpen size={12} /> Open
                    </Btn>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-[0.9rem] text-muted">
              <Upload size={28} className="opacity-50" />
              <div className="font-semibold text-ink2">No files received yet</div>
              <div className="max-w-sm text-[0.82rem]">
                {s.server
                  ? "Scan the QR code on your phone to send videos, PDFs, or APKs (up to 2 GB each). They’ll appear here with Install & Open buttons."
                  : "Turn on Local HTTP server on the left to start receiving files from your phone or laptop."}
              </div>
            </div>
          )}
          {!hasRealServer && (
            <>
              <button
                onClick={() => input.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(true); }}
                onDragLeave={() => setOver(false)}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); receive(e.dataTransfer.files); }}
                className={`f-row flex h-24 w-full shrink-0 items-center justify-center gap-2 rounded-2xl border-2 border-dashed text-[0.88rem] ${over ? "border-accent" : "border-line"}`}
              >
                <Upload size={18} />
                <span>Drop local files here to test Receive list</span>
              </button>
              <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && receive(e.target.files)} />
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

function OAuthModal({ provider, account, autoStart, onClose }: { provider: OAuthProvider; account?: CloudAccount; autoStart?: boolean; onClose: () => void }) {
  const meta = OAUTH_META[provider];
  const native = isNativeEnv();
  const [label, setLabel] = useState(() => account?.label ?? "");
  const [clientId, setClientId] = useState(() => account?.clientId || getOAuthClientId(provider));
  const [clientSecret, setClientSecret] = useState(() => account?.clientSecret ?? "");
  const [clientType, setClientType] = useState<GoogleClientType>(() =>
    account ? getEffectiveGoogleClientType(account) : (native ? "desktop" : "web"),
  );
  const [copied, setCopied] = useState(false);
  const [launchState, setLaunchState] = useState<null | { mode: "popup" | "native"; url: string; blocked?: boolean }>(null);
  const [device, setDevice] = useState<null | { user_code: string; verification_uri: string }>(null);
  const [guideUrl, setGuideUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const autoStartedRef = useRef(false);
  const redirectUri = getOAuthRedirectUri(provider, provider === "gdrive" ? clientType : undefined);
  const source = getOAuthClientSource(provider);
  const isGoogleDesktop = provider === "gdrive" && native && clientType === "desktop";

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  useEffect(() => {
    if (native && getNativeBridge()?.getCloudGuideUrl) {
      setGuideUrl(getNativeBridge()!.getCloudGuideUrl!(provider));
    }
    const onReceived = (e: Event) => {
      const d = (e as CustomEvent<{ provider: OAuthProvider; account: CloudAccount }>).detail;
      if (d?.provider === provider && d.account) {
        setClientId(d.account.clientId);
        if (d.account.clientSecret) setClientSecret(d.account.clientSecret);
        setLabel(d.account.label);
        onClose();
      }
    };
    window.addEventListener("omnivault-clientid-received", onReceived);
    return () => window.removeEventListener("omnivault-clientid-received", onReceived);
  }, [native, provider, onClose]);

  const addOnly = () => {
    const trimmed = clientId.trim();
    if (!trimmed) {
      setErr(`Paste your ${meta.label} OAuth Client ID first (or scan the QR on your phone).`);
      return;
    }
    const acct = upsertCloudAccount({
      id: account?.id,
      provider,
      clientId: trimmed,
      clientSecret,
      label,
      clientType: provider === "gdrive" ? clientType : undefined,
    });
    toast(`${acct.label} added — click Sign in whenever you're ready`);
    onClose();
  };

  const signIn = async () => {
    const trimmed = clientId.trim();
    if (!trimmed) {
      setErr(`Paste your ${meta.label} OAuth Client ID first.`);
      return;
    }
    if (isGoogleDesktop && !clientSecret.trim() && !(import.meta.env.VITE_GOOGLE_CLIENT_SECRET ?? "").trim()) {
      setErr("Google Desktop app sign-in needs your Client Secret (shown right below Client ID in Google Cloud Console). Paste it below, or switch Client Type to Web App.");
      return;
    }
    setErr("");
    const acct = upsertCloudAccount({
      id: account?.id,
      provider,
      clientId: trimmed,
      clientSecret,
      label,
      clientType: provider === "gdrive" ? clientType : undefined,
    });
    setBusy(true);
    try {
      if (provider === "onedrive" && native) {
        abortRef.current?.abort();
        const ac = new AbortController();
        abortRef.current = ac;
        const dc = await startOneDriveDeviceLogin(acct.clientId);
        setDevice({ user_code: dc.user_code, verification_uri: dc.verification_uri });
        setBusy(false);
        try {
          await pollOneDriveDeviceLogin(acct.clientId, dc.device_code, dc.interval, ac.signal, acct.id);
          const fresh = getAccount(acct.id) ?? acct;
          const mountId = ensureCloudMount({
            cloudProvider: "onedrive",
            cloudId: fresh.id,
            name: `OneDrive · ${fresh.email || fresh.label}`,
            rootPath: "root",
          });
          toast(`${fresh.email || fresh.label} connected!`);
          window.dispatchEvent(new CustomEvent("omnivault-oauth-done", { detail: { provider: "onedrive", accountId: fresh.id, mountId } }));
          onClose();
        } catch (pollErr) {
          if (!ac.signal.aborted) {
            setErr(pollErr instanceof Error ? pollErr.message : String(pollErr));
          }
        }
        return;
      }
      const res = await openAccountOAuth(acct);
      setLaunchState(res);
      if (res.mode === "popup" && res.blocked) {
        setErr("Browser blocked the popup window. Allow popups for this site and click Sign in again.");
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyUri = () => {
    void navigator.clipboard?.writeText(redirectUri).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  const editWithRemote = async (fieldTitle: string, currentVal: string, hint: string, setter: (v: string) => void) => {
    const val = await promptNativeText(fieldTitle, currentVal, hint);
    if (val !== null) setter(val.trim());
  };

  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return;
    if (!clientId.trim()) return;
    autoStartedRef.current = true;
    void signIn();
  }, [autoStart]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Modal
      title={`${account ? "Edit / Sign in:" : "Add"} ${account ? account.label : meta.label}`}
      sub={provider === "onedrive" && native ? "Scan QR on your phone — zero remote typing" : "Multi-account OAuth 2.0 — zero hardcoded secrets"}
      onClose={() => { abortRef.current?.abort(); onClose(); }}
      width={620}
      footer={
        <>
          <Btn onClick={() => { abortRef.current?.abort(); onClose(); }}>Close</Btn>
          <Btn onClick={addOnly} disabled={!clientId.trim()}>
            <Plus size={14} /> {account ? "Save Account" : "Add Account"}
          </Btn>
          <Btn kind="solid" disabled={!clientId.trim() || busy} onClick={() => void signIn()}>
            <ExternalLink size={14} /> {busy ? "Starting…" : account ? `Sign in ${meta.shortLabel}` : `Add & Sign In`}
          </Btn>
        </>
      }
    >
      <div className="space-y-3 text-[0.88rem]">
        {guideUrl ? (
          <div className="flex items-center gap-4 rounded-xl border border-accent/35 bg-accent/10 p-3.5">
            <div className="shrink-0 rounded-xl bg-white p-2">
              <QR value={guideUrl} size={126} />
            </div>
            <div className="space-y-1 text-[0.84rem] text-ink2">
              <div className="font-bold text-accent">Scan with Phone — Send Client ID Without Typing!</div>
              <div>1. Scan QR → tap <b>Copy Prompt for Sign In</b></div>
              <div>2. Open <b>ChatGPT</b> or <b>Gemini</b> and paste it</div>
              <div>3. Follow the simple step-by-step guide</div>
              <div>4. Paste Nickname + Client ID{provider === "gdrive" ? (isGoogleDesktop ? " (+ Client Secret)" : " (+ optional Secret)") : ""} on your phone to send straight to this TV</div>
              <div className="mono pt-0.5 text-[0.74rem] text-muted">{guideUrl}</div>
            </div>
          </div>
        ) : (
          <div className="rounded-xl bg-fill/50 px-3.5 py-2.5 text-ink2">
            <div>{meta.setupHint}</div>
            <div className="mt-1.5 text-[0.8rem] text-muted">
              Env variable option: <span className="mono text-ink">{meta.envKey}</span> (source: <span className="mono text-ink">{source}</span>).
            </div>
          </div>
        )}

        {provider === "gdrive" && native && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-fill/40 px-3 py-2">
            <span className="text-[0.8rem] text-muted">Google Cloud OAuth Client Type</span>
            <Seg
              value={clientType}
              options={[
                ["desktop", "Desktop App (No URI needed)"],
                ["web", "Web App (Custom URI)"],
              ]}
              onChange={setClientType}
            />
          </div>
        )}

        {isGoogleDesktop ? (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-[0.82rem] text-emerald-200">
            <b>Desktop App mode active:</b> Google automatically allows <span className="mono">{redirectUri}</span> — you do <b>not</b> need to configure any Authorized Redirect URI in Google Cloud Console!
          </div>
        ) : (
          <div>
            <span className="mb-1 block text-[0.8rem] text-muted">Authorized Redirect URI (paste exact URL into your OAuth app — NO query string)</span>
            <div className="flex items-center gap-2">
              <input className="input mono min-w-0 flex-1 text-[0.8rem]" dir="ltr" readOnly value={redirectUri} />
              <Btn sm onClick={copyUri}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}</Btn>
            </div>
          </div>
        )}

        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">Account Name (optional — e.g. Personal, Movies, Work)</span>
          <div className="flex items-center gap-2">
            <input
              className="input min-w-0 flex-1"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              onKeyDown={(e) => {
                if (native && e.key === "Enter") {
                  e.preventDefault();
                  void editWithRemote("Account Name", label, `${meta.label} Personal`, setLabel);
                }
              }}
              placeholder={`${meta.label} Personal`}
            />
            {native && (
              <Btn sm onClick={() => void editWithRemote("Account Name", label, `${meta.label} Personal`, setLabel)}>
                <PencilLine size={13} /> Edit
              </Btn>
            )}
          </div>
        </label>

        <label className="block">
          <span className="mb-1 block text-[0.8rem] text-muted">{meta.label} OAuth Client ID</span>
          <div className="flex items-center gap-2">
            <input
              className="input mono min-w-0 flex-1"
              dir="ltr"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              onKeyDown={(e) => {
                if (native && e.key === "Enter") {
                  e.preventDefault();
                  void editWithRemote(`${meta.label} Client ID`, clientId, "Paste or type Client ID", setClientId);
                }
              }}
              placeholder="Paste Client ID (or send from phone via QR above)"
            />
            {native && (
              <Btn sm onClick={() => void editWithRemote(`${meta.label} Client ID`, clientId, "Paste or type Client ID", setClientId)}>
                <PencilLine size={13} /> Edit
              </Btn>
            )}
          </div>
        </label>

        {provider === "gdrive" && (
          <label className="block">
            <span className="mb-1 block text-[0.8rem] text-muted">
              {isGoogleDesktop
                ? "Google Client Secret (required for Desktop App — starts with GOCSPX-)"
                : "Google Client Secret (optional for Web App)"}
            </span>
            <div className="flex items-center gap-2">
              <input
                className="input mono min-w-0 flex-1"
                dir="ltr"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                onKeyDown={(e) => {
                  if (native && e.key === "Enter") {
                    e.preventDefault();
                    void editWithRemote("Google Client Secret", clientSecret, "GOCSPX-...", setClientSecret);
                  }
                }}
                placeholder={
                  isGoogleDesktop
                    ? "Paste Client Secret from Google Cloud Console (GOCSPX-...)"
                    : "Leave blank for instant sign-in, or paste Client Secret for permanent auto-refresh"
                }
              />
              {native && (
                <Btn sm onClick={() => void editWithRemote("Google Client Secret", clientSecret, "GOCSPX-...", setClientSecret)}>
                  <PencilLine size={13} /> Edit
                </Btn>
              )}
            </div>
          </label>
        )}

        {device && (
          <div className="flex items-center gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
            <QR value={device.verification_uri} size={120} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-emerald-300">Scan QR on your phone & enter code:</div>
              <div className="mono my-1.5 text-[1.9rem] font-bold tracking-[0.18em] text-ink">{device.user_code}</div>
              <div className="text-[0.82rem] text-ink2">
                Or visit <span className="mono text-ink">{device.verification_uri}</span> — waiting for approval…
              </div>
            </div>
          </div>
        )}

        {launchState && launchState.mode === "popup" && !launchState.blocked && (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-emerald-200">
            <RefreshCw size={15} className="shrink-0 animate-spin" />
            <span>Waiting for sign-in inside the centered popup window… It will close automatically when approved.</span>
          </div>
        )}

        {launchState && launchState.mode === "native" && (
          <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-3 text-[0.84rem] text-ink2">
            <RefreshCw size={16} className="shrink-0 animate-spin text-emerald-300" />
            <div>
              <div className="font-semibold text-emerald-300">Loopback Sign-In Bridge Active (127.0.0.1:{getActiveLoopbackPort()})</div>
              <div className="mt-0.5">
                Opened securely outside the WebView to avoid Google’s <span className="mono">disallowed_useragent</span> block. Complete sign-in in the browser window on your TV — OmniVault will return automatically.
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
  const [modal, setModal] = useState<null | { provider: OAuthProvider; account?: CloudAccount; autoStart?: boolean }>(null);
  const [busyProvider, setBusyProvider] = useState<OAuthProvider | null>(null);
  const [openProviders, setOpenProviders] = useState<Record<OAuthProvider, boolean>>({
    gdrive: true,
    onedrive: true,
    dropbox: true,
  });
  const [openAccountId, setOpenAccountId] = useState<string | null>(null);
  const [previewEntries, setPreviewEntries] = useState<Record<string, CloudEntry[]>>({});
  const [loadingAcct, setLoadingAcct] = useState<string | null>(null);

  useEffect(() => {
    const onDone = (e: Event) => {
      const d = (e as CustomEvent<{ provider: OAuthProvider; accountId: string }>).detail;
      setModal(null);
      if (d?.provider) setOpenProviders((p) => ({ ...p, [d.provider]: true }));
      if (d?.accountId) setOpenAccountId(d.accountId);
    };
    const onAdded = (e: Event) => {
      const d = (e as CustomEvent<{ provider: OAuthProvider; account: CloudAccount }>).detail;
      if (d?.provider) setOpenProviders((p) => ({ ...p, [d.provider]: true }));
      if (d?.account?.id) setOpenAccountId(d.account.id);
    };
    window.addEventListener("omnivault-oauth-done", onDone);
    window.addEventListener("omnivault-clientid-received", onAdded);
    return () => {
      window.removeEventListener("omnivault-oauth-done", onDone);
      window.removeEventListener("omnivault-clientid-received", onAdded);
    };
  }, []);

  const toggleExpandAccount = async (acct: CloudAccount) => {
    if (openAccountId === acct.id) {
      setOpenAccountId(null);
      return;
    }
    setOpenAccountId(acct.id);
    if (isAccountAuthed(acct) && !previewEntries[acct.id]) {
      setLoadingAcct(acct.id);
      try {
        const items = await listCloudFolder(acct.provider, acct.id, acct.provider === "dropbox" ? "" : "root");
        setPreviewEntries((prev) => ({ ...prev, [acct.id]: items.slice(0, 12) }));
      } catch (err) {
        toast(`${acct.label}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoadingAcct(null);
      }
    }
  };

  const openAccountInFiles = (acct: CloudAccount) => {
    const mountId = ensureCloudMount({
      cloudProvider: acct.provider,
      cloudId: acct.id,
      name: `${OAUTH_META[acct.provider].shortLabel} · ${acct.email || acct.label}`,
      rootPath: acct.provider === "dropbox" ? "" : "root",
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

  const deleteWebDav = (id: string, displayName: string) => {
    removeWebDav(id);
    removeCloudMount(id);
    toast(`Removed ${displayName}`);
  };

  const directSignIn = async (p: OAuthProvider, existing?: CloudAccount) => {
    const creds = getEffectiveClientCredentials(p);
    const useId = existing?.clientId.trim() || creds.clientId;
    if (!useId) {
      setModal({ provider: p, account: existing });
      return;
    }
    const useSecret = existing?.clientSecret?.trim() || creds.clientSecret;
    const acct =
      existing ??
      upsertCloudAccount({
        provider: p,
        clientId: useId,
        clientSecret: useSecret,
        label: OAUTH_META[p].label,
        clientType: p === "gdrive" ? (isNativeEnv() && useSecret ? "desktop" : "web") : undefined,
      });

    // OneDrive on TV uses QR Device Code flow inside the modal (auto-started)
    if (p === "onedrive" && isNativeEnv()) {
      setModal({ provider: p, account: acct, autoStart: true });
      return;
    }

    // Google Desktop app requires a Client Secret before launching loopback auth
    if (p === "gdrive" && isNativeEnv() && getEffectiveGoogleClientType(acct) === "desktop" && !useSecret) {
      setModal({ provider: p, account: acct });
      return;
    }
    setBusyProvider(p);
    try {
      const res = await openAccountOAuth(acct);
      if (res.mode === "popup" && res.blocked) {
        toast("Popup blocked — allow popups and try again.");
      } else {
        toast(`Opening ${OAUTH_META[p].label} sign-in…`);
      }
    } catch (e) {
      toast(`${OAUTH_META[p].label}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusyProvider(null);
    }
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
          <div className="flex items-center gap-2 text-[1.21rem] font-bold">
            <Cloud size={18} /> Cloud Drives ({cs.accounts.length})
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-auto">
          {OAUTH_PROVIDERS.map((p) => {
            const meta = OAUTH_META[p];
            const list = cs.accounts.filter((a) => a.provider === p);
            const expanded = openProviders[p];
            return (
              <div key={p} className="rounded-xl border border-line/80 bg-fill/25">
                <div className="flex items-center gap-2 px-3 py-2">
                  <button
                    className="f-row flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-1 text-start"
                    onClick={() => setOpenProviders((prev) => ({ ...prev, [p]: !prev[p] }))}
                  >
                    <span className="text-muted">{expanded ? "▾" : "▸"}</span>
                    <span className="font-semibold">{meta.label}</span>
                    <span className="rounded-full bg-fill px-2 py-0.5 text-[0.7rem] text-muted">
                      {list.length} {list.length === 1 ? "account" : "accounts"}
                    </span>
                  </button>
                  {getEffectiveClientCredentials(p).clientId ? (
                    <>
                      <Btn
                        sm
                        kind="primary"
                        disabled={busyProvider === p}
                        onClick={() => void directSignIn(p)}
                      >
                        <ExternalLink size={12} /> {busyProvider === p ? "Opening…" : `Sign in with ${meta.label.split(" ")[0]}`}
                      </Btn>
                      <Btn
                        sm
                        title="Custom Keys / Advanced OAuth Client ID"
                        aria-label={`Custom ${meta.label} keys`}
                        onClick={() => setModal({ provider: p })}
                      >
                        <Settings2 size={12} />
                      </Btn>
                    </>
                  ) : (
                    <Btn sm kind="primary" onClick={() => setModal({ provider: p })}>
                      <Plus size={12} /> Connect
                    </Btn>
                  )}
                </div>

                {expanded && (
                  <div className="space-y-1 border-t border-line/60 px-2.5 py-2">
                    {list.map((acct) => {
                      const authed = isAccountAuthed(acct);
                      const acctOpen = openAccountId === acct.id;
                      const items = previewEntries[acct.id] ?? [];
                      return (
                        <div key={acct.id} className="rounded-xl bg-canvas/50">
                          <div className="flex items-center gap-1.5 p-1">
                            <button
                              className="f-row flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start"
                              onClick={() => void toggleExpandAccount(acct)}
                            >
                              <span className={`h-2 w-2 shrink-0 rounded-full ${authed ? "bg-emerald-400" : "bg-amber-400"}`} />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[0.9rem] font-semibold">
                                  {acct.email || acct.label}
                                </span>
                                <span className="block truncate text-[0.72rem] text-muted">
                                  {authed ? "Connected · click to expand" : "Added · click Sign in to connect"}
                                </span>
                              </span>
                              <span className="text-[0.8rem] text-muted">{acctOpen ? "▾" : "▸"}</span>
                            </button>
                            {authed ? (
                              <Btn sm kind="solid" onClick={() => openAccountInFiles(acct)}>Open ›</Btn>
                            ) : (
                              <Btn sm kind="solid" onClick={() => void directSignIn(p, acct)}>Sign in</Btn>
                            )}
                          </div>

                          {acctOpen && (
                            <div className="space-y-2 border-t border-line/50 px-3 py-2 text-[0.78rem]">
                              <div className="mono truncate text-muted">
                                Client ID: {acct.clientId.slice(0, 28)}…
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {authed && <Btn sm kind="primary" onClick={() => openAccountInFiles(acct)}>Browse All Files</Btn>}
                                <Btn sm onClick={() => (authed ? setModal({ provider: p, account: acct }) : void directSignIn(p, acct))}>
                                  {authed ? "Edit / Re-sign in" : "Sign in"}
                                </Btn>
                                {authed && (
                                  <Btn sm onClick={() => { signOutAccount(acct.id); removeCloudMount(acct.id); toast(`Signed out ${acct.label}`); }}>
                                    <LogOut size={12} /> Sign out
                                  </Btn>
                                )}
                                <Btn sm onClick={() => { removeCloudAccount(acct.id); removeCloudMount(acct.id); toast(`Removed ${acct.label}`); }}>
                                  <Trash2 size={12} /> Remove
                                </Btn>
                              </div>
                              {authed && (
                                <div className="rounded-lg bg-fill/35 p-2">
                                  {loadingAcct === acct.id ? (
                                    <div className="text-muted">Loading root folders…</div>
                                  ) : items.length ? (
                                    <div className="grid grid-cols-2 gap-1">
                                      {items.map((it) => (
                                        <button
                                          key={it.path}
                                          className="f-row truncate rounded px-2 py-1 text-start text-ink2"
                                          onClick={() => openAccountInFiles(acct)}
                                        >
                                          {it.dir ? "📁 " : "📄 "}
                                          {it.name}
                                        </button>
                                      ))}
                                    </div>
                                  ) : (
                                    <div className="text-muted">Drive is empty (or tap Browse All Files).</div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {!list.length && (
                      <div className="px-2 py-1.5 text-[0.78rem] text-muted">
                        No {meta.label} accounts added yet — click <b>+ Add</b>.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {webdavOpen && <WebDavModal onClose={() => setWebdavOpen(false)} />}
      {modal && <OAuthModal provider={modal.provider} account={modal.account} autoStart={modal.autoStart} onClose={() => setModal(null)} />}
    </div>
  );
}

const ftpState = createStore({
  running: false,
  url: "",
  port: 2121,
  username: "tv",
  password: "",
  anonymous: true,
  clients: 0,
  logs: [] as string[],
});

function FtpServerPanel() {
  const s = ftpState.use();
  const [copied, setCopied] = useState(false);
  const bridge = getNativeBridge();
  const hasRealFtp = Boolean(bridge?.startFtpServer);
  const displayUrl = s.url || `ftp://${getLanIp()}:${s.port}`;

  useEffect(() => {
    const sync = () => {
      try {
        const raw = bridge?.getFtpStatus?.();
        if (!raw) return;
        const st = JSON.parse(raw) as { running?: boolean; port?: number; clients?: number; url?: string };
        ftpState.set({
          running: Boolean(st.running),
          port: st.port || ftpState.get().port,
          clients: st.clients || 0,
          url: st.url || "",
        });
      } catch {
        /* ignore */
      }
    };
    sync();
    window.__onFtpEvent = (message: string) => {
      ftpState.set((st) => ({ logs: [message, ...st.logs].slice(0, 12) }));
      sync();
    };
    const timer = window.setInterval(() => { if (ftpState.get().running) sync(); }, 3000);
    return () => {
      window.clearInterval(timer);
      delete window.__onFtpEvent;
    };
  }, [bridge]);

  const toggle = (on: boolean) => {
    if (on) {
      if (hasRealFtp) {
        const url = bridge!.startFtpServer!(s.port, s.username, s.password, s.anonymous);
        if (!url) {
          toast("Failed to start FTP server");
          return;
        }
        ftpState.set({ running: true, url, logs: [`Started ${url}`, ...s.logs].slice(0, 12) });
        toast(`FTP server live at ${url}`);
      } else {
        const url = `ftp://127.0.0.1:${s.port}`;
        ftpState.set({ running: true, url, logs: [`Preview started ${url} (real FTP runs on APK)`, ...s.logs].slice(0, 12) });
        toast("FTP preview mode (real server runs inside APK)");
      }
    } else {
      bridge?.stopFtpServer?.();
      ftpState.set({ running: false, url: "", clients: 0, logs: ["FTP server stopped", ...s.logs].slice(0, 12) });
      toast("FTP server stopped");
    }
  };

  const copyUrl = () => {
    void navigator.clipboard?.writeText(displayUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.1fr] gap-5">
      <div className="card flex flex-col p-6">
        <Toggle
          label="Embedded FTP server"
          desc={hasRealFtp ? "Passive FTP over Wi-Fi (read/write /storage/emulated/0)" : "Laptop preview — real FTP server runs inside the APK"}
          on={s.running}
          onChange={toggle}
        />
        {s.running ? (
          <div className="mt-4 flex flex-1 items-center gap-5">
            <QR value={displayUrl} size={136} />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[0.75rem] font-semibold text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" /> Live FTP Server · {s.clients} connected
              </div>
              <Ltr className="mono block break-all text-[1.2rem] font-bold text-ink">{displayUrl}</Ltr>
              <div className="text-[0.84rem] text-ink2">
                {s.anonymous ? "Anonymous login enabled (or user " : "User "}
                <span className="mono text-ink">{s.username}</span>
                {s.anonymous ? ")" : ` · Password ${s.password ? "required" : "empty"}`}
              </div>
              <div className="flex gap-2 pt-1">
                <Btn sm onClick={copyUrl}>{copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy URL"}</Btn>
                <Btn sm onClick={() => go("Files", { dir: "internal" })}><FolderOpen size={12} /> Open Storage</Btn>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-[0.94rem] text-muted">
            <Server size={30} className="opacity-50" />
            <div>FTP server is off. Connect from FileZilla, Solid Explorer, Windows Explorer, or macOS Finder once started.</div>
          </div>
        )}
      </div>

      <div className="card flex min-h-0 flex-col gap-3 p-5">
        <div className="text-[1.15rem] font-bold">FTP Settings & Activity</div>
        <div className="grid grid-cols-2 gap-3 text-[0.86rem]">
          <label className="block">
            <span className="mb-1 block text-[0.78rem] text-muted">Port</span>
            <input
              className="input mono w-full"
              dir="ltr"
              type="number"
              disabled={s.running}
              value={s.port}
              onChange={(e) => ftpState.set({ port: Math.max(1024, Math.min(65520, Number(e.target.value) || 2121)) })}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[0.78rem] text-muted">Username</span>
            <input
              className="input mono w-full"
              dir="ltr"
              disabled={s.running}
              value={s.username}
              onChange={(e) => ftpState.set({ username: e.target.value })}
            />
          </label>
        </div>
        <label className="block text-[0.86rem]">
          <span className="mb-1 block text-[0.78rem] text-muted">Password (leave blank for no password)</span>
          <input
            className="input mono w-full"
            dir="ltr"
            type="password"
            disabled={s.running}
            value={s.password}
            onChange={(e) => ftpState.set({ password: e.target.value })}
            placeholder="Optional password"
          />
        </label>
        <Toggle
          label="Allow anonymous login"
          desc="Lets FileZilla / Windows Explorer connect without typing credentials"
          on={s.anonymous}
          onChange={(v) => !s.running && ftpState.set({ anonymous: v })}
        />
        <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-line bg-black/25 p-3">
          <div className="mb-1.5 text-[0.74rem] font-semibold uppercase tracking-wider text-muted">Activity Log</div>
          {s.logs.length ? (
            s.logs.map((l, i) => <div key={i} className="mono text-[0.78rem] text-ink2">• {l}</div>)
          ) : (
            <div className="text-[0.82rem] text-muted">No FTP events yet.</div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Transfer() {
  const s = xfer.use();
  const ftp = ftpState.use();
  const { params, nonce } = ui.use();
  const [view, setView] = useState<"hub" | "web" | "ftp" | "lan">((params.view as "lan") ?? "web");
  useEffect(() => {
    if (params.view) setView(params.view as "lan");
  }, [nonce]);
  const native = isNativeEnv();
  const tile = "f-card card flex min-h-0 flex-col justify-between p-5 text-start";
  return (
    <div className="flex h-full flex-col gap-4 pt-5">
      <Seg value={view} options={[["web", "Web Connect"], ["ftp", "FTP Server"], ["lan", "LAN & Cloud"], ["hub", "Overview"]]} onChange={setView} />
      {view === "hub" && (
        <div className="grid min-h-0 flex-1 grid-cols-3 gap-5">
          <button data-autofocus className={tile} onClick={() => setView("web")}>
            <div className="flex items-center gap-3 text-[1.45rem] font-bold"><Globe size={24} className="text-accent" /> Web Connect</div>
            <div className="mt-2 space-y-2 text-[0.95rem] text-ink2">
              <div>Upload photos, videos, PDFs & APKs (up to 2 GB) straight from your phone or laptop browser to <span className="mono">/sdcard/Download</span>.</div>
              <div className="flex items-center gap-2 text-[0.86rem] text-muted">
                <Wifi size={14} /> {s.server ? `Live at ${s.serverUrl || `http://${getLanIp()}:8088`} · PIN ${s.pin}` : native ? `LAN IP ${getLanIp()} · Port 8088` : "Laptop browser preview"}
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2 text-[0.9rem] font-semibold text-accent">
              <ShieldCheck size={15} /> PIN-protected local HTTP server ›
            </div>
          </button>
          <button className={tile} onClick={() => setView("ftp")}>
            <div className="flex items-center gap-3 text-[1.45rem] font-bold"><Server size={24} className="text-accent" /> FTP Server</div>
            <div className="mt-2 space-y-2 text-[0.95rem] text-ink2">
              <div>Browse, copy, rename, and transfer entire folders over Wi-Fi using FileZilla, Finder, or Windows Explorer.</div>
              <div className="flex items-center gap-2 text-[0.86rem] text-muted">
                <Wifi size={14} /> {ftp.running ? `Live at ${ftp.url || `ftp://${getLanIp()}:${ftp.port}`}` : `Port ${ftp.port} · Passive FTP`}
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2 text-[0.9rem] font-semibold text-accent">
              <Server size={15} /> Manage FTP server ›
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
      {view === "ftp" && <FtpServerPanel />}
      {view === "lan" && <LanCloud />}
    </div>
  );
}
