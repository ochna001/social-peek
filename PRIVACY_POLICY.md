# Social Peek privacy policy

Updated 20 December 2026 for version 1.0.1

Social Peek runs in your browser. The extension has no developer backend or remote analytics. It does not automatically send the developer your messages, stories, account credentials or usage statistics. **It can contact Meta and media hosts when you preview content.**

## What the extension can read

On messenger.com, facebook.com and instagram.com, including their www sites, Social Peek can read data available to your signed-in tab. This includes names, account and conversation identifiers, messages that Messenger has already decrypted, attachments, stories and media URLs. It can read session identifiers and request tokens to retrieve content from Meta.

Scripts start when a supported page loads. They inspect network activity to cache Instagram responses and identify typing, read and story-view signals. Stealth Mode tries to block recognized signals. Blocked counts cannot confirm what Meta received.

## What leaves your browser

- **Meta** receives authenticated requests that can include cookies, request tokens, usernames and story identifiers. A single Instagram DM preview can request up to 30 inbox conversations with up to 20 messages each. Facebook and Instagram previews can also request story data. If the usual lookups cannot identify the Story owner on an Instagram profile, Social Peek can request the same profile page once to find the missing ID without reloading your tab.
- **Media hosts** receive requests for avatars, photos, videos or attachments. This can expose your IP address and the requested media URL, even when message text is cached.
- **GitHub** receives the installed version, platform name and predefined diagnostic codes in the URL when you open a report, before you submit it. The extension excludes free-form warnings. Submitted issues are public. Review the draft and remove sensitive details.

## What stays on your device

Preview data can remain in tab memory after dismissal. Extension messages target the current site origin. Other scripts on that page can still read previews. Reload or close the tab to discard the extension’s page cache. This does not clear the browser’s media cache or Meta’s records.

Instagram preview caches clear together on a 30-minute cycle, subject to background timer delays. Open cards can stay visible longer. A detected account cookie change clears cached previews, dismisses the card and resets per-chat and per-story selections. Global settings persist. Detection depends on a readable account cookie. Reload the tab after switching accounts.

The extension uses `chrome.storage.local` for preferences, a start date, lifetime totals, per-platform counts and up to 14 daily activity buckets. It does not save a message archive there. You can reset counters in the popup or remove the extension to clear its local storage.

## Website and downloads

The project website uses GoatCounter for page views and selected button clicks. It requests public repository statistics from GitHub. GitHub hosts the site, source and downloads. These services are separate from the installed extension.

## Verification and contact

The [project privacy audit](https://github.com/ochna001/social-peek/tree/main/audit/v1.0.1) includes a reproducible test and its limits.

For questions, [open a GitHub issue](https://github.com/ochna001/social-peek/issues). Please leave out messages, cookies, tokens and personal screenshots.
