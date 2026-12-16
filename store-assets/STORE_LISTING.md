# Microsoft Partner Center — Store Listing Copy

## Extension Name
`Social Peek — Private Preview Tool`

## Short Description (<= 132 chars)
`Long-press to privately preview chats and stories without triggering read receipts on Messenger, Facebook, and Instagram.`

## Detailed Description
Social Peek brings iPhone Haptic Touch–style message and story previews to Microsoft Edge.

**Features**
- **Instant Private Peek (Zero Read Receipts):** Long-press (default 350ms), Right-click, or Alt+Click any chat row or Story tile to preview recent messages, attachments, and full-res Story slides in a frosted-glass overlay without opening the thread or sending "Seen."
- **Choose Your Action on Long-Press:**
  - **Open / Watch Unseen (Stealth Mode):** Load full message history or watch all Story slides with audio while suppressing outbound read-receipt events. A live top banner shows how many read receipts were blocked and lets you exit Unseen Mode anytime.
  - **Open / Watch Normally:** Opens the chat or Story normally.
  - **Close Preview:** Dismisses without modifying read state.
- **Works Across:**
  - Messenger (`messenger.com`) chats (1-on-1 and groups)
  - Facebook (`facebook.com`) Stories
  - Instagram (`instagram.com`) Stories and Direct Messages
- **Customizable Triggers:** Adjust hold duration (200ms–700ms), toggle Long-Press / Right-Click / Alt+Click, or enable Global Unseen Mode from the toolbar popup.
- **100% Local & Private:** Zero external servers, zero analytics, zero tracking. Everything runs locally in your browser.

*Disclaimer: Social Peek is an independent, unofficial utility and is not affiliated with or endorsed by Meta Platforms, Inc.*

## Permission Justification (for Partner Center Questionnaire)
- **`storage`**: Used exclusively to save user preferences (trigger toggles, long-press hold duration, and Global Unseen Mode switches) locally in `chrome.storage.local`.
- **Content script matches (`messenger.com`, `facebook.com`, `instagram.com`)**: Required strictly to attach the long-press/right-click preview UI, read cached local thread/story state in the active tab, and block outbound read-receipt requests when the user activates Unseen Mode. No data is transmitted to any external server.

## Notes for Certification Reviewers
1. Sign in to `messenger.com`, `facebook.com`, or `instagram.com`.
2. Refresh the tab after installing so the `document_start` script initializes.
3. **Long-press** (hold left mouse button ~350ms), **Right-click**, or **Alt+Click** any chat row in the sidebar or any Story card in the Stories tray.
4. A floating preview card opens with action buttons (**Open/Watch Unseen**, **Open/Watch Normally**, **Close Preview**).
5. Hold **Shift + Right-Click** at any time to use Edge's native context menu.
6. Clicking the extension toolbar icon opens the settings popup to customize triggers or toggle Global Unseen Mode.
