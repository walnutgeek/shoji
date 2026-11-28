// Keeps the window's place and the shown space across restarts (ticket 24), in `.window.json`
// (window-state.ts): saved a moment after each change and at once when the window closes.
import { screen, type BrowserWindow, type BrowserWindowConstructorOptions } from "electron";
import { loadWindowPrefs, placeWindow, saveWindowPrefs, type WindowPrefs } from "./window-state";

const SAVE_DELAY_MS = 400;

export class WindowKeeper {
  private readonly prefs: WindowPrefs;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly base: string) {
    this.prefs = loadWindowPrefs(base);
  }

  /** The space shown at the last quit. */
  get lastSpace(): string | null {
    return this.prefs.shown;
  }

  setLastSpace(key: string | null): void {
    if (key === this.prefs.shown) return;
    this.prefs.shown = key;
    this.later();
  }

  /** Where the new window goes: its saved bounds, fitted to the monitors there are now. */
  bounds(): Pick<BrowserWindowConstructorOptions, "x" | "y" | "width" | "height"> {
    const displays = screen.getAllDisplays().map((d) => ({ id: d.id, workArea: d.workArea }));
    const p = screen.getPrimaryDisplay();
    return placeWindow(this.prefs.window, displays, { id: p.id, workArea: p.workArea }) ?? {};
  }

  /** Follows the window's moves and resizes; maximizes it again if it was. */
  track(win: BrowserWindow): void {
    if (this.prefs.window?.maximized) win.maximize();
    const read = () => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      const bounds = win.getNormalBounds();
      this.prefs.window = { bounds, display: screen.getDisplayMatching(bounds).id, ...(win.isMaximized() ? { maximized: true } : {}) };
    };
    for (const ev of ["resize", "move", "maximize", "unmaximize"] as const) {
      win.on(ev as "resize", () => {
        read();
        this.later();
      });
    }
    win.on("close", () => {
      read();
      this.save();
    });
  }

  private later(): void {
    this.timer ??= setTimeout(() => this.save(), SAVE_DELAY_MS);
  }

  save(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      saveWindowPrefs(this.base, this.prefs);
    } catch (e) {
      console.error(`cannot save the window's place to ${this.base}:`, e);
    }
  }
}
