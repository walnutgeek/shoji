// A box whose shoji doc was saved by a newer Shoji (a schema this client doesn't know, ticket 21):
// the sidebar says so under that box instead of failing silently on writes, still lists its
// spaces, and offers no new space there. The doc is written straight to the scratch hc.
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, scratchHcEnv } from "../src/runtime/connect";
import type { BoxRuntime } from "../src/runtime/runtime";
import { DOC_NAME } from "../src/space/doc";
import { findHc, shortTempDir } from "../test/hc";
import { launchApp, stopHc, appHcEnv } from "./app";

const hc = findHc();
test.skip("missing" in hc, "missing" in hc ? hc.missing : "");

let app: ElectronApplication;
let page: Page;
let dir: string;
let rt: BoxRuntime;

test.beforeAll(async () => {
  dir = shortTempDir("shoji-newer-");
  mkdirSync(join(realpathSync(dir), "future"));
  ({ app, page } = await launchApp(dir, (hc as { path: string }).path, { width: 1200, height: 800 }));
  rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env: scratchHcEnv(process.env, join(dir, "hc")) });
});

test.afterAll(async () => {
  rt?.close();
  await app?.close();
  if (dir) {
    stopHc((hc as { path: string }).path, appHcEnv(dir));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a doc saved by a newer Shoji shows a banner under its box, and no new space there; it goes once the doc is one this client knows", async () => {
  const box = page.getByTestId("box").filter({ has: page.getByTestId("box-name").getByText("local", { exact: true }) });
  const banner = box.getByTestId("box-newer-doc");
  await expect(box.getByTestId("new-space-open")).toBeVisible();
  await expect(banner).toBeHidden();

  const future = join(realpathSync(dir), "future");
  let { version } = await rt.getDoc(DOC_NAME);
  version = await rt.setDoc(DOC_NAME, { schema: 4, spaces: [{ id: "s9", dir: future, project: "future", agent: "codex", tiles: [] }], unplaced: [] }, version);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveText("This box's spaces were saved by a newer Shoji: update this client");
  await expect(box.getByTestId("new-space-open")).toBeHidden();
  await expect(box.getByTestId("space-list")).toContainText("future");

  await rt.setDoc(DOC_NAME, { schema: 1, spaces: [], unplaced: [] }, version);
  await expect(banner).toBeHidden();
  await expect(box.getByTestId("new-space-open")).toBeVisible();
});
