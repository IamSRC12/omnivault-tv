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
  OmniVaultNative?: {
    isNative: () => boolean;
    getDeviceIp: () => string;
    startWebConnect: (pin: string, port: number, idleSec: number) => string;
    stopWebConnect: () => void;
    openBrowser: (url: string) => void;
    openAuthUrl: (url: string) => void;
    uninstallApp: (pkg: string) => void;
  };
}
