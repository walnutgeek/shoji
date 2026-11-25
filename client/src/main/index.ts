// Electron main: one window, one box, one terminal tile (the step 2 tracer).
//   SHOJI_BOX      ssh target of the box, or "local" (default) for hc on this machine
//   SHOJI_HC       herdr-core for a local box (default ~/.local/bin/herdr-core)
//   SHOJI_HC_HOME  a scratch dir: the local hc gets its own HOME/XDG dirs there, and is stopped on quit
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { connectBox, isolatedEnv, scratchHcEnv, type Transport } from "../runtime/connect";
import type { Attachment, BoxRuntime, Size } from "../runtime/runtime";

const box = process.env.SHOJI_BOX || "local";
const localHc = process.env.SHOJI_HC || join(homedir(), ".local", "bin", "herdr-core");
const scratchHome = process.env.SHOJI_HC_HOME;
if (scratchHome) mkdirSync(scratchHome, { recursive: true });
const hcEnv = scratchHome ? scratchHcEnv(process.env, scratchHome) : isolatedEnv(process.env);
const transport: Transport = box === "local" ? { kind: "local", command: localHc, env: hcEnv } : { kind: "ssh", target: box };

/** The tracer's one tile: this named shell, reused while it lives. */
const TILE_NAME = "shoji-shell";

let runtime: Promise<BoxRuntime> | null = null;
let attachment: Attachment | null = null;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    title: `Shoji — ${box}`,
    backgroundColor: "#1e1e1e",
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), sandbox: true, contextIsolation: true },
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

ipcMain.handle("tile:open", async (e, size: Size) => {
  runtime ??= connectBox(box, transport);
  const rt = await runtime;
  await attachment?.detach();
  const existing = await rt.get(TILE_NAME);
  const t = existing?.state === "live" ? existing : await rt.run({ name: TILE_NAME, size });
  const sender = e.sender;
  attachment = await rt.attach(t.address, size, {
    onData: (bytes) => {
      if (!sender.isDestroyed()) sender.send("tile:data", bytes);
    },
    onEnd: (ended) => {
      if (!sender.isDestroyed()) sender.send("tile:end", ended);
    },
    // A dropped line: the tile shows "reconnecting" until hc's first paint comes back.
    onReconnecting: () => {
      if (!sender.isDestroyed()) sender.send("tile:link", "reconnecting");
    },
    onReattached: () => {
      if (!sender.isDestroyed()) sender.send("tile:link", "connected");
    },
  });
  return { box, address: t.address };
});
ipcMain.on("tile:input", (_e, data: string) => attachment?.input(data));
ipcMain.on("tile:resize", (_e, size: Size) => attachment?.resize(size));
ipcMain.on("tile:consumed", (_e, bytes: number) => attachment?.consumed(bytes));

void app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());

// Quitting ends nothing: hc keeps the terminals. Only a scratch hc is stopped.
app.on("will-quit", () => {
  void runtime?.then((rt) => rt.close(), () => {});
  if (scratchHome && box === "local") {
    try {
      execFileSync(localHc, ["server", "stop"], { env: hcEnv, stdio: "ignore", timeout: 10_000 });
    } catch {}
  }
});
