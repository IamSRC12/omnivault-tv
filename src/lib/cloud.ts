import { callNativeAsync } from "./native";
import { createStore, load, save } from "./store";

export type CloudProvider = "webdav" | "gdrive" | "onedrive" | "dropbox";
export type OAuthProvider = "gdrive" | "onedrive" | "dropbox";

export interface CloudEntry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
  /** Provider-specific path or ID (e.g. WebDAV href path, GDrive fileId, OneDrive itemId, Dropbox path_lower). */
  path: string;
  /** Canonical download/PROPFIND URL (used by WebDAV). */
  href: string;
  mime?: string;
}

export interface WebDavConn {
  id: string;
  name: string;
  url: string;
  username: string;
  /** Stored only in session memory unless persistPassword === true. */
  password?: string;
  persistPassword?: boolean;
}

export type GoogleClientType = "desktop" | "web";

export interface CloudAccount {
  id: string;
  provider: OAuthProvider;
  label: string;
  email?: string;
  clientId: string;
  clientSecret?: string;
  clientType?: GoogleClientType;
  /** When true, reads bundled VITE_ONEDRIVE_CLIENT_ID / VITE_DROPBOX_CLIENT_ID in memory at runtime without storing it. */
  useBuiltin?: boolean;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  obtainedAt?: number;
}

export interface OAuthToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  obtainedAt: number;
}

const TOKEN_ENDPOINTS: Record<OAuthProvider, string> = {
  gdrive: "https://oauth2.googleapis.com/token",
  onedrive: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  dropbox: "https://api.dropboxapi.com/oauth2/token",
};

export interface OAuthProviderMeta {
  id: OAuthProvider;
  label: string;
  shortLabel: string;
  authUrl: string;
  scope: string;
  docsUrl: string;
  setupHint: string;
  envKey: "VITE_GOOGLE_CLIENT_ID" | "VITE_ONEDRIVE_CLIENT_ID" | "VITE_DROPBOX_CLIENT_ID";
}

export const OAUTH_META: Record<OAuthProvider, OAuthProviderMeta> = {
  gdrive: {
    id: "gdrive",
    label: "Google Drive",
    shortLabel: "Google Drive",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    scope: "https://www.googleapis.com/auth/drive.readonly",
    docsUrl: "https://console.cloud.google.com/apis/credentials",
    setupHint: "Create an OAuth 2.0 Web Application Client ID in Google Cloud Console with Google Drive API enabled, and add the redirect URI below.",
    envKey: "VITE_GOOGLE_CLIENT_ID",
  },
  onedrive: {
    id: "onedrive",
    label: "OneDrive",
    shortLabel: "OneDrive",
    authUrl: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    scope: "Files.Read User.Read offline_access",
    docsUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    setupHint: "Register a Single-page application (SPA) in Microsoft Entra ID / Azure Portal, add Files.Read permission, and add the redirect URI below.",
    envKey: "VITE_ONEDRIVE_CLIENT_ID",
  },
  dropbox: {
    id: "dropbox",
    label: "Dropbox",
    shortLabel: "Dropbox",
    authUrl: "https://www.dropbox.com/oauth2/authorize",
    scope: "files.metadata.read files.content.read account_info.read",
    docsUrl: "https://www.dropbox.com/developers/apps",
    setupHint: "Create a Scoped App in Dropbox App Console with files.metadata.read & files.content.read permissions, and add the redirect URI below.",
    envKey: "VITE_DROPBOX_CLIENT_ID",
  },
};

export const OAUTH_PROVIDERS: OAuthProvider[] = ["gdrive", "onedrive", "dropbox"];

const LS_OAUTH_CLIENTS = "ov.oauth.clients";
const LS_WEBDAV_CONNS = "ov.webdav.conns";
const LS_CLOUD_ACCOUNTS = "ov.cloud.accounts.v2";
const SS_OAUTH_TOKENS = "ov.oauth.tokens";
const SS_OAUTH_STATE = "ov.oauth.state";

/** In-memory password cache for WebDAV accounts where user did NOT opt in to localStorage persistence. */
const sessionPasswords = new Map<string, string>();

function loadStoredAccounts(): CloudAccount[] {
  try {
    if (isNativeCloudEnv() && window.OmniVaultNative?.loadCloudTokens) {
      const raw = window.OmniVaultNative.loadCloudTokens();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as CloudAccount[];
      }
    }
  } catch {
    /* ignore */
  }
  return load<CloudAccount[]>(LS_CLOUD_ACCOUNTS, []);
}

function saveStoredAccounts(accounts: CloudAccount[]) {
  const json = JSON.stringify(accounts);
  try {
    if (isNativeCloudEnv() && window.OmniVaultNative?.saveCloudTokens) {
      window.OmniVaultNative.saveCloudTokens(json);
    }
  } catch {
    /* ignore */
  }
  save(LS_CLOUD_ACCOUNTS, accounts);
}

function loadStoredTokens(): Partial<Record<OAuthProvider, OAuthToken>> {
  try {
    const raw = localStorage.getItem(SS_OAUTH_TOKENS) || sessionStorage.getItem(SS_OAUTH_TOKENS);
    return raw ? (JSON.parse(raw) as Partial<Record<OAuthProvider, OAuthToken>>) : {};
  } catch {
    return {};
  }
}

function saveStoredTokens(tokens: Partial<Record<OAuthProvider, OAuthToken>>) {
  try {
    localStorage.setItem(SS_OAUTH_TOKENS, JSON.stringify(tokens));
  } catch {
    try {
      sessionStorage.setItem(SS_OAUTH_TOKENS, JSON.stringify(tokens));
    } catch {
      /* sandboxed storage */
    }
  }
}

function readEnvClientId(p: OAuthProvider): string {
  const env = import.meta.env;
  if (p === "gdrive") return (env.VITE_GOOGLE_CLIENT_ID ?? "").trim();
  if (p === "onedrive") return (env.VITE_ONEDRIVE_CLIENT_ID ?? "").trim();
  return (env.VITE_DROPBOX_CLIENT_ID ?? "").trim();
}

export const isNativeCloudEnv = (): boolean =>
  typeof window !== "undefined" && Boolean(window.__OMNIVAULT_NATIVE__ || window.OmniVaultNative?.isNative?.());

export function getCloudDisplayName(provider: CloudProvider): string {
  if (provider === "webdav") return "WebDAV";
  return OAUTH_META[provider].label;
}

export const cloudStore = createStore<{
  webdavs: WebDavConn[];
  oauthClients: Partial<Record<OAuthProvider, string>>;
  tokens: Partial<Record<OAuthProvider, OAuthToken>>;
  accounts: CloudAccount[];
}>({
  webdavs: load<WebDavConn[]>(LS_WEBDAV_CONNS, []),
  oauthClients: load<Partial<Record<OAuthProvider, string>>>(LS_OAUTH_CLIENTS, {}),
  tokens: loadStoredTokens(),
  accounts: loadStoredAccounts(),
});

// Hydrate any user-persisted WebDAV passwords into memory map
cloudStore.get().webdavs.forEach((w) => {
  if (w.password) sessionPasswords.set(w.id, w.password);
});

/* ---------- OAuth Client ID & Token helpers ---------- */

export function hasBuiltinClientId(provider: OAuthProvider): boolean {
  if (provider === "gdrive") return false;
  return Boolean(readEnvClientId(provider));
}

export function resolveAccountCredentials(acct: CloudAccount): { clientId: string; clientSecret?: string } {
  if ((acct.provider === "onedrive" || acct.provider === "dropbox") && (acct.useBuiltin || !acct.clientId.trim())) {
    return { clientId: readEnvClientId(acct.provider) };
  }
  return {
    clientId: acct.clientId.trim(),
    clientSecret: acct.clientSecret?.trim() || undefined,
  };
}

export function getEffectiveClientCredentials(provider: OAuthProvider): {
  clientId: string;
  clientSecret?: string;
  source: "env" | "account" | "none";
} {
  if (provider !== "gdrive") {
    const envId = readEnvClientId(provider);
    if (envId) {
      return {
        clientId: envId,
        source: "env",
      };
    }
  }
  const savedList = cloudStore.get().accounts.filter((a) => a.provider === provider && a.clientId.trim());
  const withSecret = savedList.find((a) => a.clientSecret?.trim());
  const chosen = withSecret ?? savedList[0];
  if (chosen) {
    return {
      clientId: chosen.clientId.trim(),
      clientSecret: chosen.clientSecret?.trim() || undefined,
      source: "account",
    };
  }
  const legacyStored = (cloudStore.get().oauthClients[provider] ?? "").trim();
  if (legacyStored) {
    return { clientId: legacyStored, source: "account" };
  }
  return { clientId: "", source: "none" };
}

export function getOAuthClientId(provider: OAuthProvider): string {
  const stored = (cloudStore.get().oauthClients[provider] ?? "").trim();
  if (stored) return stored;
  return readEnvClientId(provider);
}

export function getOAuthClientSource(provider: OAuthProvider): "local" | "env" | "none" {
  if ((cloudStore.get().oauthClients[provider] ?? "").trim()) return "local";
  if (readEnvClientId(provider)) return "env";
  return "none";
}

export function hasOAuthClientId(provider: OAuthProvider): boolean {
  return Boolean(getOAuthClientId(provider));
}

export function setOAuthClientId(provider: OAuthProvider, clientId: string) {
  const next = { ...cloudStore.get().oauthClients, [provider]: clientId.trim() };
  if (!clientId.trim()) delete next[provider];
  save(LS_OAUTH_CLIENTS, next);
  cloudStore.set({ oauthClients: next });
}

export function getOAuthToken(provider: OAuthProvider): string | null {
  const t = cloudStore.get().tokens[provider];
  if (!t?.accessToken) return null;
  // Consider authenticated if token is unexpired OR a refresh token is available
  if (t.expiresAt && Date.now() >= t.expiresAt && !t.refreshToken) return null;
  return t.accessToken;
}

export function saveOAuthToken(provider: OAuthProvider, accessToken: string, expiresInSec?: number, refreshToken?: string) {
  const prev = cloudStore.get().tokens[provider];
  const next: Partial<Record<OAuthProvider, OAuthToken>> = {
    ...cloudStore.get().tokens,
    [provider]: {
      accessToken,
      refreshToken: refreshToken || prev?.refreshToken,
      obtainedAt: Date.now(),
      expiresAt: expiresInSec ? Date.now() + expiresInSec * 1000 : undefined,
    },
  };
  saveStoredTokens(next);
  cloudStore.set({ tokens: next });
}

export function clearOAuthToken(provider: OAuthProvider) {
  const next = { ...cloudStore.get().tokens };
  delete next[provider];
  saveStoredTokens(next);
  cloudStore.set({ tokens: next });
}

export function getActiveLoopbackPort(): number {
  if (isNativeCloudEnv()) {
    try {
      const p = window.OmniVaultNative?.getOAuthLoopbackPort?.();
      if (p && p > 0) return p;
    } catch {
      /* ignore */
    }
  }
  return 8088;
}

export function getEffectiveGoogleClientType(account?: Pick<CloudAccount, "provider" | "clientType" | "clientSecret">): GoogleClientType {
  if (account?.clientType === "desktop" || account?.clientType === "web") return account.clientType;
  if (isNativeCloudEnv() && account?.clientSecret?.trim()) return "desktop";
  return "web";
}

export function getOAuthRedirectUri(provider: OAuthProvider, clientType?: GoogleClientType): string {
  if (isNativeCloudEnv()) {
    const port = getActiveLoopbackPort();
    // Google Desktop app OAuth clients automatically allow root loopback http://127.0.0.1:<port>
    // with ZERO Authorized Redirect URI configuration in Google Cloud Console.
    if (provider === "gdrive" && clientType === "desktop") {
      return `http://127.0.0.1:${port}`;
    }
    return `http://127.0.0.1:${port}/oauth-callback/${provider}`;
  }
  return `${window.location.origin}/oauth-callback/${provider}`;
}

export function getAccountsByProvider(provider?: OAuthProvider): CloudAccount[] {
  const all = cloudStore.get().accounts;
  return provider ? all.filter((a) => a.provider === provider) : all;
}

export function getAccount(accountId: string): CloudAccount | undefined {
  return cloudStore.get().accounts.find((a) => a.id === accountId);
}

export function isAccountAuthed(a: CloudAccount): boolean {
  if (!a.accessToken) return false;
  if (a.expiresAt && Date.now() >= a.expiresAt && !a.refreshToken) return false;
  return true;
}

export function upsertCloudAccount(input: {
  id?: string;
  provider: OAuthProvider;
  clientId: string;
  clientSecret?: string;
  label?: string;
  clientType?: GoogleClientType;
  useBuiltin?: boolean;
}): CloudAccount {
  const isBuiltin = Boolean(input.useBuiltin && input.provider !== "gdrive");
  // Zero leakage: never persist bundled VITE_ONEDRIVE_CLIENT_ID / VITE_DROPBOX_CLIENT_ID to storage
  const cid = isBuiltin ? "" : input.clientId.trim();
  const csec = isBuiltin ? undefined : (input.clientSecret ?? "").trim() || undefined;
  const ctype: GoogleClientType | undefined =
    input.provider === "gdrive"
      ? (input.clientType ?? (isNativeCloudEnv() && csec ? "desktop" : "web"))
      : undefined;
  const list = cloudStore.get().accounts;
  if (cid && !isBuiltin) setOAuthClientId(input.provider, cid);

  if (input.id) {
    const existing = list.find((a) => a.id === input.id);
    if (existing) {
      const updated: CloudAccount = {
        ...existing,
        clientId: cid,
        clientSecret: csec,
        useBuiltin: isBuiltin || undefined,
        clientType: ctype ?? existing.clientType,
        label: input.label?.trim() || existing.label,
      };
      const next = list.map((a) => (a.id === updated.id ? updated : a));
      saveStoredAccounts(next);
      cloudStore.set({ accounts: next });
      return updated;
    }
  }

  const sameCount = list.filter((a) => a.provider === input.provider).length;
  const created: CloudAccount = {
    id: `acct_${input.provider}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    provider: input.provider,
    label: input.label?.trim() || `${OAUTH_META[input.provider].label} #${sameCount + 1}`,
    clientId: cid,
    clientSecret: csec,
    useBuiltin: isBuiltin || undefined,
    clientType: ctype,
  };
  const next = [...list, created];
  saveStoredAccounts(next);
  cloudStore.set({ accounts: next });
  return created;
}

export function removeCloudAccount(accountId: string) {
  const next = cloudStore.get().accounts.filter((a) => a.id !== accountId);
  saveStoredAccounts(next);
  cloudStore.set({ accounts: next });
}

export function saveAccountToken(
  accountId: string,
  accessToken: string,
  expiresInSec?: number,
  refreshToken?: string,
  profile?: { email?: string; label?: string },
) {
  const list = cloudStore.get().accounts;
  const next = list.map((a) =>
    a.id === accountId
      ? {
          ...a,
          accessToken,
          refreshToken: refreshToken || a.refreshToken,
          obtainedAt: Date.now(),
          expiresAt: expiresInSec ? Date.now() + expiresInSec * 1000 : undefined,
          email: profile?.email || a.email,
          label: profile?.email && a.label.includes("#") ? profile.email : (profile?.label || a.label),
        }
      : a,
  );
  saveStoredAccounts(next);
  cloudStore.set({ accounts: next });
}

export function signOutAccount(accountId: string) {
  const next = cloudStore.get().accounts.map((a) =>
    a.id === accountId ? { ...a, accessToken: undefined, refreshToken: undefined, expiresAt: undefined } : a,
  );
  saveStoredAccounts(next);
  cloudStore.set({ accounts: next });
}

function makeAccountState(provider: OAuthProvider, accountId: string): string {
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  const nonce = Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${provider}|${accountId}|${nonce}`;
}

function makeStateNonce(provider: OAuthProvider): string {
  const arr = new Uint8Array(12);
  crypto.getRandomValues(arr);
  const nonce = Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
  const val = `${provider}:${nonce}`;
  try {
    sessionStorage.setItem(SS_OAUTH_STATE, val);
  } catch {
    /* ignore */
  }
  return val;
}

const pkceVerifiers = new Map<string, string>();

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createPkcePair(key: string) {
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const verifier = base64Url(raw);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  pkceVerifiers.set(key, verifier);
  try {
    sessionStorage.setItem(`ov.pkce.${key}`, verifier);
    localStorage.setItem(`ov.pkce.${key}`, verifier);
  } catch {
    /* ignore */
  }
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export async function buildAccountAuthUrl(account: CloudAccount): Promise<string> {
  const meta = OAUTH_META[account.provider];
  const state = makeAccountState(account.provider, account.id);
  const creds = resolveAccountCredentials(account);
  const googleType = account.provider === "gdrive" ? getEffectiveGoogleClientType(account) : undefined;
  const redirectUri = getOAuthRedirectUri(account.provider, googleType);
  const googleSecret = creds.clientSecret || "";

  // Google Desktop app clients ONLY support response_type=code on root loopback http://127.0.0.1:<port>.
  // Google Web application clients without a Client Secret fall back to Implicit `token` flow.
  if (account.provider === "gdrive" && googleType === "web" && !googleSecret) {
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      response_type: "token",
      scope: meta.scope,
      state,
      include_granted_scopes: "true",
      prompt: "select_account",
    });
    return `${meta.authUrl}?${params.toString()}`;
  }

  const { challenge } = await createPkcePair(account.id);
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: meta.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (account.provider === "gdrive") {
    params.set("access_type", "offline");
    params.set("prompt", "consent select_account");
  } else if (account.provider === "dropbox") {
    params.set("token_access_type", "offline");
  } else if (account.provider === "onedrive") {
    params.set("prompt", "select_account");
  }
  return `${meta.authUrl}?${params.toString()}`;
}

export async function openAccountOAuth(account: CloudAccount): Promise<OAuthLaunchResult> {
  const url = await buildAccountAuthUrl(account);
  if (isNativeCloudEnv() && window.OmniVaultNative?.openAuthUrl) {
    window.OmniVaultNative.openAuthUrl(url);
    return { mode: "native", url };
  }
  const width = 500;
  const height = 660;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const win = window.open(url, "ov-oauth", `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes`);
  return { mode: "popup", url, blocked: !win };
}

export async function fetchAccountProfile(provider: OAuthProvider, token: string): Promise<{ email?: string; label?: string }> {
  if (provider === "gdrive") {
    const r = await fetch("https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return {};
    const d = await r.json();
    return { email: d.user?.emailAddress, label: d.user?.displayName || d.user?.emailAddress };
  }
  if (provider === "onedrive") {
    const r = await fetch("https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) return {};
    const d = await r.json();
    const email = d.mail || d.userPrincipalName;
    return { email, label: d.displayName || email };
  }
  const r = await fetch("https://api.dropboxapi.com/2/users/get_current_account", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return {};
  const d = await r.json();
  return { email: d.email, label: d.name?.display_name || d.email };
}

export async function exchangeAccountOAuthCode(accountId: string, code: string) {
  const acct = getAccount(accountId);
  if (!acct) throw new Error("Account not found.");
  let verifier = pkceVerifiers.get(accountId) || "";
  if (!verifier) {
    try {
      verifier = sessionStorage.getItem(`ov.pkce.${accountId}`) || localStorage.getItem(`ov.pkce.${accountId}`) || "";
    } catch {
      /* ignore */
    }
  }
  const creds = resolveAccountCredentials(acct);
  const googleType = acct.provider === "gdrive" ? getEffectiveGoogleClientType(acct) : undefined;
  const params: Record<string, string> = {
    grant_type: "authorization_code",
    client_id: creds.clientId,
    code,
    redirect_uri: getOAuthRedirectUri(acct.provider, googleType),
    code_verifier: verifier,
  };
  if (creds.clientSecret) params.client_secret = creds.clientSecret;

  const data = await postTokenForm(TOKEN_ENDPOINTS[acct.provider], params);
  const profile = await fetchAccountProfile(acct.provider, data.access_token).catch(() => undefined);
  saveAccountToken(accountId, data.access_token, data.expires_in, data.refresh_token, profile);
  return data.access_token as string;
}

export async function getValidAccountToken(accountId: string): Promise<string | null> {
  const acct = getAccount(accountId);
  if (!acct?.accessToken) return null;
  if (!acct.expiresAt || Date.now() < acct.expiresAt - 120_000) return acct.accessToken;
  if (!acct.refreshToken) return null;
  const creds = resolveAccountCredentials(acct);
  const params: Record<string, string> = {
    grant_type: "refresh_token",
    client_id: creds.clientId,
    refresh_token: acct.refreshToken,
  };
  if (creds.clientSecret) params.client_secret = creds.clientSecret;
  const data = await postTokenForm(TOKEN_ENDPOINTS[acct.provider], params);
  saveAccountToken(accountId, data.access_token, data.expires_in, data.refresh_token || acct.refreshToken);
  return data.access_token as string;
}

export async function buildPkceAuthUrl(provider: OAuthProvider, clientId?: string): Promise<string> {
  const id = (clientId ?? getOAuthClientId(provider)).trim();
  const meta = OAUTH_META[provider];
  const { challenge } = await createPkcePair(provider);
  const params = new URLSearchParams({
    client_id: id,
    redirect_uri: getOAuthRedirectUri(provider),
    response_type: "code",
    scope: meta.scope,
    state: makeStateNonce(provider),
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (provider === "gdrive") {
    params.set("access_type", "offline");
    params.set("prompt", "consent select_account");
  } else if (provider === "dropbox") {
    params.set("token_access_type", "offline");
  } else if (provider === "onedrive") {
    params.set("prompt", "select_account");
  }
  return `${meta.authUrl}?${params.toString()}`;
}

export function buildOAuthUrl(provider: OAuthProvider, clientId?: string): string {
  const id = (clientId ?? getOAuthClientId(provider)).trim();
  const meta = OAUTH_META[provider];
  const params = new URLSearchParams({
    client_id: id,
    redirect_uri: getOAuthRedirectUri(provider),
    response_type: "token",
    scope: meta.scope,
    state: makeStateNonce(provider),
  });
  if (provider === "gdrive") {
    params.set("include_granted_scopes", "true");
    params.set("prompt", "select_account");
  } else if (provider === "onedrive") {
    params.set("prompt", "select_account");
  }
  return `${meta.authUrl}?${params.toString()}`;
}

async function postTokenForm(url: string, params: Record<string, string>) {
  const body = new URLSearchParams(params).toString();
  if (isNativeCloudEnv() && window.OmniVaultNative?.httpFormPostAsync) {
    const res = await callNativeAsync<{ status: number; body: string }>(
      (id) => window.OmniVaultNative!.httpFormPostAsync!(id, url, body),
      { status: 500, body: "{}" },
    );
    const data = JSON.parse(res.body || "{}");
    if (res.status < 200 || res.status >= 300) {
      throw new Error(data.error_description || data.error || `HTTP ${res.status}`);
    }
    return data;
  }
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await r.json();
  if (!r.ok) {
    throw new Error(data.error_description || data.error || `HTTP ${r.status}`);
  }
  return data;
}

export async function exchangeOAuthCode(provider: OAuthProvider, code: string) {
  let verifier = pkceVerifiers.get(provider) || "";
  if (!verifier) {
    try {
      verifier = sessionStorage.getItem(`ov.pkce.${provider}`) || localStorage.getItem(`ov.pkce.${provider}`) || "";
    } catch {
      /* ignore */
    }
  }
  const clientId = getOAuthClientId(provider);
  const params: Record<string, string> = {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: getOAuthRedirectUri(provider),
    code_verifier: verifier,
  };
  if (provider === "gdrive" && import.meta.env.VITE_GOOGLE_CLIENT_SECRET) {
    params.client_secret = import.meta.env.VITE_GOOGLE_CLIENT_SECRET;
  }
  const data = await postTokenForm(TOKEN_ENDPOINTS[provider], params);
  saveOAuthToken(provider, data.access_token, data.expires_in, data.refresh_token);
  return data.access_token as string;
}

export async function getValidOAuthToken(provider: OAuthProvider): Promise<string | null> {
  const t = cloudStore.get().tokens[provider];
  if (!t?.accessToken) return null;
  if (!t.expiresAt || Date.now() < t.expiresAt - 120_000) return t.accessToken;
  if (!t.refreshToken) return null;
  const params: Record<string, string> = {
    grant_type: "refresh_token",
    client_id: getOAuthClientId(provider),
    refresh_token: t.refreshToken,
  };
  if (provider === "gdrive" && import.meta.env.VITE_GOOGLE_CLIENT_SECRET) {
    params.client_secret = import.meta.env.VITE_GOOGLE_CLIENT_SECRET;
  }
  const data = await postTokenForm(TOKEN_ENDPOINTS[provider], params);
  saveOAuthToken(provider, data.access_token, data.expires_in, data.refresh_token || t.refreshToken);
  return data.access_token as string;
}

export async function startOneDriveDeviceLogin(clientId = getOAuthClientId("onedrive")) {
  return (await postTokenForm(
    "https://login.microsoftonline.com/common/oauth2/v2.0/devicecode",
    { client_id: clientId, scope: "Files.ReadWrite offline_access User.Read" },
  )) as { device_code: string; user_code: string; verification_uri: string; interval: number; expires_in: number };
}

export async function pollOneDriveDeviceLogin(
  clientId: string,
  deviceCode: string,
  intervalSec: number,
  signal: AbortSignal,
  accountId?: string,
): Promise<string> {
  while (!signal.aborted) {
    await new Promise((r) => setTimeout(r, Math.max(5, intervalSec) * 1000));
    if (signal.aborted) throw new Error("Cancelled");
    try {
      const data = await postTokenForm(TOKEN_ENDPOINTS.onedrive, {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        client_id: clientId,
        device_code: deviceCode,
      });
      if (accountId) {
        const profile = await fetchAccountProfile("onedrive", data.access_token).catch(() => undefined);
        saveAccountToken(accountId, data.access_token, data.expires_in, data.refresh_token, profile);
      } else {
        saveOAuthToken("onedrive", data.access_token, data.expires_in, data.refresh_token);
      }
      return data.access_token as string;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/authorization_pending|slow_down/i.test(msg)) continue;
      throw e;
    }
  }
  throw new Error("Cancelled");
}

export interface OAuthLaunchResult {
  mode: "popup" | "native";
  url: string;
  blocked?: boolean;
}

/**
 * Opens an OAuth 2.0 PKCE sign-in flow:
 * - On Laptop / Web: opens a centered 500x660 popup window (never a full tab).
 * - On APK (native bridge): launches loopback auth via `OmniVaultNative.openAuthUrl(url)`
 *   to avoid Google's `403 disallowed_useragent` inside WebViews.
 */
export async function openOAuthPopup(provider: OAuthProvider, clientId?: string): Promise<OAuthLaunchResult> {
  const id = (clientId ?? getOAuthClientId(provider)).trim();
  if (!id) {
    throw new Error(`No OAuth Client ID configured for ${OAUTH_META[provider].label}.`);
  }
  const url = await buildPkceAuthUrl(provider, id);
  if (isNativeCloudEnv() && window.OmniVaultNative?.openAuthUrl) {
    window.OmniVaultNative.openAuthUrl(url);
    return { mode: "native", url };
  }
  const width = 500;
  const height = 660;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const features = `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes`;
  const win = window.open(url, "ov-oauth", features);
  return { mode: "popup", url, blocked: !win };
}

/** Parses OAuth callback params from current location (supports path-based `/oauth-callback/<provider>` & popup hash/query). */
export function parseOAuthCallback(loc: Location = window.location): {
  provider: OAuthProvider;
  accountId: string;
  accessToken?: string;
  expiresIn?: number;
  code?: string;
  error?: string;
} | null {
  const search = new URLSearchParams(loc.search);
  const hashRaw = loc.hash.startsWith("#") ? loc.hash.slice(1) : loc.hash;
  const hash = new URLSearchParams(hashRaw);
  const state = hash.get("state") || search.get("state") || "";
  const pipeParts = state.includes("|") ? state.split("|") : [];
  const stateProvider = pipeParts[0] || (state.includes(":") ? state.split(":")[0] : "");
  const pathPart = loc.pathname.startsWith("/oauth-callback/")
    ? loc.pathname.slice("/oauth-callback/".length).split("/")[0]
    : "";
  const rawProvider = pathPart || search.get("oauth_provider") || hash.get("oauth_provider") || stateProvider;
  if (rawProvider !== "gdrive" && rawProvider !== "onedrive" && rawProvider !== "dropbox") {
    return null;
  }
  const accessToken = hash.get("access_token") || search.get("access_token") || undefined;
  const expiresRaw = hash.get("expires_in") || search.get("expires_in");
  const code = search.get("code") || hash.get("code") || undefined;
  const error = hash.get("error_description") || hash.get("error") || search.get("error_description") || search.get("error") || undefined;
  if (!accessToken && !code && !error) return null;
  return {
    provider: rawProvider,
    accountId: pipeParts[1] || "",
    accessToken,
    expiresIn: expiresRaw ? Number(expiresRaw) || undefined : undefined,
    code,
    error,
  };
}

/* ---------- WebDAV / Nextcloud / ownCloud (100% REAL, ZERO API KEYS) ---------- */

function normalizeWebDavUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Server URL is required.");
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Error("Invalid WebDAV server URL.");
  }
  if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
  return parsed.toString();
}

function encodeBasicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return `Basic ${btoa(bin)}`;
}

function buildWebDavHeaders(conn: WebDavConn, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const pass = conn.password ?? sessionPasswords.get(conn.id) ?? "";
  if (conn.username || pass) {
    headers.Authorization = encodeBasicAuth(conn.username, pass);
  }
  return headers;
}

function getTagText(el: Element, localName: string): string {
  const nsNodes = el.getElementsByTagNameNS("*", localName);
  if (nsNodes.length > 0) return nsNodes[0].textContent?.trim() ?? "";
  const plain = el.getElementsByTagName(localName);
  if (plain.length > 0) return plain[0].textContent?.trim() ?? "";
  return "";
}

function hasCollectionResourceType(el: Element): boolean {
  const rtNs = el.getElementsByTagNameNS("*", "resourcetype");
  const rt = rtNs.length > 0 ? rtNs[0] : el.getElementsByTagName("resourcetype")[0];
  if (!rt) return false;
  return rt.getElementsByTagNameNS("*", "collection").length > 0 || rt.getElementsByTagName("collection").length > 0;
}

function decodePathSafe(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

function stripTrailingSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

function parsePropfindXml(xmlText: string, baseUrl: string): CloudEntry[] {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const parseErr = doc.getElementsByTagName("parsererror");
  if (parseErr.length > 0) {
    throw new Error("Server returned invalid XML for PROPFIND. Verify the WebDAV endpoint URL.");
  }
  const responsesNs = doc.getElementsByTagNameNS("*", "response");
  const responses = responsesNs.length > 0 ? Array.from(responsesNs) : Array.from(doc.getElementsByTagName("response"));

  const base = new URL(baseUrl);
  const basePath = stripTrailingSlash(decodePathSafe(base.pathname));
  const out: CloudEntry[] = [];

  for (const res of responses) {
    const rawHref = getTagText(res, "href");
    if (!rawHref) continue;
    let resolved: URL;
    try {
      resolved = new URL(rawHref, base.origin);
    } catch {
      continue;
    }
    const itemPath = stripTrailingSlash(decodePathSafe(resolved.pathname));
    // Skip the requested directory itself
    if (itemPath === basePath) continue;

    const dir = hasCollectionResourceType(res);
    const segments = itemPath.split("/").filter(Boolean);
    const name = segments[segments.length - 1] || resolved.hostname;
    const lenStr = getTagText(res, "getcontentlength");
    const size = dir ? 0 : Math.max(0, parseInt(lenStr, 10) || 0);
    const modStr = getTagText(res, "getlastmodified");
    const mtime = modStr ? Date.parse(modStr) || Date.now() : Date.now();
    const mime = getTagText(res, "getcontenttype") || undefined;

    out.push({
      name,
      dir,
      size,
      mtime,
      path: resolved.toString(),
      href: resolved.toString(),
      mime,
    });
  }
  return out;
}

function formatWebDavError(err: unknown, url: string): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg)) {
    return new Error(
      `Connection blocked by browser CORS or network policy for ${url}. Enable CORS (Allow-Origin + PROPFIND/Authorization headers) on your WebDAV/Nextcloud server, or use the OmniVault Android TV APK.`,
    );
  }
  return err instanceof Error ? err : new Error(msg);
}

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getlastmodified/>
    <d:getcontenttype/>
  </d:prop>
</d:propfind>`;

export async function listWebDav(conn: WebDavConn, targetUrl?: string): Promise<CloudEntry[]> {
  const url = normalizeWebDavUrl(targetUrl || conn.url);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "PROPFIND",
      headers: buildWebDavHeaders(conn, {
        Depth: "1",
        "Content-Type": "application/xml; charset=utf-8",
      }),
      body: PROPFIND_BODY,
    });
  } catch (err) {
    throw formatWebDavError(err, url);
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Authentication failed (${res.status}). Check your username and password / app password.`);
  }
  if (res.status === 404) {
    throw new Error(`WebDAV path not found (404): ${url}`);
  }
  if (!res.ok && res.status !== 207) {
    throw new Error(`WebDAV server returned HTTP ${res.status} (${res.statusText || "error"}).`);
  }
  const xml = await res.text();
  return parsePropfindXml(xml, url);
}

export async function connectWebDav(input: {
  name: string;
  url: string;
  username: string;
  password: string;
  persistPassword?: boolean;
}): Promise<{ conn: WebDavConn; entries: CloudEntry[] }> {
  const url = normalizeWebDavUrl(input.url);
  const name = input.name.trim() || new URL(url).hostname;
  const id = `webdav:${url}`;
  const conn: WebDavConn = {
    id,
    name,
    url,
    username: input.username.trim(),
    password: input.password,
    persistPassword: Boolean(input.persistPassword),
  };

  // Validate live connection immediately with real PROPFIND Depth: 1
  const entries = await listWebDav(conn, url);

  // Save password in memory map; only persist to localStorage when explicitly opted in
  if (input.password) sessionPasswords.set(id, input.password);
  const storedConn: WebDavConn = {
    id,
    name,
    url,
    username: conn.username,
    persistPassword: conn.persistPassword,
    ...(conn.persistPassword ? { password: input.password } : {}),
  };
  const next = [...cloudStore.get().webdavs.filter((w) => w.id !== id), storedConn];
  save(LS_WEBDAV_CONNS, next);
  cloudStore.set({ webdavs: next });

  return { conn: storedConn, entries };
}

export function getWebDavConn(id: string): WebDavConn | undefined {
  const conn = cloudStore.get().webdavs.find((w) => w.id === id);
  if (!conn) return undefined;
  return { ...conn, password: conn.password ?? sessionPasswords.get(id) };
}

export function removeWebDav(id: string) {
  sessionPasswords.delete(id);
  const next = cloudStore.get().webdavs.filter((w) => w.id !== id);
  save(LS_WEBDAV_CONNS, next);
  cloudStore.set({ webdavs: next });
}

export async function downloadWebDav(conn: WebDavConn, href: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(href, {
      method: "GET",
      headers: buildWebDavHeaders(conn),
    });
  } catch (err) {
    throw formatWebDavError(err, href);
  }
  if (!res.ok) {
    throw new Error(`WebDAV download failed (HTTP ${res.status}).`);
  }
  return await res.blob();
}

/* ---------- Google Drive REST API v3 ---------- */

interface GDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
}

const GDRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const GDRIVE_SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
const GOOGLE_WORKSPACE_EXT: Record<string, string> = {
  "application/vnd.google-apps.document": " (Google Doc)",
  "application/vnd.google-apps.spreadsheet": " (Google Sheet)",
  "application/vnd.google-apps.presentation": " (Google Slides)",
};

export async function verifyGoogleDriveScope(token: string): Promise<boolean> {
  try {
    const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`);
    if (!res.ok) return true; // don't false-alarm on transient network errors
    const data = (await res.json()) as { scope?: string };
    const scope = data.scope || "";
    return scope.includes("drive.readonly") || scope.includes("/auth/drive");
  } catch {
    return true;
  }
}

function mapGDriveFile(f: GDriveFile): CloudEntry {
  const isShortcut = f.mimeType === GDRIVE_SHORTCUT_MIME;
  const targetMime = isShortcut ? f.shortcutDetails?.targetMimeType : f.mimeType;
  const targetId = isShortcut && f.shortcutDetails?.targetId ? f.shortcutDetails.targetId : f.id;
  const isDir = targetMime === GDRIVE_FOLDER_MIME;
  const suffix = !isDir && targetMime ? (GOOGLE_WORKSPACE_EXT[targetMime] ?? "") : "";
  return {
    name: `${f.name}${suffix}`,
    dir: isDir,
    size: Number(f.size) || 0,
    mtime: f.modifiedTime ? Date.parse(f.modifiedTime) || Date.now() : Date.now(),
    path: targetId,
    href: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(targetId)}?alt=media`,
    mime: targetMime ?? f.mimeType,
  };
}

async function fetchGDrivePaged(token: string, baseParams: Record<string, string>, maxItems = 2000): Promise<GDriveFile[]> {
  const all: GDriveFile[] = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      ...baseParams,
      pageSize: "500",
      fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,shortcutDetails(targetId,targetMimeType))",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) throw new Error("Google Drive session expired — sign in again.");
    if (!res.ok) throw new Error(`Google Drive API error (HTTP ${res.status}).`);
    const data = (await res.json()) as { files?: GDriveFile[]; nextPageToken?: string };
    if (data.files?.length) all.push(...data.files);
    pageToken = data.nextPageToken || "";
  } while (pageToken && all.length < maxItems);
  return all.slice(0, maxItems);
}

export async function listGoogleDrive(token: string, folderId = "root"): Promise<CloudEntry[]> {
  // Virtual folder: list Shared Drives
  if (folderId === "__shared_drives__") {
    const res = await fetch("https://www.googleapis.com/drive/v3/drives?pageSize=100", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) throw new Error("Google Drive session expired — sign in again.");
    if (!res.ok) throw new Error(`Google Drive Shared Drives error (HTTP ${res.status}).`);
    const data = (await res.json()) as { drives?: { id: string; name: string }[] };
    return (data.drives ?? []).map((d) => ({
      name: d.name,
      dir: true,
      size: 0,
      mtime: Date.now(),
      path: `__drive__:${d.id}`,
      href: d.id,
      mime: GDRIVE_FOLDER_MIME,
    }));
  }

  // Virtual folder: Shared with me
  if (folderId === "__shared_with_me__") {
    const files = await fetchGDrivePaged(token, {
      q: "sharedWithMe = true and trashed = false",
      orderBy: "folder,name_natural",
    });
    return files.map(mapGDriveFile);
  }

  // Shared Drive root folder
  if (folderId.startsWith("__drive__:")) {
    const driveId = folderId.slice("__drive__:".length);
    const files = await fetchGDrivePaged(token, {
      corpora: "drive",
      driveId,
      q: `'${driveId.replace(/'/g, "\\'")}' in parents and trashed = false`,
      orderBy: "folder,name_natural",
    });
    return files.map(mapGDriveFile);
  }

  const files = await fetchGDrivePaged(token, {
    q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
    orderBy: "folder,name_natural",
  });
  const mapped = files.map(mapGDriveFile);

  if (folderId === "root") {
    const virtual: CloudEntry[] = [
      {
        name: "Shared with me",
        dir: true,
        size: 0,
        mtime: Date.now(),
        path: "__shared_with_me__",
        href: "__shared_with_me__",
        mime: GDRIVE_FOLDER_MIME,
      },
      {
        name: "Shared Drives",
        dir: true,
        size: 0,
        mtime: Date.now(),
        path: "__shared_drives__",
        href: "__shared_drives__",
        mime: GDRIVE_FOLDER_MIME,
      },
    ];
    return [...virtual, ...mapped];
  }
  return mapped;
}

export async function downloadGoogleDrive(token: string, fileId: string): Promise<Blob> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw new Error("Google Drive session expired — sign in again.");
  if (!res.ok) {
    throw new Error(`Google Drive download failed (HTTP ${res.status}). Google Docs/Sheets must be exported first.`);
  }
  return await res.blob();
}

/* ---------- Microsoft OneDrive Graph API v1.0 ---------- */

interface OneDriveItem {
  id: string;
  name: string;
  size?: number;
  lastModifiedDateTime?: string;
  folder?: object;
  file?: { mimeType?: string };
  parentReference?: { driveId?: string };
  remoteItem?: { id?: string; folder?: object; size?: number; parentReference?: { driveId?: string } };
  "@microsoft.graph.downloadUrl"?: string;
}

function parseOneDrivePath(itemId: string): { driveId?: string; id: string } {
  if (itemId.startsWith("drive:")) {
    const first = itemId.indexOf(":");
    const second = itemId.indexOf(":", first + 1);
    if (second > first) {
      return { driveId: itemId.slice(first + 1, second), id: itemId.slice(second + 1) };
    }
  }
  return { id: itemId };
}

function oneDriveItemEndpoint(itemId: string): string {
  const { driveId, id } = parseOneDrivePath(itemId);
  return driveId
    ? `https://graph.microsoft.com/v1.0/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(id)}`
    : `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(id)}`;
}

export async function listOneDrive(token: string, itemId = "root"): Promise<CloudEntry[]> {
  let nextUrl =
    itemId === "__shared_with_me__"
      ? "https://graph.microsoft.com/v1.0/me/drive/sharedWithMe?$top=200"
      : itemId === "root"
        ? "https://graph.microsoft.com/v1.0/me/drive/root/children?$top=200&$select=id,name,size,lastModifiedDateTime,folder,file,parentReference,remoteItem,@microsoft.graph.downloadUrl"
        : `${oneDriveItemEndpoint(itemId)}/children?$top=200&$select=id,name,size,lastModifiedDateTime,folder,file,parentReference,remoteItem,@microsoft.graph.downloadUrl`;
  const all: OneDriveItem[] = [];
  while (nextUrl && all.length < 2000) {
    const res = await fetch(nextUrl, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) throw new Error("OneDrive session expired — sign in again.");
    if (!res.ok) throw new Error(`OneDrive API error (HTTP ${res.status}).`);
    const data = (await res.json()) as { value?: OneDriveItem[]; "@odata.nextLink"?: string };
    if (data.value?.length) all.push(...data.value);
    nextUrl = data["@odata.nextLink"] || "";
  }
  const mapped: CloudEntry[] = all.slice(0, 2000).map((it) => {
    const isDir = Boolean(it.folder || it.remoteItem?.folder);
    const remoteDriveId = it.remoteItem?.parentReference?.driveId;
    const rawId = it.remoteItem?.id || it.id;
    const path = remoteDriveId
      ? `drive:${remoteDriveId}:${rawId}`
      : it.parentReference?.driveId && itemId.startsWith("drive:")
        ? `drive:${it.parentReference.driveId}:${rawId}`
        : rawId;
    return {
      name: it.name,
      dir: isDir,
      size: Number(it.size ?? it.remoteItem?.size) || 0,
      mtime: it.lastModifiedDateTime ? Date.parse(it.lastModifiedDateTime) || Date.now() : Date.now(),
      path,
      href: it["@microsoft.graph.downloadUrl"] || `${oneDriveItemEndpoint(path)}/content`,
      mime: it.file?.mimeType,
    };
  });
  if (itemId === "root") {
    return [
      {
        name: "Shared with me",
        dir: true,
        size: 0,
        mtime: Date.now(),
        path: "__shared_with_me__",
        href: "__shared_with_me__",
      },
      ...mapped,
    ];
  }
  return mapped;
}

export async function downloadOneDrive(token: string, itemId: string): Promise<Blob> {
  const res = await fetch(`${oneDriveItemEndpoint(itemId)}/content`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw new Error("OneDrive session expired — sign in again.");
  if (!res.ok) throw new Error(`OneDrive download failed (HTTP ${res.status}).`);
  return await res.blob();
}

/* ---------- Dropbox API v2 ---------- */

interface DropboxEntry {
  ".tag": "file" | "folder" | "deleted";
  name: string;
  path_lower?: string;
  path_display?: string;
  size?: number;
  server_modified?: string;
}

export async function listDropbox(token: string, path = ""): Promise<CloudEntry[]> {
  const all: DropboxEntry[] = [];
  let res = await fetch("https://api.dropboxapi.com/2/files/list_folder", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      path: path === "/" ? "" : path,
      limit: 500,
    }),
  });
  if (res.status === 401) throw new Error("Dropbox session expired — sign in again.");
  if (!res.ok) throw new Error(`Dropbox API error (HTTP ${res.status}).`);
  let data = (await res.json()) as { entries?: DropboxEntry[]; has_more?: boolean; cursor?: string };
  if (data.entries?.length) all.push(...data.entries);

  while (data.has_more && data.cursor && all.length < 2000) {
    res = await fetch("https://api.dropboxapi.com/2/files/list_folder/continue", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cursor: data.cursor }),
    });
    if (!res.ok) break;
    data = (await res.json()) as { entries?: DropboxEntry[]; has_more?: boolean; cursor?: string };
    if (data.entries?.length) all.push(...data.entries);
  }

  return all
    .slice(0, 2000)
    .filter((e) => e[".tag"] !== "deleted")
    .map((e) => ({
      name: e.name,
      dir: e[".tag"] === "folder",
      size: Number(e.size) || 0,
      mtime: e.server_modified ? Date.parse(e.server_modified) || Date.now() : Date.now(),
      path: e.path_lower ?? e.path_display ?? `/${e.name}`,
      href: e.path_lower ?? e.path_display ?? `/${e.name}`,
    }));
}

export async function downloadDropbox(token: string, path: string): Promise<Blob> {
  const res = await fetch("https://content.dropboxapi.com/2/files/download", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Dropbox-API-Arg": JSON.stringify({ path }),
    },
  });
  if (res.status === 401) throw new Error("Dropbox session expired — sign in again.");
  if (!res.ok) throw new Error(`Dropbox download failed (HTTP ${res.status}).`);
  return await res.blob();
}

/* ---------- Unified VFS Dispatchers ---------- */

export async function resolveCloudDownloadTarget(
  provider: OAuthProvider,
  accountId: string,
  pathOrId: string,
  cachedHref?: string,
): Promise<{ url: string; headers: Record<string, string> }> {
  const token = await getValidAccountToken(accountId);
  if (!token) throw new Error(`${OAUTH_META[provider].label} session expired.`);
  if (provider === "gdrive") {
    return {
      url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(pathOrId)}?alt=media`,
      headers: { Authorization: `Bearer ${token}` },
    };
  }
  if (provider === "onedrive") {
    if (cachedHref && cachedHref.startsWith("https://") && !cachedHref.includes("graph.microsoft.com")) {
      return { url: cachedHref, headers: {} };
    }
    const base = oneDriveItemEndpoint(pathOrId);
    const r = await fetch(`${base}?$select=@microsoft.graph.downloadUrl`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await r.json();
    if (data["@microsoft.graph.downloadUrl"]) {
      return { url: data["@microsoft.graph.downloadUrl"], headers: {} };
    }
    return {
      url: `${base}/content`,
      headers: { Authorization: `Bearer ${token}` },
    };
  }
  const r = await fetch("https://api.dropboxapi.com/2/files/get_temporary_link", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ path: pathOrId }),
  });
  const data = await r.json();
  if (!r.ok || !data.link) throw new Error("Dropbox temporary link failed.");
  return { url: data.link as string, headers: {} };
}

function sortCloudEntries(entries: CloudEntry[]): CloudEntry[] {
  return [...entries].sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  });
}

export async function listCloudFolder(provider: CloudProvider, cloudId: string, pathOrHref = ""): Promise<CloudEntry[]> {
  if (provider === "webdav") {
    const conn = getWebDavConn(cloudId);
    if (!conn) throw new Error("WebDAV account is no longer configured. Re-add it in Transfer → LAN & Cloud.");
    return sortCloudEntries(await listWebDav(conn, pathOrHref || conn.url));
  }
  const token = await getValidAccountToken(cloudId);
  if (!token) throw new Error(`${getCloudDisplayName(provider)} is not signed in. Reconnect in Transfer → LAN & Cloud.`);
  if (provider === "gdrive") return sortCloudEntries(await listGoogleDrive(token, pathOrHref || "root"));
  if (provider === "onedrive") return sortCloudEntries(await listOneDrive(token, pathOrHref || "root"));
  return sortCloudEntries(await listDropbox(token, pathOrHref || ""));
}

export async function downloadCloudFile(provider: CloudProvider, cloudId: string, pathOrHref: string): Promise<Blob> {
  if (provider === "webdav") {
    const conn = getWebDavConn(cloudId);
    if (!conn) throw new Error("WebDAV account is no longer configured.");
    return await downloadWebDav(conn, pathOrHref);
  }
  const token = await getValidAccountToken(cloudId);
  if (!token) throw new Error(`${getCloudDisplayName(provider)} is not signed in.`);
  if (provider === "gdrive") return await downloadGoogleDrive(token, pathOrHref);
  if (provider === "onedrive") return await downloadOneDrive(token, pathOrHref);
  return await downloadDropbox(token, pathOrHref);
}
