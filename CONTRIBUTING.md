# Contributing to Social Peek

Contributions, bug reports, and fixes for Meta web updates are very welcome!

## Development Setup
1. Clone the repository:
   ```bash
   git clone https://github.com/ochna001/social-peek.git
   ```
2. Open `edge://extensions` or `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** pointing to the cloned folder.
3. After editing `stealth-hook.js`, `peek-ui.js`, `peek-ui.css`, or `popup.*`, click **Reload** on the extension card and refresh the target tab (`messenger.com`, `facebook.com`, or `instagram.com`).

## Code Standards
- Manifest V3 only, zero remote code, zero obfuscation.
- No `innerHTML` / `outerHTML` / `eval` — use pure DOM APIs (`createElement`, `textContent`, `replaceChildren`).
- Keep all processing 100% local in-browser with zero external network calls.
- Run `node --check stealth-hook.js peek-ui.js popup.js` before opening a pull request.
