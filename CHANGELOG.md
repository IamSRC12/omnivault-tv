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
