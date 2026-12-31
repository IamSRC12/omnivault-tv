/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APK?: string;
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_GOOGLE_CLIENT_SECRET?: string;
  readonly VITE_ONEDRIVE_CLIENT_ID?: string;
  readonly VITE_DROPBOX_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  __OMNIVAULT_NATIVE__?: boolean;
  __onNativeUpload?: (name: string, size: number, path?: string) => void;
  __onFtpEvent?: (message: string) => void;
  __onNativeFsChanged?: (action: string, path: string) => void;
  __onNativeOAuth?: (provider: string, accountId: string, accessToken: string, code?: string) => void;
  __onNativeCloudClientId?: (provider: string, clientId: string, clientSecret?: string, label?: string, clientType?: string) => void;
  __onNativeDownload?: (name: string, size: number, url: string) => void;
  __onNativeSendToTv?: (json: string) => void;
  __onNativeSendToTvProgress?: (json: string) => void;
  __onNativeServerStopped?: (reason: string) => void;
  __onCloudProgress?: (jobId: string, done: number, total: number) => void;
  __onPermissionsUpdated?: (json: string) => void;
  __ovNativeOk?: () => void;
  __ovNativeMenu?: () => void;
  __ovResolve?: (reqId: number, json: string) => void;
  __ovReject?: (reqId: number, err: string) => void;
  OmniVaultNative?: {
    isNative: () => boolean;
    logError?: (msg: string) => void;
    promptText?: (reqId: number, title: string, initialValue: string, hint: string) => void;
    setNativeEnterPassthrough?: (passthrough: boolean) => void;
    getDeviceIp: () => string;
    getDeviceInfo: () => string;
    getPermissionsStatus: () => string;
    requestPermissions: () => void;
    openAppSettings: () => void;
    openInstallUnknownAppsSettings: () => void;
    getStorageStats: () => string;
    listDir: (path: string) => string;
    listDirAsync?: (reqId: number, path: string) => void;
    getMediaFiles: (pathsJson: string, kind: string) => string;
    getMediaFilesAsync?: (reqId: number, kind: string) => void;
    readTextFile: (path: string, maxBytes: number) => string;
    readFileBase64: (path: string, maxBytes: number) => string;
    writeTextFile: (path: string, content: string) => boolean;
    makeDir: (parentPath: string, name: string) => boolean;
    renamePath: (path: string, newName: string) => boolean;
    deletePath: (path: string) => boolean;
    copyPath: (srcPath: string, destDir: string) => boolean;
    movePath: (srcPath: string, destDir: string) => boolean;
    openWith?: (path: string, mimeOverride?: string) => boolean;
    shareFile?: (path: string) => boolean;
    updateMediaPlaybackState?: (title: string, artist: string, playing: boolean, posMs: number, durMs: number) => void;
    getInstalledApps: () => string;
    getInstalledAppsAsync?: (reqId: number) => void;
    openApp: (pkg: string) => boolean;
    backupApk: (pkg: string) => string;
    installApk: (path: string) => boolean;
    startWebConnect: (pin: string, port: number, idleSec: number) => string;
    stopWebConnect: () => void;
    setWebConnectPin?: (pin: string) => void;
    setAppLocked?: (locked: boolean) => void;
    getWebConnectStatus?: () => string;
    openPdfFile?: (path: string) => boolean;
    downloadSendToTvUrl?: (id: string, url: string, title: string, resolvedType: string) => void;
    startFtpServer?: (port: number, username: string, password: string, anonymous: boolean) => string;
    stopFtpServer?: () => void;
    getFtpStatus?: () => string;
    getOAuthLoopbackPort?: () => number;
    getCloudGuideUrl?: (provider: string) => string;
    openBrowser: (url: string) => void;
    openAuthUrl: (url: string) => void;
    uninstallApp: (pkg: string) => void;
    saveCloudTokens?: (json: string) => void;
    loadCloudTokens?: () => string;
    httpFormPostAsync?: (reqId: number, url: string, formBody: string) => void;
    downloadCloudToDisk?: (reqId: number, jobId: string, url: string, headersJson: string, fileName: string) => void;
    registerCloudStream?: (upstreamUrl: string, authHeader: string) => string;
  };
}
