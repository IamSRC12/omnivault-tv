# Changelog

All notable changes to **OmniVault TV** are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Vitest unit tests covering formatting, media/archive classification, hashing helpers, PRNG determinism, and PDF generation.
- Weekly Dependabot updates for npm, Gradle, and GitHub Actions.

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
