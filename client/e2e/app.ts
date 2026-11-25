// Launching the built client for e2e tests, on a scratch local hc, with its own config dir (the
// per-client layout is saved there, never in the real ~/.config).
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Locator, type Page } from "@playwright/test";

export interface Launched {
  app: ElectronApplication;
  page: Page;
}

/** `dir`: the test's scratch dir (hc state in `hc/`, layouts in `config/`); `hc`: the herdr-core (or relay) the app connects with. */
export async function launchApp(dir: string, hc: string, size: { width: number; height: number }): Promise<Launched> {
  const args = [join(import.meta.dirname, "..", "out", "main", "index.js"), `--user-data-dir=${join(dir, "electron")}`];
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) args.push("--ozone-platform=headless");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("HERDR_") && !k.startsWith("HC_")) env[k] = v;
  const app = await electron.launch({
    args,
    env: {
      ...env,
      SHOJI_BOX: "local",
      SHOJI_HC: hc,
      SHOJI_HC_HOME: join(dir, "hc"),
      SHOJI_CONFIG_DIR: join(dir, "config"),
      // Keep the scratch hc across restarts; the test stops it.
      SHOJI_HC_KEEP: "1",
      SHOJI_AGENTS: JSON.stringify({ claude: ["sh", "-c", "echo stand-in-agent-in-$(pwd); exec sleep 600"] }),
    },
  });
  const page = await app.firstWindow();
  // Headless ozone starts the window at 1x1 until it is sized.
  await resize(app, size.width, size.height);
  return { app, page };
}

export async function resize(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), [width, height]);
}

/** A tile's whole xterm buffer, scrollback included, with soft-wrapped rows joined into their lines. */
export async function screen(page: Page, tile: Locator): Promise<string> {
  const id = await tile.getAttribute("data-tile-id");
  return page.evaluate((id) => {
    const b = window.shojiTerms[id!]!.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) {
      const row = b.getLine(i);
      const text = row?.translateToString(true) ?? "";
      if (row?.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join("\n");
  }, id);
}

export async function typeInto(page: Page, tile: Locator, text: string): Promise<void> {
  await tile.locator(".term").click();
  await page.keyboard.type(text);
}
