# OmniVault Send to TV (MV3 Browser Extension)

Zero-cloud Chrome / Brave / Edge Manifest V3 extension for beaming direct video links, PDFs, APKs, or webpages straight to **OmniVault TV** over your local Wi-Fi.

## Load Unpacked

1. Build (or extract `OmniVault-SendToTV-Extension.zip`):
   ```bash
   npm install
   npm test
   npm run build
   ```
2. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`).
3. Enable **Developer mode** and click **Load unpacked** → select `browser-extension/dist/`.
4. On your Fire TV / Android TV, open **OmniVault TV → Transfer → Web Connect** and enable the local HTTP server (`:8088`).
5. Click the extension icon, enter your TV's IP:port (and 4-digit pairing PIN if enabled), and verify the green `/api/ping` status dot.

## Features

- **Right-click context menu** on links, `<video>`/`<audio>` elements, and pages:
  - *Send to OmniVault TV → Auto (Smart Route)*
  - *Play on TV Now*
  - *Download on TV*
- **Multi-TV support** with live green/red `/api/ping` check (shows device name, OmniVault version, and PIN status).
- **Manual URL paste box** with 1-click *Use Current Tab*.
- **Recent Sends (Last 10)** with 1-click **Resend**.
