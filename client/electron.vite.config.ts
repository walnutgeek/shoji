import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {},
  // Sandboxed preloads must be CommonJS.
  preload: { build: { rolldownOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } } },
  renderer: {},
});
