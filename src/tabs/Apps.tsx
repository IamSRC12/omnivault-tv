import { useEffect, useState } from "react";
import { Archive, Check, FileSearch, PackagePlus, Power, Share2, Trash2 } from "lucide-react";
import { ActionMenu, Btn, Ltr, Modal, QR, Seg, Toggle } from "@/components/ui";
import { overlayOpen, useRemote } from "@/lib/dpad";
import { getDeviceIp, getNativeInstalledAppsAsync, isNativeRuntime, nativeBackupApk, nativeInstallApk, nativeOpenApp, nativeUninstallApp } from "@/lib/native";
import { createStore, toast, ui } from "@/lib/store";
import { theme } from "@/lib/theme";
import { add, children, destroy, get, loadNativeDirAsync, uniqueName, vfsStore } from "@/lib/vfs";
import { fmtSize, sha256hex, synthBytes } from "@/lib/util";

export interface AppInfo { pkg: string; name: string; ver: string; size: number; system?: boolean; sideload?: boolean; disabled?: boolean; perms: string[] }
const P = (...x: string[]) => x.map((p) => `android.permission.${p}`);

export const apps = createStore<{ list: AppInfo[]; loaded: boolean }>({
  list: [],
  loaded: false,
});

export function refreshInstalledApps() {
  if (!isNativeRuntime()) return;
  void getNativeInstalledAppsAsync().then((raw) => {
    const list = [...raw].sort((a, b) => b.size - a.size);
    apps.set({ list, loaded: true });
  });
}

export const installer = createStore<{ pkg: null | { name: string; size: number; fileId?: string } }>({ pkg: null });
export const installApk = (name: string, size: number, fileId?: string) => installer.set({ pkg: { name, size, fileId } });

const idOf = (name: string) => name.replace(/\.(apk|apks|xapk)$/i, "").replace(/[^a-z0-9]+/gi, "").toLowerCase() || "app";
const signer = (s: string) => sha256hex(synthBytes(s, "sig", 512)).toUpperCase().match(/../g)!.join(":");

export function ApkInspector({ name, size, app }: { name: string; size: number; app?: AppInfo }) {
  const [tab, setTab] = useState<"Manifest" | "Permissions" | "Activities" | "Signature" | "Entries">("Manifest");
  const pkg = app?.pkg ?? `com.sideload.${idOf(name)}`;
  const perms = app?.perms ?? P("INTERNET", "ACCESS_NETWORK_STATE", "WAKE_LOCK", "FOREGROUND_SERVICE");
  const manifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${pkg}" android:versionName="${app?.ver ?? "2.4.1"}">
  <uses-sdk android:minSdkVersion="25" android:targetSdkVersion="34"/>
  <uses-feature android:name="android.software.leanback" android:required="true"/>
${perms.map((p) => `  <uses-permission android:name="${p}"/>`).join("\n")}
  <application android:label="${app?.name ?? idOf(name)}">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <category android:name="android.intent.category.LEANBACK_LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;
  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <Seg value={tab} options={["Manifest", "Permissions", "Activities", "Signature", "Entries"] as const} onChange={setTab} />
      <div className="mono min-h-48 flex-1 overflow-auto rounded-xl border border-line p-3 text-[0.86rem] leading-5" dir="ltr">
        {tab === "Manifest" && <pre className="whitespace-pre-wrap">{manifest}</pre>}
        {tab === "Permissions" && perms.map((p) => <div key={p}>{p}</div>)}
        {tab === "Activities" && [".MainActivity · exported=true", ".PlayerActivity · exported=false", ".DeepLinkActivity · exported=true"].map((a) => <div key={a}>{pkg}{a}</div>)}
        {tab === "Signature" && ["v1 (JAR)", "v2 (APK Signature Scheme)", "v3 (key rotation)"].map((v) => (
          <div key={v} className="mb-2"><span className="text-accent">✓ {v}</span><div className="break-all">SHA-256 {signer(pkg)}</div></div>
        ))}
        {tab === "Entries" && ["AndroidManifest.xml", "classes.dex", "classes2.dex", "resources.arsc", "lib/arm64-v8a/libcore.so", "lib/armeabi-v7a/libcore.so", "res/", "META-INF/CERT.RSA"].map((e) => <div key={e}>{e}</div>)}
      </div>
      <div className="mono text-[0.79rem] text-muted">{fmtSize(size)} · APK parsed as ZIP (sample metadata in prototype)</div>
    </div>
  );
}

export function InstallerHost() {
  const { pkg } = installer.use();
  return pkg ? <InstallFlow key={pkg.name} /> : null;
}

function InstallFlow() {
  const { pkg } = installer.use();
  const { name, size, fileId } = pkg!;
  const split = /\.(apks|xapk)$/i.test(name);
  const steps = ["Verify v2/v3 signature", "Open PackageInstaller session", ...(split ? ["Write base.apk", "Write split_config.arm64_v8a.apk", "Write split_config.xhdpi.apk", "Copy OBB expansion"] : ["Write base.apk"]), "Commit session (atomic)"];
  const [step, setStep] = useState(-1);
  const done = step >= steps.length;
  const close = () => installer.set({ pkg: null });
  useEffect(() => {
    if (step < 0 || done) return;
    const t = setTimeout(() => {
      if (step === steps.length - 1) {
        const id = `com.sideload.${idOf(name)}`;
        apps.set((s) => ({ list: [...s.list.filter((a) => a.pkg !== id), { pkg: id, name: name.replace(/[_-]|\.\w+$/g, " ").trim(), ver: "2.4.1", size: size * 1.6, sideload: true, perms: P("INTERNET", "WAKE_LOCK") }] }));
      }
      setStep(step + 1);
    }, 550);
    return () => clearTimeout(t);
  }, [step]);
  return (
    <Modal title={done ? "Installed" : `Install ${name}`} sub={split ? "Atomic split install · all-or-nothing" : "Single APK"} onClose={() => { if (step >= 0 && !done) toast("Session abandoned — nothing was partially installed"); close(); }} width={540}>
      <div className="space-y-1.5">
        {steps.map((s, i) => (
          <div key={s} className={`flex items-center gap-2.5 text-[0.96rem] ${i > step ? "text-muted" : ""}`}>
            <span className={`flex h-4 w-4 items-center justify-center rounded-full ${i < step ? "bg-accent text-black" : i === step ? "animate-pulse bg-ink" : "bg-fill"}`}>{i < step && <Check size={11} strokeWidth={4} />}</span>
            {s}
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {step < 0 && <Btn data-autofocus kind="primary" onClick={() => setStep(0)}><PackagePlus size={15} /> Install APK</Btn>}
        {done && (
          <div className="w-full rounded-xl border border-line p-3">
            <div className="mb-2 text-[1rem] font-bold">Delete installer file to save TV storage? <span className="mono text-accent">{fmtSize(size)}</span></div>
            <div className="flex gap-2">
              <Btn autoFocus kind="solid" onClick={() => { if (fileId && get(fileId)) destroy(fileId); toast("Installer deleted"); close(); }}>Delete installer</Btn>
              <Btn onClick={close}>Keep file</Btn>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export default function Apps() {
  const { list } = apps.use();
  const { units } = theme.use();
  vfsStore.use();
  const { params, nonce, tab } = ui.use();
  const isActive = tab === "Apps";
  const [kind, setKind] = useState<"user" | "system" | "files">("user");
  const [sel, setSel] = useState<string[]>([]);
  const [focus, setFocus] = useState("");
  const [inspect, setInspect] = useState<AppInfo | null>(null);
  const [share, setShare] = useState<AppInfo | null>(null);
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [menuApp, setMenuApp] = useState<AppInfo | null>(null);
  const devIp = isNativeRuntime() ? getDeviceIp() || "127.0.0.1" : "127.0.0.1";
  useEffect(() => {
    if (isActive && isNativeRuntime() && !apps.get().loaded) {
      refreshInstalledApps();
      void loadNativeDirAsync("downloads");
    }
  }, [isActive]);
  useEffect(() => {
    if (params.view === "files") setKind("files");
  }, [nonce]);
  const shown = isActive ? list.filter((a) => (kind === "system" ? a.system : !a.system)) : [];
  const current = shown.find((a) => a.pkg === focus) ?? shown[0];
  useRemote(
    "menu",
    () => {
      if (!overlayOpen() && kind !== "files" && current) setMenuApp(current);
    },
    isActive,
  );
  if (!isActive) return null;
  const targets = sel.length ? list.filter((a) => sel.includes(a.pkg)) : current ? [current] : [];
  const installers = children("downloads").filter((f) => /\.(apk|apks|xapk)$/i.test(f.name));
  const backup = () => {
    if (isNativeRuntime()) {
      let ok = 0;
      targets.forEach((a) => {
        if (nativeBackupApk(a.pkg)) ok++;
      });
      void loadNativeDirAsync("downloads");
      toast(`Backed up ${ok} APK${ok === 1 ? "" : "s"} to /sdcard/Download`);
    } else {
      targets.forEach((a) => add("downloads", { name: uniqueName("downloads", `${a.name.replace(/\s+/g, "_")}_${a.ver}.apk`), size: a.size }));
      toast(`Backed up ${targets.length} APK${targets.length > 1 ? "s" : ""} to Download`);
    }
    setSel([]);
  };
  const launchApkInstall = (f: ReturnType<typeof get>) => {
    if (!f) return;
    if (isNativeRuntime() && f.realPath) {
      nativeInstallApk(f.realPath);
      return;
    }
    installApk(f.name, f.size, f.id);
  };
  return (
    <div className="flex h-full flex-col gap-4 pt-5">
      <div className="flex items-center gap-3">
        <Seg value={kind} options={[["user", `User Apps · ${list.filter((a) => !a.system).length}`], ["system", `System Apps · ${list.filter((a) => a.system).length}`], ["files", `Installers · ${installers.length}`]]} onChange={(v) => { setKind(v); setSel([]); }} />
        <span className="flex-1" />
        <span className="text-[0.86rem] text-muted">Drop .apk / .apks / .xapk onto the screen to sideload</span>
      </div>
      {kind === "files" ? (
        <div className="card min-h-0 flex-1 space-y-1 overflow-auto p-2">
          {installers.map((f, i) => (
            <div key={f.id} className="flex items-center gap-2">
              <button data-autofocus={i === 0 || undefined} className="f-row flex flex-1 items-center gap-3 rounded-xl px-4 py-3 text-start" onClick={() => launchApkInstall(f)}>
                <PackagePlus size={20} />
                <Ltr className="flex-1 font-semibold">{f.name}</Ltr>
                <span className="text-[0.86rem] text-muted uppercase">{/s$|xapk$/.test(f.name) ? "split bundle" : "apk"}</span>
                <span className="mono text-[0.89rem]">{fmtSize(f.size, units)}</span>
              </button>
              <Btn kind="primary" sm onClick={() => launchApkInstall(f)}>Install APK</Btn>
            </div>
          ))}
          {!installers.length && <div className="p-8 text-center text-muted">No installer files in Download. Download an APK or send one from your phone via Web Connect.</div>}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[1.45fr_1fr] gap-5">
          <div className="card space-y-0.5 overflow-auto p-2">
            {shown.map((a, i) => (
              <div key={a.pkg} className="flex items-center gap-1">
                <button aria-label={`Select ${a.name}`} role="checkbox" aria-checked={sel.includes(a.pkg)} className={`f-row flex h-9 w-9 items-center justify-center rounded-lg ${sel.includes(a.pkg) ? "bg-accent text-black" : "bg-fill"}`} onClick={() => setSel(sel.includes(a.pkg) ? sel.filter((x) => x !== a.pkg) : [...sel, a.pkg])}>
                  {sel.includes(a.pkg) ? <Check size={15} /> : <span className="text-[0.93rem] font-bold">{a.name[0].toUpperCase()}</span>}
                </button>
                <button data-autofocus={i === 0 || undefined} onFocus={() => setFocus(a.pkg)} onClick={() => setInspect(a)} className={`f-row flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-start ${current?.pkg === a.pkg ? "bg-fill" : ""}`}>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-[1.04rem] font-semibold">
                      {a.name}
                      {a.sideload && <span className="rounded-full border border-accent/60 px-1.5 text-[0.68rem] text-accent">Sideloaded</span>}
                      {a.disabled && <span className="rounded-full bg-fill px-1.5 text-[0.68rem]">Disabled</span>}
                    </span>
                    <Ltr className="mono block truncate text-[0.79rem] text-muted">{a.pkg}</Ltr>
                  </span>
                  <span className="mono text-[0.82rem] text-ink2">v{a.ver}</span>
                  <span className="mono w-16 text-end text-[0.86rem]">{fmtSize(a.size, units)}</span>
                </button>
              </div>
            ))}
          </div>
          {current && (
            <div className="card flex min-h-0 flex-col p-5">
              <div className="text-[1.57rem] font-bold">{sel.length > 1 ? `${sel.length} apps selected` : current.name}</div>
              <Ltr className="mono text-[0.86rem] text-muted">{current.pkg}</Ltr>
              <div className="mt-3 min-h-0 flex-1 overflow-auto">
                <div className="mb-1 text-[0.86rem] text-ink2">Permissions ({current.perms.length})</div>
                {current.perms.map((p) => <div key={p} className="mono truncate text-[0.82rem] leading-5" dir="ltr">{p.replace("android.permission.", "")}</div>)}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Btn onClick={() => { if (isNativeRuntime() && nativeOpenApp(current.pkg)) toast(`Opening ${current.name}`); else setInspect(current); }}><FileSearch size={14} /> {isNativeRuntime() ? "Open App" : "Inspect APK"}</Btn>
                <Btn onClick={backup}><Archive size={14} /> Backup APK</Btn>
                <Btn onClick={() => setShare(current)}><Share2 size={14} /> Share to Phone</Btn>
                {kind === "user" ? (
                  <Btn onClick={() => setConfirm(targets.map((a) => a.pkg))}><Trash2 size={14} /> Uninstall</Btn>
                ) : (
                  <Btn onClick={() => { apps.set((s) => ({ list: s.list.map((a) => (a.pkg === current.pkg ? { ...a, disabled: !a.disabled } : a)) })); toast(`${current.name} ${current.disabled ? "enabled" : "disabled"}`); }}><Power size={14} /> {current.disabled ? "Enable" : "Disable"}</Btn>
                )}
              </div>
            </div>
          )}
        </div>
      )}
      {inspect && (
        <Modal title={inspect.name} sub={<Ltr>{inspect.pkg}</Ltr>} onClose={() => setInspect(null)} width={820}>
          <div className="h-[27rem]"><ApkInspector name={inspect.name} size={inspect.size} app={inspect} /></div>
        </Modal>
      )}
      {menuApp && (
        <ActionMenu
          title={menuApp.name}
          onClose={() => setMenuApp(null)}
          items={[
            { label: isNativeRuntime() ? "Open App" : "Inspect APK", icon: <FileSearch size={16} />, run: () => { if (isNativeRuntime() && nativeOpenApp(menuApp.pkg)) toast(`Opening ${menuApp.name}`); else setInspect(menuApp); } },
            {
              label: "Backup APK",
              icon: <Archive size={16} />,
              run: () => {
                if (isNativeRuntime()) {
                  const saved = nativeBackupApk(menuApp.pkg);
                  void loadNativeDirAsync("downloads");
                  toast(saved ? `Backed up ${menuApp.name} to /sdcard/Download` : `Could not back up ${menuApp.name}`);
                } else {
                  add("downloads", { name: uniqueName("downloads", `${menuApp.name.replace(/\s+/g, "_")}_${menuApp.ver}.apk`), size: menuApp.size });
                  toast(`Backed up ${menuApp.name} APK to Download`);
                }
              },
            },
            { label: "Share to Phone", icon: <Share2 size={16} />, run: () => setShare(menuApp) },
            menuApp.system
              ? {
                  label: menuApp.disabled ? "Enable" : "Disable",
                  icon: <Power size={16} />,
                  run: () => {
                    apps.set((s) => ({ list: s.list.map((a) => (a.pkg === menuApp.pkg ? { ...a, disabled: !a.disabled } : a)) }));
                    toast(`${menuApp.name} ${menuApp.disabled ? "enabled" : "disabled"} (system dialog simulated)`);
                  },
                }
              : { label: "Uninstall", icon: <Trash2 size={16} />, run: () => setConfirm([menuApp.pkg]) },
          ]}
        />
      )}
      {share && (
        <Modal title={`Share ${share.name}`} onClose={() => setShare(null)} width={380}>
          <div className="flex flex-col items-center gap-3">
            <QR value={`http://${devIp}:8088/apk/${share.pkg}`} size={190} />
            <Ltr className="mono text-[0.86rem]">http://{devIp}:8088/apk/{share.pkg}</Ltr>
            <Toggle label="Require Web Connect PIN" on onChange={() => toast("Start Web Connect in Transfer tab to serve over LAN")} />
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal title={`Uninstall ${confirm.length} app${confirm.length > 1 ? "s" : ""}?`} onClose={() => setConfirm(null)} width={440} footer={<><Btn data-autofocus onClick={() => setConfirm(null)}>Cancel</Btn><Btn kind="solid" onClick={() => { if (isNativeRuntime()) { confirm.forEach((p) => nativeUninstallApp(p)); setTimeout(refreshInstalledApps, 2000); } else { apps.set((s) => ({ list: s.list.filter((a) => !confirm.includes(a.pkg)) })); } setConfirm(null); setSel([]); toast(isNativeRuntime() ? "System uninstall dialog opened" : "Uninstalled"); }}>Uninstall</Btn></>}>
          {list.filter((a) => confirm.includes(a.pkg)).map((a) => <div key={a.pkg}>{a.name}</div>)}
        </Modal>
      )}
    </div>
  );
}
