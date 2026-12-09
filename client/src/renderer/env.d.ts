/// <reference types="vite/client" />

// Chromium's Local Font Access API (ticket 22), not in TypeScript's DOM types yet. Missing in
// other browsers; it rejects when the `local-fonts` permission is refused.
interface Window {
  queryLocalFonts?(): Promise<{ family: string; fullName: string; postscriptName: string; style: string }[]>;
}
