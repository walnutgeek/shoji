// `--smoke-test`: the packaged app's start check, run by the release and CI workflows. Instead of the
// client window it loads a page in a hidden, sandboxed window, runs the bundled `shoji build-id`,
// prints one JSON line and exits: 0 when all of it worked. No box is reached.
// On Linux the sandbox is on unless --no-sandbox is given, so a start here shows it works too.
import { execFileSync } from "node:child_process";
import { app, BrowserWindow } from "electron";
import { bundledShoji } from "./bundled";

export const SMOKE_FLAG = "--smoke-test";

export interface SmokeReport {
  version: string;
  electron: string;
  sandboxOff: boolean;
  shoji: string | null;
  buildId: string | null;
}

export async function smokeTest(): Promise<SmokeReport> {
  // Left open: closing it would quit the app (window-all-closed) before the report. app.exit ends it.
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL("data:text/html,<title>shoji-smoke</title>");
  const title: unknown = await win.webContents.executeJavaScript("document.title");
  if (title !== "shoji-smoke") throw new Error(`the renderer gave ${String(title)}`);
  const shoji = bundledShoji();
  const buildId = shoji ? execFileSync(shoji, ["build-id"], { encoding: "utf8", timeout: 30_000 }).trim() : null;
  return {
    version: app.getVersion(),
    electron: process.versions.electron,
    sandboxOff: app.commandLine.hasSwitch("no-sandbox"),
    shoji,
    buildId,
  };
}

/** Runs the check once the app is ready and exits with its outcome. */
export function runSmokeTest(): void {
  const timer = setTimeout(() => {
    console.error("smoke test: timed out");
    app.exit(1);
  }, 60_000);
  void app.whenReady().then(smokeTest).then(
    (report) => {
      clearTimeout(timer);
      console.log(JSON.stringify(report));
      app.exit(0);
    },
    (err: unknown) => {
      clearTimeout(timer);
      console.error("smoke test failed:", err);
      app.exit(1);
    },
  );
}
