# Contributing to Social Peek

Contributions, bug reports, and fixes for Meta web updates are very welcome!

## Development Setup
1. Clone the repository:
   ```bash
   git clone https://github.com/ochna001/social-peek-extension.git
   ```
2. Open `edge://extensions` or `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** pointing to the cloned folder.
3. After editing `stealth-hook.js`, `peek-ui.js`, `peek-ui.css`, or `popup.*`, click **Reload** on the extension card and refresh the target tab (`messenger.com`, `facebook.com`, or `instagram.com`).

## Before opening a pull request

- Keep extension code bundled and readable. Use DOM APIs for page content.
- Preserve the boundary between signed-in Meta requests and the developer. Never send user data to a developer service.
- Run `node --check` separately for each changed JavaScript file.
- Describe the browser and preview mode you tested. Use sample data and leave account details out of reports.
