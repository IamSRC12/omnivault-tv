/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_APK?: string;
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_ONEDRIVE_CLIENT_ID?: string;
  readonly VITE_DROPBOX_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  __OMNIVAULT_NATIVE__?: boolean;
  __onNativeUpload?: (name: string, size: number, path?: string) => void;
  __onNativeOAuth?: (provider: string, accessToken: string) => void;
  __onNativeDownload?: (name: string, size: number, url: string) => void;
  __onPermissionsUpdated?: (json: string) => void;
  __ovNativeOk?: () => void;
  __ovNativeMenu?: () => void;
  OmniVaultNative?: {
    isNative: () => boolean;
    logError?: (msg: string) => void;
    setNativeEnterPassthrough?: (passthrough: boolean) => void;
    getDeviceIp: () => string;
    getDeviceInfo: () => string;
    getPermissionsStatus: () => string;
    requestPermissions: () => void;
    openAppSettings: () => void;
    openInstallUnknownAppsSettings: () => void;
    getStorageStats: () => string;
    listDir: (path: string) => string;
    getMediaFiles: (pathsJson: string, kind: string) => string;
    readTextFile: (path: string, maxBytes: number) => string;
    readFileBase64: (path: string, maxBytes: number) => string;
    writeTextFile: (path: string, content: string) => boolean;
    makeDir: (parentPath: string, name: string) => boolean;
    renamePath: (path: string, newName: string) => boolean;
    deletePath: (path: string) => boolean;
    copyPath: (srcPath: string, destDir: string) => boolean;
    movePath: (srcPath: string, destDir: string) => boolean;
    getInstalledApps: () => string;
    openApp: (pkg: string) => boolean;
    backupApk: (pkg: string) => string;
    installApk: (path: string) => boolean;
    startWebConnect: (pin: string, port: number, idleSec: number) => string;
    stopWebConnect: () => void;
    openBrowser: (url: string) => void;
    openAuthUrl: (url: string) => void;
    uninstallApp: (pkg: string) => void;
  };
}
