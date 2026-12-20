# Social Peek 1.0.1 privacy audit

20 December 2026 · Project self-review assisted by Codex · [Source](https://github.com/ochna001/social-peek/tree/v1.0.1) · [Privacy policy](../../PRIVACY_POLICY.md)

**The review found no automatic transfer of conversations, credentials or usage counters to the developer.** The extension still uses signed-in Meta requests and loads media from URLs supplied by the page. These requests can identify what you viewed. This project review provides no independent certification or guarantee of anonymity.

## Two-account Instagram test

The developer tested earlier builds with two Instagram accounts. One account posted a Story. The other used both Long-Press Peek (Path A) and Watch Full Story Unseen (Path B). The developer reported that the second account did not appear in the Story owner’s viewer list after either test. The grey ring returned to color on refresh.

The exact earlier build numbers were not recorded here. The v1.0.1 tests below use simulated pages. They do not repeat the live two-account test.

## Instagram profile recovery

Only after the existing lookups fail to identify an Instagram Story owner, the extension can make one signed-in GET for the matching profile on Instagram. It reads embedded JSON as text, rejects redirects and leaves the tab in place. The returned page is never rendered. No developer service is involved. When the page lacks usable data, the earlier fallback remains.

## Extension review

| Area | Finding |
| --- | --- |
| Page communication | [Page hook](../../stealth-hook.js) and [preview UI](../../peek-ui.js) send to the exact page origin and check the sender window and origin. A same-page listener still observed the synthetic DM. |
| Retention | The Instagram maps clear together on a 30-minute cycle. Detected changes to ds_user_id or c_user clear cached data, reset individual Stealth selections and dismiss the preview. Earlier requests are checked against account changes before returning results. The test covered an Instagram cookie change during an inbox request. |
| Reporting | [Shared diagnostics](../../diagnostics.js) includes the manifest version, platform and a fixed set of diagnostic codes. The test verified that arbitrary warning text and unknown check IDs were excluded. Opening the link sends those permitted fields to GitHub before submission. |
| Local statistics | Writes retain aggregate counters for four supported categories, up to 14 daily buckets and a start date rounded to local midnight. The test found no synthetic message text in extension storage. It also verified that an unknown category was ignored. Existing counters are normalized on the next write. |
| Logging and controls | Routine console output was removed. Labels describe receipt blocking as best effort. The manifest retains the storage permission and the same supported sites. |

## What remains visible

- A DM preview can still retrieve up to 30 conversations with up to 20 messages each. Stories may use authenticated GraphQL, tray and username requests. Media URLs can point to other hosts. The test observed an attempted request to a synthetic external avatar host.
- Scripts running on the same page can observe preview messages and the visible card. Existing title-based DM matching can still select the wrong thread when names overlap. No private channel or matching changes were made.
- Dismissing the card does not immediately clear the cache. An open card can outlast the cache cycle. Background tabs can delay timers. Account detection depends on readable cookies. Reload after switching accounts. The extension cannot clear Meta’s own records or browser media caches.
- The separate website uses GoatCounter. The installed extension contains no GoatCounter script.

## Verify the release

Use [social-peek-v1.0.1.zip](../../releases/social-peek-v1.0.1.zip) and the [checksum file](../../releases/social-peek-v1.0.1.zip.sha256). The automatically generated GitHub source archives have different hashes. Follow the [platform-specific commands](https://ochna001.github.io/social-peek/#verify).

```text
34cb9fbcd4acc1ae732078ab39a8126855a7bab1ba4528e903eb6ba798801d09
```

The release contains 14 files, including the updated policy. Compare each extracted file to the same path in the v1.0.1 tag using Git's stored bytes. Windows checkouts may convert line endings. The checksum identifies the file and cannot independently authenticate the publisher.

## Repeat the browser tests

Save [profile_recovery.py](./profile_recovery.py), [verify.py](./verify.py) and the reviewed ZIP in the same folder. Run from that folder in a fresh Python environment.

```sh
python -m pip install playwright
python -m playwright install chromium
python verify.py
python profile_recovery.py
```

[General results](./results.txt) · [Profile recovery results](./profile_results.txt)

Place the original v1.0.0 ZIP alongside v1.0.1 for the optional comparison. The navigation fixture simulates two failed searches after opening a profile from the feed. The test checks the requested ID and whether the full viewer opened.

The script checks the hash before extraction, uses a temporary Chromium profile and intercepts HTTPS requests with synthetic responses. The v1.0.1 ZIP passed the common cases for shortcuts, offline cached text, fallback cards, simulated Messenger reads, Facebook captions, Instagram Story and Highlight slide navigation, popup settings, counters and selected fetch receipt filters. The new build also passed the privacy checks above. Expiry was simulated by advancing the page clock.

No live accounts were used. Selecting a media URL does not test playback. These tests do not establish live site compatibility, encrypted chat delivery, all WebSocket or typing signals, or server-side receipt state.
