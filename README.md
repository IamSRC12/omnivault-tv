<div align="center">

<img src="assets/banner.svg" alt="OmniVault" width="100%" />

**A 10-foot, offline-first file manager, media player, encrypted vault, in-app browser, and LAN transfer suite built for Fire TV and Android TV — with zero demo data, real native filesystem/app integration, and real client-side engines.**

<p>
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/Vite-7-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 7" />
  <img src="https://img.shields.io/badge/Platform-Fire%20TV%20%7C%20Android%20TV-3DDC84?style=flat-square&logo=android&logoColor=black" alt="Android TV / Fire TV" />
  <img src="https://img.shields.io/badge/Offline--First-100%25-E5A952?style=flat-square" alt="Offline-First" />
  <img src="https://img.shields.io/badge/License-MIT-FFFFFF?style=flat-square" alt="MIT License" />
  <a href="https://github.com/IamSRC12/omnivault-tv/actions/workflows/ci.yml"><img src="https://github.com/IamSRC12/omnivault-tv/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/IamSRC12/omnivault-tv/releases/latest"><img src="https://img.shields.io/github/v/release/IamSRC12/omnivault-tv?style=flat-square" alt="Latest Release" /></a>
</p>

[Screenshots](#screenshots) · [Quick Start](#quick-start) · [Download Release](https://github.com/IamSRC12/omnivault-tv/releases/latest) · [Changelog](CHANGELOG.md) · [Architecture](#architecture) · [Remote Controls](#laptop-as-tv-remote) · [Engines](#real-client-side-engines)

</div>

---

## Screenshots

Captured directly from a live **Amazon Fire TV Stick (`AFTSS`, 1920×1080)**:

| Home | Files & Multi-Select |
|---|---|
| ![OmniVault Home](docs/screenshots/home.png) | ![OmniVault Files Multi-Select](docs/screenshots/files-multiselect.png) |

| Native Long-Press Context Menu | PDF Viewer (Original / Night, Fitted, ◀/▶ Paging) |
|---|---|
| ![OmniVault Context Menu](docs/screenshots/context-menu.png) | ![OmniVault PDF Viewer](docs/screenshots/pdf-viewer.png) |

| Music Player (Auto-Detect + 10-Band EQ + Volume) | Storage Analyzer (Largest → Smallest) |
|---|---|
| ![OmniVault Music Player](docs/screenshots/music-player.png) | ![OmniVault Storage Analyzer](docs/screenshots/storage-analyzer.png) |

| Web Connect (LAN HTTP `:8088` + QR + Two-Step PIN) | In-App Browser (Overscan Safe + `≡` Menu + Scroll Mode) |
|---|---|
| ![OmniVault Web Connect](docs/screenshots/web-connect.png) | ![OmniVault Browser](docs/screenshots/browser.png) |

| Apps Manager (Real Permissions & Backup) | Permissions (Fire OS / Android) |
|---|---|
| ![OmniVault Apps Manager](docs/screenshots/apps.png) | ![OmniVault Permissions](docs/screenshots/settings-permissions.png) |

## Why OmniVault

Most TV file managers bury basic actions behind mouse-only dialogs, ads, cloud trackers, or laggy blur effects that choke 2 GB Fire TV sticks. OmniVault TV takes the opposite route: **everything runs locally in a single HTML bundle**, every screen is designed for D-Pad navigation from 10 feet away, and heavy file operations use real in-browser cryptographic, database, archive, and PDF engines instead of fake stubs.

- **Dual build modes** — Single-file offline web build (`npm run build` via `vite-plugin-singlefile`) and code-split APK bundle (`npm run build:apk` served from `https://appassets.omnivault.local` inside `MainActivity.java` with HTTP `Range` streaming for `/__local`).
- **Tuned for Fire TV & Mi TV hardware** — Async 4-thread native `ioPool`, Android `MediaStore` scanner, CSS containment, `React.lazy()` tab/viewer splitting, and three surface tiers (*Cached Mica*, *Liquid Glass capped at 20px*, *Solid OLED*).
- **Keyboard = TV remote** — Full laptop-as-TV-remote parity with short-press OK vs 450 ms long-press context menu (complete with live hold-ring HUD), plus native `AlertDialog` + `EditText` (`OmniVaultNative.promptText`) for editing OAuth fields on Fire TV remotes.

## Feature Overview

| Tab | What it does |
|---|---|
| **Home** | Classic Bento resume hero, internal/USB storage cards, quick tiles, and alternate Commander / Transfer layouts. |
| **Files** | Single- or dual-pane Commander with windowing (`>60` rows), multi-select, tree expansion, internal/USB/LAN mounts, live **WebDAV / Nextcloud / ownCloud** & multi-account **Google Drive / OneDrive / Dropbox** drives (direct CDN/proxy video streaming & native 64 KB disk downloads that open immediately), ZIP creation/extraction, checksums, and PIN-locked AES-256-GCM **Vault**. |
| **Media** | Instant `MediaStore`-indexed video & audio library (async, cached), full-screen OSD video player, **VLC-for-Android-TV Audio & Subtitle track dialogs** (radio selection, `±50ms` delay, `.srt/.vtt/.ass/.sub` file picker, live size/color), 10-band EQ, Web Audio processing, persistent music bar, and seek/skip shortcuts. |
| **Storage Manager** | Defaults to **Largest Items** (strictly descending files, folders, and installed apps on internal storage) with filter pills, proportional size bars, per-item Delete/Uninstall/Disable/Inspect modals, Disk Map, and Clean-up Buckets. |
| **Transfer** | **Real LAN Web Connect HTTP server** (`0.0.0.0:8088+`, **up to 2 GB streaming uploads**, real IPv4 detection, QR + PIN, Received Files panel with direct **`Install`** / **`Open`** buttons), **embedded passive FTP Server** (`FtpServer.java`, port `2121`, `/storage/emulated/0` root, path-traversal jail, anonymous or login auth, QR URL & live activity log), and **expandable multi-account Cloud Drives** (Google Drive Desktop App root loopback & Web App OAuth, OneDrive QR Device Code, Dropbox PKCE, plus Phone QR AI-guided setup that sends Nickname + Client ID + Secret straight to TV). |
| **Downloader** | Shortcode launcher, real direct-URL `fetch()` check, multi-segment download queue, link sniffer, and **real in-app Android TV WebView browser** (`BrowserActivity`: D-Pad virtual cursor, host-based ad-blocker, automatic `DownloadListener` handoff). |
| **Apps** | Installed app manager (async `getInstalledPackages(0)`), APK inspector, sideload installer flow, native `ACTION_DELETE` uninstall trigger, and batch uninstall confirmation. |
| **Settings** | 8 theme presets (Obsidian, AMOLED, Slate, Espresso, Nord, Dynamic, Light, Paper), 3 surface modes, offline gradients/custom wallpapers, contrast guard, RTL, units, PIN lock, and remote skin toggle (Fire TV / Mi TV, laptop web only — `RemoteHud` is 100% removed in the TV APK via `VITE_APK=1`). |

Built-in viewers inside **Files**: **PDF reader** (`pdfjs-dist` with inline worker), **SQLite inspector** (`sql.js` WebAssembly), **Hex viewer** with offset jump & ASCII/hex search, and media previewer.

## Architecture

```mermaid
flowchart LR
  subgraph PC["PC Browser (Chrome / Brave / Edge)"]
    EXT["Send-to-TV MV3 Extension\n(Context Menu + Popup)"]
    HIST["Local History & Multi-TV\n(chrome.storage.local)"]
    EXT --- HIST
  end

  subgraph LAN["Zero-Cloud Local LAN (:8088)"]
    PING["GET /api/ping\ndevice · version · pinRequired"]
    BEAM["POST /api/send-to-tv\nX-Pin / JSON url · type · title"]
  end

  subgraph TV["OmniVault TV (Fire TV / Android TV)"]
    WCS["WebConnectServer.java\n(Pure-Java HTTP + CORS + PIN)"]
    ROUTE{"Smart Auto-Router"}
    MEDIA["Media Player\n(Auto: toast · Play: instant)"]
    PDF["PDF Cache + Intent\n(Built-in / FireTV-PDF-Viewer)"]
    APK["Multi-Thread Downloader\n→ Package Installer Intent"]
    DL["Downloader Queue\n(4-Thread HTTP Range)"]
    TOAST["10-Foot Liquid Glass Toast\n(D-Pad Quick Action)"]
    UI["React 19 Core\n(Settings · Transfer · Files · Vault)"]
  end

  EXT -->|"1. Status Check"| PING
  EXT -->|"2. 1-Click Beam"| BEAM
  PING --> WCS
  BEAM --> WCS
  WCS --> TOAST
  WCS --> ROUTE
  ROUTE -->|"video"| MEDIA
  ROUTE -->|"pdf"| PDF
  ROUTE -->|"apk"| APK
  ROUTE -->|"download / fallback"| DL
  WCS <--> UI
  TOAST --> UI
```

### Send to TV (Zero-Cloud Browser Extension)

Right-click any video link, `<video>`/`<audio>` element, PDF, APK, or webpage in Chrome, Brave, or Edge and beam it straight to `OmniVault TV` over your local Wi-Fi — zero cloud servers, zero remote typing.

1. Turn on **Transfer → Web Connect** on `OmniVault TV` (optional 4-digit pairing PIN toggle lives in **Settings → Security**, default ON).
2. Load `browser-extension/dist/` unpacked at `chrome://extensions` (or `edge://extensions` / `brave://extensions`) — or grab `OmniVault-SendToTV-Extension.zip` from Releases.
3. Add your TV IP:port (e.g. `192.168.1.45:8088`) and PIN in the extension popup, confirm the live green `/api/ping` dot, and right-click any link → **Send to OmniVault TV**.

Build the extension from source:

```bash
cd browser-extension
npm install
npm test
npm run build
```

### Repository Layout

```text
├── src/
│   ├── App.tsx                 # Root shell, AppLock, focus lifecycle, drag-and-drop ingest
│   ├── index.css               # Tailwind v4 tokens, self-hosted variable fonts, 10-foot rem scale
│   ├── components/
│   │   ├── Chrome.tsx          # Header, Liquid Glass nav pills, Remote/Volume/Hold-Ring HUDs
│   │   ├── Analyzer.tsx        # Storage usage analyzer screen
│   │   └── ui.tsx              # Buttons, modals, segmented controls, PIN pad, QR generator
│   ├── files/
│   │   ├── viewers.tsx         # PDF (pdfjs), SQLite (sql.js), Hex, image & text viewers
│   │   ├── dialogs.tsx         # Action menus, ZIP writer, rename/move/hash dialogs
│   │   └── jobs.tsx            # Background file operation queue
│   ├── media/
│   │   ├── VideoPlayer.tsx     # Full-screen TV OSD video player + Web Audio chain
│   │   └── engine.ts           # Playback controller & AudioContext lifecycle
│   ├── lib/
│   │   ├── dpad.ts             # Spatial focus engine + 450ms Enter hold state machine
│   │   ├── cloud.ts            # Real WebDAV PROPFIND + BYO OAuth Drive/OneDrive/Dropbox client
│   │   ├── vfs.ts              # VFS tree, cloud mounts & ZIP archive ingestion
│   │   ├── store.ts            # Lightweight useSyncExternalStore state primitive
│   │   ├── theme.ts            # 8 presets, surface tiers, wallpapers, contrast guard
│   │   └── util.ts             # Formatting & MD5 / SHA-1 / SHA-256 hashing
│   └── tabs/                   # Home, Files, Media, Transfer, Downloader, Apps, Settings
├── browser-extension/          # Zero-cloud MV3 Send-to-TV extension (Chrome/Brave/Edge)
├── android/                    # Native Android TV / Fire TV wrapper (MainActivity, BrowserActivity, WebConnectServer, FtpServer)
├── .env.example                # Optional BYO OAuth Client IDs & VITE_APK flag (zero secrets)
├── assets/banner.svg           # Vector hero banner
├── start.bat                   # One-click Windows offline launcher
└── .github/workflows/          # CI (TV + extension tests/builds) & Release (APK + Extension ZIP + SHA256SUMS)
```

## Laptop-as-TV-Remote

Test and operate the entire 10-foot interface from a laptop keyboard with full Fire TV and Mi TV remote parity (or click the on-screen floating remote HUD):

| Key | Remote Equivalent | Behavior |
|---|---|---|
| `↑` `↓` `←` `→` | D-Pad | Spatial focus navigation. `←`/`→` on the top nav switches tabs instantly; `↓` enters tab content; `↑` lifts back to the active tab pill. |
| `Enter` (tap `< 450ms`) | OK / Select | Opens or activates the focused item. Passes through natively inside Cursor Mode and when waking a hidden video OSD. |
| `Enter` (hold `≥ 450ms`) | Long-press OK / Menu | Draws the live hold-ring HUD and opens the contextual Action Menu. Preserves multi-selection when held on a checked row. |
| `Esc` / `Backspace` | Back | Closes overlays, lifts focus from tab content to the top nav bar, or returns to Home (outside text inputs). |
| `M` / `ContextMenu` | Menu (`≡`) | Opens the contextual Action Menu directly. |
| `Space` / `P` / `MediaPlayPause` | Play / Pause | Toggles media playback (or activates focused button when idle). |
| `[` or `,` / `MediaRewind` | Rewind (`<<`) | Seeks backward. |
| `]` or `.` / `MediaFastForward` | Fast Forward (`>>`) | Seeks forward. |
| `H` | Home | Jumps back to the Home tab hero. |
| `-` / `_` and `=` / `+` | Volume − / + | Adjusts volume in 5% steps with live Volume HUD. |
| `Tab` | Switch Pane | Switches active pane in Dual-Pane Commander (`Files`). |

## Real Client-Side Engines

Zero mock parsers or remote APIs — all heavy lifting happens locally in TypeScript and WebAssembly:

| Package | Role in OmniVault TV |
|---|---|
| `pdfjs-dist` | In-app PDF rendering using an inline worker bundle (zero external worker URLs). |
| `sql.js` | Real WebAssembly SQLite database browser with live SQL query execution inside **Files**. |
| `@noble/hashes` | Cryptographic MD5, SHA-1, SHA-256 file checksums plus **Argon2id** key derivation for the Vault. |
| `@noble/ciphers` | Authenticated **AES-256-GCM** encryption/decryption for Vault items. |
| `@zip.js/zip.js` | Streaming ZIP archive reading, extraction, and creation (`ZipReader` / `ZipWriter`). |
| `qrcode` | Local QR code matrix generation for LAN transfers with no third-party QR image servers. |
| `@fontsource-variable/*` | Self-hosted *Plus Jakarta Sans* and *JetBrains Mono* variable fonts bundled offline. |

## Quick Start

### Option 1 — Download the Release (`OmniVault-TV.apk`)

Grab the latest pre-built APK from **[Releases → Latest](https://github.com/IamSRC12/omnivault-tv/releases/latest)**.

#### Sideload onto Fire TV / Android TV via ADB

```bash
adb connect <YOUR_TV_IP>:5555
adb install -r OmniVault-TV.apk
```

Launch **OmniVault** from your TV app drawer (declared with both `LEANBACK_LAUNCHER` and `LAUNCHER` intents; `touchscreen`, `wifi`, and `leanback` are marked optional so it installs cleanly on Fire TV Stick, Android TV, Ethernet-only boxes, phones, and emulators).

#### Optional Cloud OAuth Setup

**WebDAV / Nextcloud / ownCloud** works out of the box with zero configuration. For **Google Drive / OneDrive / Dropbox**, add one or more accounts directly inside *Transfer → LAN & Cloud* (either scan the Phone QR AI-guided setup to send Account Name + Client ID + optional Secret straight to the TV, or tap **Edit** with your TV remote). Public release APKs are always built with no local `.env` so zero personal credentials are bundled.

#### Build the TV APK (Code-Split, Remote-Free)

```powershell
npm run build:apk
.\android\build-apk.ps1
```

#### Run locally on Windows

Double-click `start.bat` — it serves the offline production bundle locally at `http://127.0.0.1:4173` and opens it in your browser.

### Option 2 — Build from Source

```bash
git clone https://github.com/IamSRC12/omnivault-tv.git
cd omnivault-tv
npm install
npm run dev          # Dev server with HMR
```

Production type-check & single-file build:

```bash
npx tsc --noEmit
npm run build        # Outputs self-contained dist/index.html
```

## Zero Anti-Patterns Manifesto

1. **Zero external CDNs or tracking** — No `fonts.googleapis.com`, no remote stock photo URLs, no telemetry beacons.
2. **Zero fake engines** — PDFs, SQLite databases, ZIP archives, SHA/MD5 hashes, QR codes, and AES-256-GCM Vault entries execute via real audited libraries.
3. **Zero mouse-only traps** — Every action is reachable with a 5-button TV D-Pad + Back.
4. **Zero glass bloat on budget silicon** — Default *Cached Mica* and optional *Solid OLED* modes keep 1080p scrolling smooth on 2 GB sticks; *Liquid Glass* blur is explicitly capped at `20px`.
5. **Zero runtime crashes from stale closures** — Multi-select long-press, native Enter passthrough, and overlay focus scopes are explicitly guarded and type-checked in strict TypeScript.

## License

MIT © 2026 [IamSRC12](https://github.com/IamSRC12)
