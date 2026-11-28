# UI (`src/ui/`)

Place status bar items and webview presentation modules here when implementing features.

Conventions for keeping context small:
- Keep status bar logic in its own small file (e.g., `statusBar.js`).
- Keep webview HTML templates, CSS, and client-side JS in separate files under `src/ui/` rather than embedding large markup/script strings inside a single JS file.
