// `--smoke-test`: the packaged app's start check, run by the release and CI workflows. Instead of the
// client window it loads a page in a hidden, sandboxed window, checks that window's renderer really
// runs in the OS sandbox, runs the bundled `shoji build-id`, prints one JSON line and exits: 0 when
// all of it ran (scripts/smoke-package.sh judges the report). No box is reached.
//   rendererSandboxed  Linux: the renderer's /proc status shows a seccomp filter and a PID namespace
//                      of its own (sandbox-check.ts); macOS: app.getAppMetrics() says it is sandboxed.
//                      False with --no-sandbox, or when the sandbox didn't start.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { app, BrowserWindow } from "electron";
import { bundledShoji } from "./bundled";
import { linuxSandbox, type LinuxSandbox } from "./sandbox-check";

export const SMOKE_FLAG = "--smoke-test";

export interface SmokeReport {
  version: string;
  electron: string;
  sandboxOff: boolean;
  rendererSandboxed: boolean;
  /** Linux only: what rendererSandboxed is made of. */
  rendererLinux?: LinuxSandbox;
  shoji: string | null;
  buildId: string | null;
}

function rendererSandbox(pid: number): Pick<SmokeReport, "rendererSandboxed" | "rendererLinux"> {
  if (process.platform === "linux") {
    const linux = linuxSandbox(readFileSync(`/proc/${pid}/status`, "utf8"));
    return { rendererSandboxed: linux.seccomp && linux.pidNamespace, rendererLinux: linux };
  }
  const metric = app.getAppMetrics().find((m) => m.pid === pid);
  if (!metric) throw new Error(`no metrics for the renderer (pid ${pid})`);
  return { rendererSandboxed: metric.sandboxed === true };
}

export async function smokeTest(): Promise<SmokeReport> {
  // Left open: closing it would quit the app (window-all-closed) before the report. app.exit ends it.
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  await win.loadURL("data:text/html,<title>shoji-smoke</title>");
  const title: unknown = await win.webContents.executeJavaScript("document.title");
  if (title !== "shoji-smoke") throw new Error(`the renderer gave ${String(title)}`);
  const sandbox = rendererSandbox(win.webContents.getOSProcessId());
  const shoji = bundledShoji();
  const buildId = shoji ? execFileSync(shoji, ["build-id"], { encoding: "utf8", timeout: 30_000 }).trim() : null;
  return {
    version: app.getVersion(),
    electron: process.versions.electron,
    sandboxOff: app.commandLine.hasSwitch("no-sandbox"),
    ...sandbox,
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
