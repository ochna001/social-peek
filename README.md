<div align="center">

<img src="./icons/icon128.png" width="76" alt="">

# Social Peek

**Long-press to peek. Open when you’re ready.**

iPhone-style previews for Messenger, Facebook Stories, Instagram Stories, Highlights and DMs on Edge, Chrome and Brave.

[**Download v1.0.1 (.zip)**](https://github.com/ochna001/social-peek/releases/download/v1.0.1/social-peek-v1.0.1.zip) · [Watch the demo](https://ochna001.github.io/social-peek/#demo) · [Install](#get-started) · [Privacy](./PRIVACY_POLICY.md)

</div>

**New in v1.0.1** — If Instagram leaves out the Story owner’s ID when you visit a profile, Social Peek can check that profile in the background. You can stay on the page.

## Take a peek

Ever get a message while you’re busy and wonder if it needs a reply right away? Hold down your mouse button on the conversation. A little preview card pops up with recent messages, photos and the unread divider. Press **Esc** to put it away.

The same gesture works on Stories. Pick how much you want to see.

- **Path A · Long-Press Peek** — Stay on the page and browse the preview card. Use the arrows to move through available Story slides.
- **Path B · Stealth Mode** — Choose **Open Unseen** or **Watch Full Story Unseen** for the full conversation or Story viewer with audio. Social Peek tries to block read receipts and Story views. The floating banner lets you check the counter or exit Stealth Mode.

Ready to reply? Choose **Open Normally** to go straight to the conversation.

## Get started

1. [Download Social Peek v1.0.1](https://github.com/ochna001/social-peek/releases/download/v1.0.1/social-peek-v1.0.1.zip) and unzip it into a folder you’ll keep.
2. Open `edge://extensions`, `chrome://extensions` or `brave://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Refresh your Messenger, Facebook or Instagram tabs. Right-click a chat or Story to try your first peek.

Already using an early build? Disable the old copy before loading this one so both copies don’t run on the same tab.

| Where | What you can preview |
| --- | --- |
| Messenger | One-on-one and group chats, unread messages and attachments, including messages Messenger has already decrypted |
| Facebook Stories | Photos, captions and video slides |
| Instagram Stories & Highlights | Current Stories and saved Highlights from a profile |
| Instagram DMs | Recent messages, photos, voice note previews and shared Reels |

## Make it yours

Hold for **350 ms**, right-click or use **Alt + Click**. Use **Shift + Right-click** for the usual browser menu. Press **Esc** or click outside the card to close it.

Open the toolbar icon to change the hold time from 200 to 700 ms, pick your shortcuts, turn on Global Unseen for chats or Stories, or hide typing indicators. The **Analytics** tab shows your activity on this device and lets you reset it.

## Why did my Instagram Story ring turn grey?

Instagram can show a grey ring after you open the full viewer in Stealth Mode. Try refreshing the page with **F5**. The color may come back.

**Here’s what I saw with two Instagram accounts.** I posted a Story on one account and used the other to try both Long-Press Peek and Watch Full Story Unseen. I checked the viewer list from the account that posted it. **The second account didn’t appear after either test.** The ring also returned to color after a refresh.

I ran this test on earlier builds. Instagram can change how it records views, so the ring color alone can’t tell you what the Story owner sees.

## Can the developer read my chats?

Social Peek has no developer server or built-in tracking service. It doesn’t send me your chats, login details or activity counts. Your browser can still ask Meta for inbox and Story data and load photos or videos from their hosts. Scripts on the same page can see previews.

Your settings and counters stay in your browser. Instagram preview caches clear on a 30-minute cycle. If you switch accounts, refresh the tab. The website uses GoatCounter for visits and selected clicks.

[Privacy policy](./PRIVACY_POLICY.md) · [Audit and repeatable tests](./audit/v1.0.1/) · [Verify the ZIP](https://ochna001.github.io/social-peek/#verify) · [SHA-256 file](./releases/social-peek-v1.0.1.zip.sha256)

[Report a bug](https://github.com/ochna001/social-peek/issues) · [Contribute](./CONTRIBUTING.md) · [MIT License](./LICENSE)

Social Peek is an independent open-source project and is unaffiliated with Meta.
