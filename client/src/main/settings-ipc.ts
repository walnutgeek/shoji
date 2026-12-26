// This client's settings over IPC (ticket 17): the renderer reads them, sets or resets one, and
// hears every change, wherever it came from, as `settings:changed` with all of them. Each window's
// layout follows at once. A bad key or value rejects the call (with `settingProblem`'s words).
// Values of every kind (numbers, text, on/off; ticket 20) go across as they are and are checked
// by the store, never trusted from the renderer.
import { BrowserWindow, ipcMain } from "electron";
import type { Builds } from "../settings/builds";
import type { SettingsStore } from "./settings";

/** `builds`: this app's build and the installed CLI's, asked each time the dialog opens. */
export function handleSettings(store: SettingsStore, builds: () => Promise<Builds>): void {
  ipcMain.handle("settings:builds", () => builds());
  ipcMain.handle("settings:get", () => store.get());
  ipcMain.handle("settings:set", (_e, key: string, value: unknown) => store.set(key, value));
  ipcMain.handle("settings:reset", (_e, key: string) => store.reset(key));
  store.onChange((settings) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send("settings:changed", settings);
  });
}
