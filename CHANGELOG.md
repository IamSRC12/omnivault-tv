# Changelog

All notable changes to **OmniVault TV** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Send to TV** zero-cloud LAN receiver inside `WebConnectServer.java`:
  - `GET /api/ping` returning device name, OmniVault version, IP, port, and `pinRequired`.
  - `POST /api/send-to-tv` accepting `{ url, type, title, pin }` (with `X-Pin` header support) and smart auto-routing for `video`, `pdf`, `apk`, and fallback `download` URLs.
  - Multi-threaded HTTP Range downloader in `MainActivity.java` with PDF viewer intent handoff (compatible with `FireTV-PDF-Viewer`) and APK package installer intent handoff.
  - Optional 4-digit LAN pairing PIN toggle in **Settings → Security** (default ON), synced live with **Transfer → Web Connect**.
  - Non-intrusive 10-foot Liquid Glass **Send to TV** toast overlay (`SendToTvOverlay.tsx`) with D-pad-accessible quick actions (`Play Now`, `Open PDF`, `Install APK`, `Downloads`).
- **Send to TV MV3 Browser Extension** (`browser-extension/`) for Chrome, Brave, and Edge:
  - Right-click context menu on links, `<video>`/`<audio>` elements, and pages (Auto Smart Route, Play on TV Now, Download on TV).
  - Minimal Liquid Glass popup with multi-TV profiles, live green/red `/api/ping` indicator, manual URL beam box, clear offline/PIN error feedback, and last 10 sent items with 1-click resend.
- Vitest unit tests covering URL type auto-classification, payload validation, and PIN header handling in both the TV app and browser extension.
- GitHub Actions `release.yml` workflow attaching `OmniVault-TV.apk`, `OmniVault-SendToTV-Extension.zip`, and `SHA256SUMS.txt`.
- Updated `README.md` Mermaid architecture diagram covering the TV app, `WebConnectServer`, smart auto-routing, and Send-to-TV extension.
- Vitest unit tests covering formatting, media/archive classification, hashing helpers, PRNG determinism, and PDF generation.
- Monthly grouped Dependabot updates for npm, Gradle, and GitHub Actions.

### Changed
- Merged Dependabot PRs #9 (`com.android.application` 8.9.0 → 8.13.2) and #10 (npm minor-and-patch group, 12 updates).

### Fixed
- Hardened `WebConnectServer.java`: bounded thread pool (`503` on saturation), exponential PIN brute-force backoff (`429 Too Many Requests`), `Content-Type: application/json` enforcement on `/api/send-to-tv`, `Transfer-Encoding: chunked` support, Private Network Access preflight header, strict URL whitespace rejection, JSON `null`-safe parsing, last-segment URL classification matching TypeScript, and `sanitizeFilename(..., urlDecode=false)` + `resolveDownloadFilename()` preserving file extensions and literal `+`/`%` in titles.
- Fixed `MainActivity.java`: preserved LAN pairing PIN across OAuth/Cloud Guide/Cloud Stream helper calls via `SharedPreferences` + `startPreservingPin()`, suppressed auto-launch intents while `AppLock` is active, required HTTP `206` + valid `Content-Range` in multi-threaded downloads (falling back to single-stream on `200` to prevent silent corruption), moved `workers.shutdownNow()` into `finally`, added manual cross-protocol (`http` ↔ `https`) redirect following with loopback SSRF protection, added 2 GB download limit & free-space check, and emitted `onServerStopped` to JS.
- Fixed `OmniFileProvider.java`: allowed `getCacheDir()` for fallback PDF handoff and properly encoded `#`/`?`/`%` in `content://` URIs via `Uri.Builder`.
- Fixed TV UI & state bugs: random persisted default pairing PIN, buffered out-of-order native progress updates, preserved `fileId` on partial patches, prevented active downloads from being evicted by the toast cap, stopped off-tab JS idle timer from killing live native servers, fixed clean filenames in Transfer's Received Files list, avoided ghost `0 B` video nodes in Downloads, and restored D-pad focus when Send-to-TV toasts auto-dismiss or close with Back/Escape.
- Fixed MV3 extension bugs: added `https://*/*` host permission & preserved `https://` addresses, rejected non-JSON HTML `200 OK` responses on both `/api/ping` and `/api/send-to-tv`, added `pingSeq` race guard, amber warning when TV requires a PIN not yet saved, serialized `appendHistory()`, guarded badge reset timer, preserved `urlInput` on Resend, and handled IPv6 default nicknames.
- Fixed CI/Release workflows: added Android Java/aapt2/d8 compile check job to `ci.yml`, wired release signing keystore secrets into `release.yml` (failing loudly on tagged releases if missing), and cached `browser-extension/package-lock.json`.

## [7.6] - 2026-12-28

### Fixed
- Complete embedded FTP server overhaul: close data socket before `226`, exact `PASV` IP + active mode (`PORT`/`EPRT`), case-safe `RNTO` with recursive copy+delete fallback, true `REST` random-access uploads, `LIST` flag parsing with standard UNIX dates, and WakeLock/WifiLock management.

## [7.1] - 2026-12-28

### Changed
- Stability and UI polish following the v7 release for Fire TV and Android TV hardware.

## [7] - 2026-12-28

### Added
- Expanded native Android TV transfer, storage analyzer, and cloud drive workflows.

## [6] - 2026-12-27

### Added
- Initial public release: offline-first 10-foot file manager, encrypted AES-256-GCM vault, PDF/SQLite/Hex viewers, media player, and LAN Web Connect server.
