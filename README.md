# Social Peek — Private Preview Tool

An Edge / Chrome Manifest V3 browser extension that brings **iPhone Haptic Touch–style message and story previews** plus **Stealth (Unseen) Mode** to the desktop browser.

## Supported Platforms
- **Messenger (`messenger.com`)** — 1-on-1 & Group chat Peek (read-only local `ReStore` + `MWUnvaultedText`), inline attachments, `New Messages` divider, and multi-layer Stealth Mode (`ReStore` task tables, `MAWBridge`, `WebSocket`, `fetch`/`XHR`).
- **Facebook Stories (`facebook.com`)** — Full-HD multi-slide & video Story Peek (read-only GraphQL query, 0 Seen) + Watch Unseen Mode (`storiesUpdateSeenState` blocked across `fetch`/`XHR`/`sendBeacon`).
- **Instagram Stories (`instagram.com`)** — Full-HD multi-slide & video Story Peek (read-only Polaris GraphQL query, 0 Seen) + Watch Unseen Mode (`PolarisStoriesV3SeenMutation` blocked).
- **Instagram DMs (`instagram.com/direct/`)** — DM thread Peek (passive cache + read-only inbox fetch) + Open Unseen Mode.

## How to Use
- **Long-Press** (~350ms), **Right-Click** *(hold `Shift + Right-Click` for the normal browser menu)*, or **Alt + Click** any chat row or Story tile:
  1. **Top Preview Card (Path A — 0% risk of "Seen"):** Preview recent messages or Story slides locally without opening the native viewer.
  2. **Action Sheet (Choose your option):**
     - **Open / Watch Unseen (Stealth Mode):** Opens the full thread or Story while blocking outbound read-receipt events, with a live floating banner showing blocked count.
     - **Open / Watch Normally:** Opens normally.
     - **Close Preview:** Dismisses cleanly.

## Quick Download & Install (Edge / Chrome)
1. **Download the extension zip:** [social-peek-v1.2.0.zip](https://github.com/ochna001/social-peek/raw/main/releases/social-peek-v1.2.0.zip)
2. Unzip the downloaded file into a folder.
3. Open `edge://extensions` (or `chrome://extensions`) and enable **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder.
5. Refresh any open `messenger.com`, `facebook.com`, or `instagram.com` tabs.

## Privacy
See [PRIVACY_POLICY.md](./PRIVACY_POLICY.md). Everything runs **100% locally** in your browser — zero external servers, zero analytics, zero tracking.

*Disclaimer: Independent, unofficial tool; not affiliated with or endorsed by Meta Platforms, Inc.*
