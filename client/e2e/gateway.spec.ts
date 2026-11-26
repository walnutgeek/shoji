// The box's gateway in the built client (ticket 11), over a fake ssh that forwards `-L` for real:
// a box that can't be reached at startup shows the client reconnecting and is retried; once it
// answers, the client starts `shoji-gateway` (this repo's `shoji gateway --supervise`, with the
// scratch HOME's store and a free port), whose gateway answers through the port forwarded on the
// ssh that carries hc, the same port again after the line drops. It is never a tile or unplaced.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { connectBox, freeLocalPort, scratchHcEnv } from "../src/runtime/connect";
import { sshArgs } from "../src/runtime/hc/transport";
import type { BoxRuntime, TerminalInfo } from "../src/runtime/runtime";
import { GATEWAY_TERMINAL } from "../src/space/gateway";
import type { BoxLink } from "../src/shared/api";
import { fakeSsh, findHc, shortTempDir } from "../test/hc";
import { launchApp, ready } from "./app";

const hc = findHc();
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = (() => {
  try {
    return execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
})();

test.skip("missing" in hc || !bun, "missing" in hc ? hc.missing : "no bun to run the gateway with");

let app: ElectronApplication | undefined;
let page: Page;
let dir: string;
let ssh: ReturnType<typeof fakeSsh>;
let rt: BoxRuntime | undefined;
let env: NodeJS.ProcessEnv;
let gatewayHome: string;

test.beforeAll(() => {
  dir = shortTempDir("shoji-gw-");
  env = scratchHcEnv(process.env, join(dir, "hc"));
  gatewayHome = join(dir, "hc", "shoji");
  // The gateway's store, whatever this shell's SHOJI_HOME: the terminal gets the core's env.
  env.SHOJI_HOME = gatewayHome;
  env.SHOJI_HERDR = "/bin/false";
  ssh = fakeSsh((hc as { path: string }).path, env, dir);
});

test.afterAll(async () => {
  await app?.close();
  rt?.close();
  const pidFile = join(gatewayHome, "gateway.pid");
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
  try {
    // Ends every terminal: the supervisor and its gateway go with theirs.
    execFileSync((hc as { path: string }).path, ["server", "stop"], { env, stdio: "ignore", timeout: 10_000 });
  } catch {}
  ssh?.cleanup();
  // In case the gateway outlived its terminal: only if the pid is still this repo's gateway.
  try {
    if (pid && execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${CLI} gateway`)) process.kill(pid, "SIGKILL");
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});

test("offline at startup the window shows reconnecting; once the box answers, its gateway runs as shoji-gateway and answers through the forwarded port, also after a drop", async () => {
  const port = await freeLocalPort();
  ssh.setDown(true);
  ({ app, page } = await launchApp(dir, "unused", { width: 1600, height: 900 }, "", {
    box: "devbox",
    ssh: ssh.path,
    gateway: { argv: [bun, CLI, "gateway", "--supervise", "--port", String(port)], port },
    noWait: true,
  }));
  const banner = page.getByTestId("box-reconnecting");
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(banner).toContainText("Reconnecting to devbox…");
  await expect(banner).toContainText("Network is unreachable");
  // Retried with backoff, not given up on.
  await expect.poll(() => ssh.calls().length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await page.screenshot({ path: test.info().outputPath("offline.png") });

  ssh.setDown(false);
  await ready(page);
  await expect(banner).toBeHidden();

  // The forwarded port, as the renderer (ticket 12's viewer tile) gets it.
  const link = (await page.evaluate(() => window.shoji.box.link("devbox"))) as BoxLink;
  expect(link).toMatchObject({ box: "devbox", link: "connected", problem: null });
  const lp = link.gatewayPort!;
  expect(lp).toBeGreaterThan(0);
  expect(lp).not.toBe(port);
  await expect.poll(() => health(lp), { timeout: 20_000 }).toMatchObject({ ok: true, home: gatewayHome });

  // One gateway terminal, no parent, and never listed as unplaced.
  rt = await connectBox("local", { kind: "local", command: (hc as { path: string }).path, env });
  const [g, ...more] = await gateways(rt);
  expect(more).toEqual([]);
  expect(g).toMatchObject({ state: "live", parent: null });
  await page.waitForTimeout(3500); // past the unplaced list's settle time
  await expect(page.getByTestId("unplaced")).toBeHidden();

  // The line drops: the forward goes with it, and comes back on the same local port.
  ssh.kill();
  await expect.poll(() => health(lp)).toBeNull();
  await expect.poll(() => health(lp), { timeout: 20_000 }).toMatchObject({ ok: true, home: gatewayHome });
  await expect(banner).toBeHidden();
  const forward = sshArgs({ kind: "ssh", target: "devbox", gateway: { port, localPort: lp } });
  const calls = ssh.calls();
  expect(calls.length).toBeGreaterThanOrEqual(3);
  for (const c of calls) expect(c.args).toEqual(forward);
  expect((await page.evaluate(() => window.shoji.box.link("devbox"))).gatewayPort).toBe(lp);
  // Reconnecting started no second gateway terminal.
  expect((await gateways(rt)).map((t) => t.address)).toEqual([g!.address]);
});

function gateways(box: BoxRuntime): Promise<TerminalInfo[]> {
  return new Promise((resolve) => {
    const stop = box.watch({
      onSnapshot: (terminals) => {
        stop();
        resolve(terminals.filter((t) => t.name === GATEWAY_TERMINAL && t.state === "live"));
      },
      onEvent: () => {},
    });
  });
}

async function health(port: number): Promise<unknown> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
