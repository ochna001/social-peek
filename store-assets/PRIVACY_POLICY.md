# Privacy Policy — Social Peek

**Effective Date:** December 16, 2026

## Summary
**Social Peek** processes everything **100% locally inside your browser**. We do **not** collect, transmit, sell, or store any personal data, messages, stories, browsing history, or account credentials on external servers.

## What Data the Extension Accesses Locally
To render private message and story previews on `messenger.com`, `facebook.com`, and `instagram.com`, the extension reads the following data **strictly in-memory inside your active browser tab**:
- **Cached conversation & story data** already loaded in your authenticated browser session (e.g., recent message text, contact display names, story media URLs).
- **Outbound read-receipt network requests** (WebSocket frames, `fetch`, `XMLHttpRequest`, and `sendBeacon`) solely to suppress read-receipt signals when you enable Unseen/Stealth Mode.
- **Extension settings** (trigger preferences, hold duration, and global stealth toggles), saved locally via `chrome.storage.local` on your device.

## Data Transmission & Third-Party Sharing
- **Zero external servers:** Social Peek has no backend server, no analytics, no crash-reporting SDKs, and no third-party trackers.
- **No data sharing:** No user data is ever transmitted off your device or shared with any third party.
- **No remote code:** All executable code is bundled locally within the extension package.

## Data Retention & Deletion
- Message and story previews exist only in temporary tab memory and are cleared immediately when you close the preview or refresh/close the tab.
- Local preferences stored in `chrome.storage.local` are removed automatically when you uninstall the extension (or clear extension storage in Edge settings).

## Disclaimer
Social Peek is an independent, unofficial browser extension and is not affiliated with, endorsed by, or sponsored by Meta Platforms, Inc.

## Contact
If you have questions about this privacy policy, open an issue on the extension's repository or contact the developer listed on the Microsoft Edge Add-ons store page.
