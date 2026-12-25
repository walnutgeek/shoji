// The update check (ticket 37): a packaged app reads the latest release at start and then once a
// day, and when it is newer than this one tells the windows, which show "vX.Y.Z available" in the
// sidebar footer with the upgrade step for how this copy was installed (`update/update.ts`). It
// never updates itself.
//
// The latest release is where `<releases>/latest` redirects to (its tag page), as scripts/install.sh
// reads it: no token, no API rate limit. A failed check is one log line and nothing shown. The
// `updates.check` setting off, no request is made at all; a checkout (bun run dev / start) never
// checks.
//
//   SHOJI_RELEASES_URL  the releases page (default github.com/walnutgeek/shoji/releases), as for
//                       scripts/install.sh (tests)
//   SHOJI_UPDATE_AS     JSON, read only in a checkout (e2e; checkout-seam.ts): run as a packaged app would, with
//                       {"version", "execPath", "platform"?, "arch"?, "home"?, "caskroom"?}
//
// Dismissing the notice keeps that version in `<config>/.update.json`, until a newer one. How this
// copy was installed is scripts/install.sh's marker, `<config>/.install.json`, when it names this
// app at this version; else the app's paths.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { app, BrowserWindow, ipcMain, shell } from "electron";
import { RELEASES_URL } from "../shared/links";
import { installMethod, noticeFor, tagFromUrl, upgradeStep, type InstallMarker, type UpdateNotice } from "../update/update";
import { checkoutSeam } from "./checkout-seam";
import type { SettingsStore } from "./settings";
import { loadInstallMarker, loadUpdateState, saveUpdateState, type UpdateState } from "./update-state";

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 20_000;
/** The copy that is running, as the check needs it. */
interface Running {
  version: string;
  execPath: string;
  platform: string;
  arch: string;
  home: string;
  caskroom: boolean;
}

const CASKROOMS = ["/opt/homebrew/Caskroom/shoji", "/usr/local/Caskroom/shoji"];

/** A packaged app's own; in a checkout, `SHOJI_UPDATE_AS`'s, else null (no check). */
function running(env: NodeJS.ProcessEnv): Running | null {
  const home = env.HOME || homedir();
  if (app.isPackaged) {
    return { version: app.getVersion(), execPath: process.execPath, platform: process.platform, arch: process.arch, home, caskroom: process.platform === "darwin" && CASKROOMS.some((d) => existsSync(d)) };
  }
  const seam = checkoutSeam("SHOJI_UPDATE_AS", app.isPackaged, env);
  if (!seam) return null;
  try {
    const as = JSON.parse(seam) as Partial<Running>;
    if (typeof as.version !== "string" || typeof as.execPath !== "string") throw new Error("expected a version and an execPath");
    return { platform: process.platform, arch: process.arch, home, caskroom: false, ...as } as Running;
  } catch (e) {
    console.warn(`SHOJI_UPDATE_AS ignored: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/** Checks for a newer release while the setting is on, and knows the notice to show. */
class UpdateChecker {
  private latest: string | null = null;
  private state: UpdateState;
  private checking: Promise<void> | null = null;
  /** install.sh's marker, read once: how this copy was installed doesn't change while it runs. */
  private readonly marker: InstallMarker | null;

  constructor(
    private readonly me: Running,
    private readonly releases: string,
    private readonly base: string,
    private readonly settings: SettingsStore,
    private readonly told: (n: UpdateNotice | null) => void,
  ) {
    this.state = loadUpdateState(base);
    this.marker = loadInstallMarker(base);
  }

  private on(): boolean {
    return this.settings.get()["updates.check"];
  }

  start(): void {
    void this.check();
    setInterval(() => void this.check(), DAY_MS).unref();
    let was = this.on();
    this.settings.onChange(() => {
      const now = this.on();
      if (now === was) return;
      was = now;
      if (now) void this.check();
      else this.told(null);
    });
  }

  notice(): UpdateNotice | null {
    if (!this.on()) return null;
    const version = noticeFor({ current: this.me.version, latest: this.latest, dismissed: this.state.dismissed });
    if (!version) return null;
    const method = installMethod({ platform: this.me.platform, execPath: this.me.execPath, home: this.me.home, dataHome: process.env.XDG_DATA_HOME, caskroom: this.me.caskroom, marker: this.marker, version: this.me.version });
    return { version, method, step: upgradeStep(method, version, this.me.arch, this.releases) };
  }

  dismiss(version: unknown): void {
    if (typeof version !== "string" || version !== this.notice()?.version) return;
    this.state = { dismissed: version };
    try {
      saveUpdateState(this.base, this.state);
    } catch (e) {
      console.warn(`cannot save the dismissed update to ${this.base}:`, e);
    }
    this.told(null);
  }

  /** The notice's link (never one from the renderer), in the browser. */
  open(): void {
    const step = this.notice()?.step;
    if (step?.kind === "link") void shell.openExternal(step.url);
  }

  check(): Promise<void> {
    if (!this.on()) return Promise.resolve();
    this.checking ??= this.read().finally(() => (this.checking = null));
    return this.checking;
  }

  private async read(): Promise<void> {
    const url = `${this.releases}/latest`;
    try {
      const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "User-Agent": `Shoji/${this.me.version}` } });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const tag = tagFromUrl(res.url);
      if (!tag) throw new Error(`no release tag at ${res.url}`);
      // Turned off while the request was out: nothing shows.
      if (!this.on()) return;
      this.latest = tag;
      this.told(this.notice());
    } catch (e) {
      console.warn(`update check: ${url}: ${e instanceof Error ? e.message : e}`);
    }
  }
}

/** The windows' notice over IPC; in a checkout (without the e2e seam) there's never one, and nothing is fetched. */
export function handleUpdates(settings: SettingsStore, base: string, env: NodeJS.ProcessEnv = process.env): void {
  const me = running(env);
  const releases = (env.SHOJI_RELEASES_URL || RELEASES_URL).replace(/\/+$/, "");
  const tell = (n: UpdateNotice | null) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send("update:notice", n);
  };
  const checker = me ? new UpdateChecker(me, releases, base, settings, tell) : null;
  ipcMain.handle("update:get", () => checker?.notice() ?? null);
  ipcMain.on("update:dismiss", (_e, version: unknown) => checker?.dismiss(version));
  ipcMain.on("update:open", () => checker?.open());
  checker?.start();
}
