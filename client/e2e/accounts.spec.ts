// Claude accounts (ticket 28) in the built client: two claude entries in the scratch box's
// box.json run a fake `claude` that prints the ticket's samples for `auth status` and `-p /usage`
// (logged in with its own CLAUDE_CONFIG_DIR, logged out without). The + tile dialog shows each account
// and its usage, and an agent tile shows a badge while a limit is above 80%. Never a real claude.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { findHc, shortTempDir } from "../test/hc";
import { appHcEnv, createSpace, launchApp, prefix, screen, SHOWN_TILES, spaces, stopHc, tileDialog } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");
test.describe.configure({ mode: "serial" });

let app: ElectronApplication;
let page: Page;
let dir: string;
let home: string;
let hcPath: string;

/** Logged in (as the ticket's samples) only with a CLAUDE_CONFIG_DIR; logs each check it is asked for. */
const FAKE_CLAUDE = (log: string) => `#!/bin/sh
echo "$* cfg=[$CLAUDE_CONFIG_DIR]" >> '${log}'
if [ "$1 $2" = "auth status" ]; then
  if [ -z "$CLAUDE_CONFIG_DIR" ]; then
    printf '{\\n  "loggedIn": false,\\n  "authMethod": "none",\\n  "loginExpiresAt": null\\n}\\n'; exit 1
  fi
  printf '{\\n  "loggedIn": true,\\n  "authMethod": "claude.ai",\\n  "email": "ultra@example.com",\\n  "subscriptionType": "max",\\n  "planTier": "max_20x",\\n  "loginExpiresAt": "2099-12-25T12:00:00.000Z",\\n  "configDirectory": "%s"\\n}\\n' "$CLAUDE_CONFIG_DIR"; exit 0
fi
if [ "$1 $2" = "-p /usage" ]; then
  echo 'Estimated cost:        $0.0000'
  echo 'Total duration (API):  0s'
  echo ''
  echo 'Current session: 17% used · resets Nov 27, 8:40pm (America/Los_Angeles)'
  echo 'Current week (all models): 91% used · resets Nov 28, 1pm (America/Los_Angeles)'
  exit 0
fi
echo "fake-claude-agent cfg=[$CLAUDE_CONFIG_DIR]"
exec sleep 600
`;

test.beforeAll(async () => {
  hcPath = (hc as { path: string }).path;
  dir = shortTempDir("shoji-acct-");
  const root = realpathSync(dir);
  // The scratch hc's HOME (`appHcEnv`), as the box spells it (`~` expands to this), not resolved:
  // on macOS /tmp is /private/tmp.
  home = join(dir, "hc");
  mkdirSync(join(home, ".config", "shoji"), { recursive: true });
  mkdirSync(join(home, "bin"), { recursive: true });
  mkdirSync(join(root, "proj"));
  const fake = join(home, "bin", "claude");
  writeFileSync(fake, FAKE_CLAUDE(join(root, "claude.log")));
  chmodSync(fake, 0o755);
  writeFileSync(
    join(home, ".config", "shoji", "box.json"),
    JSON.stringify({
      agents: [
        { name: "claude", kind: "claude", command: [fake] },
        { name: "claude-ultra", kind: "claude", command: [fake], env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" }, note: "renews 12 Dec" },
      ],
    }),
  );
  ({ app, page } = await launchApp(dir, hcPath, { width: 1600, height: 900 }, "", { env: { CLAUDE_CONFIG_DIR: "" } }));
});

test.afterAll(async () => {
  await app?.close();
  if (dir) {
    stopHc(hcPath, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

const log = () => (existsSync(join(dir, "claude.log")) ? readFileSync(join(dir, "claude.log"), "utf8") : "");

test("each entry is checked on connect with its own env; /usage only for the one logged in", async () => {
  await expect.poll(() => log().split("\n").filter(Boolean).sort(), { timeout: 20_000 }).toEqual(
    [`-p /usage cfg=[${home}/.claude-ultra]`, "auth status cfg=[]", `auth status cfg=[${home}/.claude-ultra]`].sort(),
  );
});

test("the + tile dialog shows each account: plan, email, usage named by the time left; logged out; the note after", async () => {
  await createSpace(page, join(realpathSync(dir), "proj"), { agent: "claude-ultra" });
  await prefix(page, "Shift+A");
  await expect(tileDialog(page)).toBeVisible();
  const items = page.getByTestId("tile-dialog-item");
  const details = (i: number) => items.nth(i).getByTestId("tile-dialog-detail").allTextContents();
  await expect.poll(() => details(1), { timeout: 15_000 }).toEqual(["logged out"]);
  const [line, note] = await details(0);
  expect(line).toMatch(/^max_20x · ultra@example\.com · \d+h 17% · week\((\d+d)?\d+h\) 91%$/);
  expect(note).toBe("renews 12 Dec");
  await page.keyboard.press("Escape");
  await expect(tileDialog(page)).toBeHidden();
});

test("an agent tile of the entry above 80% shows a usage badge; a tile of the other entry doesn't", async () => {
  const s = (await spaces(page)).find((x) => x.project === "proj")!;
  const ultra = page.locator(`${SHOWN_TILES}[data-tile-id="${s.tiles[0]!.id}"]`);
  await expect(ultra.getByTestId("usage-badge")).toHaveText(/^week\((\d+d)?\d+h\) 91%$/);
  await expect(ultra.getByTestId("usage-badge")).toHaveAttribute("title", /^week\((\d+d)?\d+h\) 91% used$/);
  await expect(ultra.getByTestId("usage-badge")).not.toHaveAttribute("title", /@/);
  await expect.poll(() => screen(page, ultra), { timeout: 15_000 }).toContain(`fake-claude-agent cfg=[${home}/.claude-ultra]`);
  // The dialog's other entry (logged out): its tile has none.
  await prefix(page, "Shift+A");
  await expect(tileDialog(page)).toBeVisible();
  await page.keyboard.press("2");
  await expect.poll(async () => (await spaces(page)).find((x) => x.project === "proj")!.tiles.length).toBe(2);
  const plain = (await spaces(page)).find((x) => x.project === "proj")!.tiles[1]!;
  expect(plain.entry).toBe("claude");
  const plainTile = page.locator(`${SHOWN_TILES}[data-tile-id="${plain.id}"]`);
  await expect.poll(() => screen(page, plainTile), { timeout: 15_000 }).toContain("fake-claude-agent cfg=[]");
  await expect(plainTile.getByTestId("usage-badge")).toBeHidden();
});
