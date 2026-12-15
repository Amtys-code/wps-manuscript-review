# Architecture

- `addin/ribbon.xml` binds WPS commands to `addin/bootstrap.js`. The installer combines the adapter, connection settings and bootstrap in a locally generated entry. Never commit that entry.
- `web/selection.js` schedules sidebar reads after the click returns. `web/wps-adapter.js` reads the native selection. Ribbon reads use PluginStorage and a temporary capture identifier to transfer a snapshot to the pane.
- `src/server.mjs` serves both panes on loopback. The installation secret authenticates pane requests. The Chrome extension uses a separate pairing secret for extension routes.
- `src/browser-link.mjs` coordinates linked-chat jobs. The extension checks the target conversation before interacting with it. Semantic reply nodes pass through `src/rich-content.mjs` and `web/rich-render.js`.
- Standalone mode uses `src/auth.mjs`, `src/inference.mjs` and `src/history.mjs`. See [Privacy](../PRIVACY.md).
