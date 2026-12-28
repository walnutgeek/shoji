import { join } from "node:path";
import { defineConfig } from "electron-vite";

const preloads = {
  // The window's renderer: the whole `window.shoji` API.
  index: join(import.meta.dirname, "src/preload/index.ts"),
  // A viewer tile's page (the gateway's): only back, forward and refresh for a box server tab (#53).
  viewer: join(import.meta.dirname, "src/preload/viewer.ts"),
};

export default defineConfig({
  main: {},
  // Sandboxed preloads must be CommonJS.
  preload: { build: { rolldownOptions: { input: preloads, output: { format: "cjs", entryFileNames: "[name].cjs" } } } },
  renderer: {},
});
