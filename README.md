<div align="center">

![Social Peek — iOS Long-Press Peek & Unseen Mode for Messenger, Facebook Stories & Instagram](./store-assets/social-preview-1280x640.png)

# Social Peek — Private Message & Story Preview Extension

**iPhone Haptic Touch–style long-press previews and Unseen (Stealth) Mode for Messenger, Facebook Stories, Instagram Stories, and Instagram DMs on Edge, Chrome, and Brave.**

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-0084ff?style=for-the-badge)](./manifest.json)
[![Version](https://img.shields.io/badge/Version-1.4.2-a033ff?style=for-the-badge)](https://github.com/ochna001/social-peek/releases)
[![Browsers](https://img.shields.io/badge/Edge%20%7C%20Chrome%20%7C%20Brave-Supported-10b981?style=for-the-badge)](#quick-download--install)
[![Privacy](https://img.shields.io/badge/100%25%20Local-Zero%20Tracking-34d399?style=for-the-badge)](./PRIVACY_POLICY.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)](./LICENSE)

![Repo Views](https://komarev.com/ghpvc/?username=ochna001-social-peek&label=Repo%20Views&color=0084ff&style=for-the-badge)
[![Total Downloads](https://img.shields.io/github/downloads/ochna001/social-peek/total?style=for-the-badge&color=10b981&label=Downloads)](https://github.com/ochna001/social-peek/releases)
[![GitHub Stars](https://img.shields.io/github/stars/ochna001/social-peek?style=for-the-badge&color=f59e0b&label=Stars)](https://github.com/ochna001/social-peek/stargazers)

[Download v1.4.2 (.zip)](https://github.com/ochna001/social-peek/raw/main/releases/social-peek-v1.4.2.zip) · [Watch Demo](https://ochna001.github.io/social-peek/#demo) · [Live Landing Page](https://ochna001.github.io/social-peek/) · [Features](#supported-platforms--features) · [How It Works](#how-it-works-under-the-hood) · [FAQ](#frequently-asked-questions) · [Privacy Policy](./PRIVACY_POLICY.md)

</div>

---

## Why Social Peek?

Want to **preview Messenger messages without sending "Seen"**, **watch Facebook Stories anonymously**, or **view Instagram Stories and DMs without triggering read receipts** on desktop?

Most "unseen" extensions blindly block network requests (which breaks chat loading or leaks read receipts through Messenger’s local `persisted_queue`). **Social Peek** brings iOS Haptic Touch ("Peek & Pop") to desktop Chromium browsers with **two complementary privacy modes** on every long-press:

1. **Instant Local Peek (Path A — 0% chance of "Seen"):** Long-press (~350ms), Right-click, or Alt+Click any chat row or Story tile to preview recent messages, photos, videos, and captions inside a frosted-glass iOS card—without ever opening the native thread or Story viewer.
2. **Stealth / Unseen Mode (Path B — Full History & Audio):** From the long-press action sheet, choose **Open / Watch Unseen** to load older history or watch full multi-slide Stories with audio while suppressing outbound read receipts, complete with a live floating **blocked-receipts banner**.

---

## Supported Platforms & Features

| Platform | Instant Zero-Seen Peek (Path A) | Stealth / Unseen Mode (Path B) | Block Typing Indicator | Multi-Slide Video & Media |
| :--- | :---: | :---: | :---: | :---: |
| **Messenger Web** (`messenger.com`) — 1-on-1 & Group Chats | ✅ Local `ReStore` + Unvault | ✅ `ReStore` tasks + `MAWBridge` + WS | ✅ Yes | ✅ Images, PDFs, links |
| **Facebook Stories** (`facebook.com`) | ✅ Read-only Content GraphQL | ✅ Blocks `storiesUpdateSeenState` | — | ✅ Full-HD photos & MP4 |
| **Instagram Stories** (`instagram.com`) | ✅ Read-only Polaris GraphQL | ✅ Blocks `PolarisStoriesV3SeenMutation` | — | ✅ Full-HD photos & MP4 |
| **Instagram DMs** (`instagram.com/direct/`) | ✅ Passive inbox cache + read-only API | ✅ Blocks `/direct_v2/.../seen` + WS | ✅ Yes | ✅ Photos, voice, Reels |

---

## Quick Download & Install

Works on **Microsoft Edge**, **Google Chrome**, **Brave**, **Arc**, **Opera**, and **Vivaldi** (any Chromium browser supporting Manifest V3):

1. **Download the release zip:** [**social-peek-v1.4.2.zip**](https://github.com/ochna001/social-peek/raw/main/releases/social-peek-v1.4.2.zip)
2. Unzip the archive into any permanent folder on your computer.
3. Open `edge://extensions` (or `chrome://extensions`) and enable **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder.
5. **Refresh** any already-open `messenger.com`, `facebook.com`, or `instagram.com` tabs so the `document_start` hooks attach cleanly.

---

## Controls & Shortcuts

| Action | Result |
| :--- | :--- |
| **Hold Left-Click (~350ms)** on a chat row or Story | Opens the iOS Peek card + action menu (configurable 200ms–700ms) |
| **Right-Click** on a chat row or Story | Instant iOS Peek card + action menu |
| **Shift + Right-Click** | Opens the browser's normal native context menu |
| **Alt + Click** | Instant zero-delay Peek |
| **Esc** or click outside | Closes the preview cleanly without marking anything Seen |
| **Toolbar Icon** | Switch between **Controls** (triggers, hold duration, Global Unseen toggles) and **Analytics** (local lifetime peeks, Seen blocked, 7-day activity chart & per-platform breakdown) |

---

## How It Works Under the Hood

Social Peek is **100% open-source, readable JavaScript**—zero obfuscation, zero external servers, zero telemetry:

- **Meta-Update Watchdog & Self-Diagnostics:** Live hook health checks verify `ReStore`, `MWUnvaultedText`, `MAWBridge`, `WebSocket`, `RelayFBEnvironment`, and Story GraphQL modules before you enter Stealth Mode, warn you if text remains vaulted or a query fails, alert via an amber banner if 0 read receipts are intercepted after 6 seconds, and offer a 1-click pre-filled GitHub issue button (zero personal data).
- **Messenger Web (LightSpeed / E2EE):**
  - **Path A** runs a strictly `'readonly'` transaction against Messenger’s already-unlocked in-memory `ReStore` database (`messages`, `threads`, `participants`, `contacts`, `attachments`), unvaulting text cleanly via Messenger's own `MWUnvaultedText.getMWUnvaultedText`. Because the UI never navigates to the thread, nothing is ever written to `persisted_queue`.
  - **Path B** guards all four outbound read-receipt layers before tasks hit disk or the wire: `ReStore` write transactions (`pending_tasks`, `pending_fire_and_forget_tasks`, `e2ee_tasks`), `MAWBridge` (for E2EE threads), `WebSocket.prototype.send`, and `fetch`/`XMLHttpRequest`.
- **Facebook Stories:**
  - **Path A** reads cached Relay records from `RelayFBEnvironment` and queries `StoriesSuspenseContentPaneRootWithEntryPointQuery` read-only using Relay's live `providedVariables`—never firing `storiesUpdateSeenStateMutation`.
  - **Path B** intercepts `storiesUpdateSeenState` mutations across `fetch`, `XMLHttpRequest`, and `navigator.sendBeacon`.
- **Instagram Stories & DMs:**
  - **Path A** passively caches tray/inbox responses and queries `PolarisStoriesV3ReelPageStandaloneQuery` / read-only `direct_v2/inbox` without triggering any seen mutation.
  - **Path B** intercepts `PolarisStoriesV3SeenMutation`, `/api/v1/stories/reel/seen`, `/direct_v2/threads/.../seen`, and WebSocket `mark_seen` / `indicate_activity` frames.

---

## Frequently Asked Questions

### Does Social Peek send any of my messages or cookies to an external server?
**No.** Everything runs 100% locally inside your browser tab. There is no backend server, no analytics, and no third-party tracking. See [PRIVACY_POLICY.md](./PRIVACY_POLICY.md).

### Why did an Instagram Story ring turn grey locally when using "Watch Full Story Unseen"?
Instagram’s web app optimistically turns the ring grey in local tab memory as soon as a slide renders, even though Social Peek blocked `PolarisStoriesV3SeenMutation` from reaching Instagram's servers. Refreshing the page (`F5`) shows the real server state (the colorful ring returns). Staying inside the **Long-Press Peek card (Path A)** never triggers the local grey ring at all.

### Does this work on End-to-End Encrypted (E2EE) Messenger chats?
**Yes.** Because Messenger Web decrypts E2EE messages into its live in-memory `ReStore` database for your active browser session, Social Peek reads them locally in read-only mode and guards E2EE read receipts via `e2ee_tasks` and `MAWBridge`.

### Can I still reply or mark a chat as read normally?
**Yes.** Either choose **Open Normally** from the long-press menu, or click **Exit Unseen** on the floating green Stealth banner whenever you are ready to reply.

---

## Disclaimer & License

Released under the [MIT License](./LICENSE).

*Social Peek is an independent, unofficial open-source browser extension provided strictly for personal and educational use. It is not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc. (Facebook, Messenger, or Instagram). Use responsibly and at your own discretion.*

![](https://ochna.goatcounter.com/count?p=/github-repo&t=Social+Peek+GitHub+Repo)
