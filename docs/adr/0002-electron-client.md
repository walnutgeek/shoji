# Electron for the client

The client is built in Electron because the viewer, an embedded browser that agents control, is the reason Shoji exists. Electron's `WebContentsView` with a separate session partition per viewer is the only option that gives an isolated, controllable, embedded browser on macOS, Linux, and later Windows. It is heavier than the alternatives, and we accept that.

## Considered Options

- **Tauri.** Rejected: it uses the system webview, which is weak on Linux (WebKitGTK), and isolated embedded browsers are immature there.
- **Native Rust (GPUI/egui) reusing `hc-proto`.** Rejected: there is no web view, the same wall herdr-app hits.
- **A web app opened in an isolated Chromium app window.** Kept only for build step 1. Rejected for the full client: iframes give weaker sandboxing and navigation control when embedding live agent servers.
