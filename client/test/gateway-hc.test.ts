// The gateway as an hc terminal (ticket 11), against a real hc at the pinned version and the real
// `shoji gateway --supervise` from this repo: connecting starts `shoji-gateway` once per box, the
// gateway is reached through the port forwarded on the ssh that carries hc (a fake ssh here), and
// a box that can't be reached at startup is retried. Every gateway has the scratch HOME's store
// and a free port, never the user's.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { connectBox, freeLocalPort, type ConnectOptions, type Transport } from "../src/runtime/connect";
import { sshArgs } from "../src/runtime/hc/transport";
import type { BoxRuntime, TerminalInfo } from "../src/runtime/runtime";
import { GATEWAY_TERMINAL, gatewayArgv, keepGateway, restartGateway } from "../src/space/gateway";
import { BoxSpaces } from "../src/space/spaces";
import { fakeSsh, findHc, relay, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping gateway terminal tests: ${hc.missing}`);
const CLI = join(import.meta.dirname, "..", "..", "src", "cli.ts");
const bun = (() => {
  try {
    return execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
})();
const FAST: ConnectOptions = { backoff: { firstMs: 50, maxMs: 200 }, silenceMs: 30_000 };

test("the ssh line forwards the gateway port, and exits rather than run without the forward", () => {
  expect(sshArgs({ kind: "ssh", target: "box", gateway: { port: 7717, localPort: 51234 } })).toEqual([
    "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ConnectTimeout=10",
    "-o", "ExitOnForwardFailure=yes", "-L", "51234:127.0.0.1:7717",
    "box", "~/.local/bin/herdr-core connect",
  ]);
  expect(sshArgs({ kind: "ssh", target: "box" })).not.toContain("-L");
});

test("on a box, the gateway terminal runs the installed shoji's supervisor on the given port", () => {
  const [sh, c, script, ...rest] = gatewayArgv(7717);
  // Echoed instead of run: what the box's sh makes of it.
  const out = execFileSync(sh!, [c!, script!.replace("exec ", "echo "), ...rest], { encoding: "utf8", env: { HOME: "/home/someone" } });
  expect(out.trim()).toBe("/home/someone/.local/bin/shoji gateway --supervise --port 7717");
});

describe.skipIf("missing" in hc || !bun)("the gateway as an hc terminal", () => {
  const path = (hc as { path: string }).path;
  const cleanups: (() => void | Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of cleanups.splice(0).reverse()) await c();
  });

  /** A scratch hc whose terminals see a scratch gateway home, and a free port for its gateway. */
  async function box() {
    const scratch = scratchHc(path);
    const home = join(scratch.dir, "shoji");
    const port = await freeLocalPort();
    const pidFile = join(home, "gateway.pid");
    const seen = new Set<number>();
    const gatewayPid = () => {
      const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8").trim()) : 0;
      if (pid) seen.add(pid);
      return pid || null;
    };
    cleanups.push(() => {
      gatewayPid();
      scratch.stop(); // ends every terminal, and with them the supervisor and its gateway
      // In case one outlived its terminal: only a pid that is still this repo's gateway.
      for (const pid of seen) if (isGateway(pid)) process.kill(pid, "SIGKILL");
    });
    // In argv: since hc 0.1.23 a terminal gets a fresh login environment, not the core's.
    const env = ["env", `SHOJI_HOME=${home}`, "SHOJI_HERDR=/bin/false"];
    return { scratch, home, port, argv: [...env, bun, CLI, "gateway", "--supervise", "--port", String(port)], gatewayPid };
  }

  async function connect(transport: Transport, opts: ConnectOptions = FAST): Promise<BoxRuntime> {
    const rt = await connectBox("local", transport, opts);
    cleanups.push(() => rt.close());
    return rt;
  }

  function keep(rt: BoxRuntime, argv: string[]) {
    const errors: unknown[] = [];
    cleanups.push(keepGateway(rt, { argv, onError: (e) => errors.push(e) }));
    return errors;
  }

  test("connecting starts shoji-gateway, whose gateway answers on its port; a second client and a reconnect start no second one", async () => {
    const b = await box();
    const line = relay(path, b.scratch.env, b.scratch.dir);
    cleanups.push(() => line.cleanup());
    const rt = await connect(line.transport);
    const errors = keep(rt, b.argv);
    await expect.poll(() => health(b.port), { timeout: 15_000 }).toMatchObject({ ok: true, home: b.home });
    const t = await rt.get(GATEWAY_TERMINAL);
    expect(t).toMatchObject({ state: "live", parent: null });

    const other = await connect({ kind: "local", command: path, env: b.scratch.env });
    const otherErrors = keep(other, b.argv);
    line.kill();
    await expect.poll(() => rt.link).toBe("connected");
    await expect.poll(() => line.started()).toBe(2);
    await new Promise((r) => setTimeout(r, 1000));
    expect((await gateways(rt)).map((g) => g.address)).toEqual([t!.address]);
    expect([...errors, ...otherErrors]).toEqual([]);
  });

  test("restartGateway (after a setup): the gateway terminal is ended and started again, and its gateway answers", async () => {
    const b = await box();
    const rt = await connect({ kind: "local", command: path, env: b.scratch.env });
    const errors = keep(rt, b.argv);
    await expect.poll(() => health(b.port), { timeout: 15_000 }).toMatchObject({ ok: true });
    const [before] = await gateways(rt);
    const firstPid = b.gatewayPid();
    await restartGateway(rt, b.argv);
    const after = await gateways(rt);
    expect(after).toHaveLength(1);
    expect(after[0]!.address).not.toBe(before!.address);
    await expect.poll(async () => (b.gatewayPid() !== firstPid ? await health(b.port) : null), { timeout: 15_000 }).toMatchObject({ ok: true });
    expect(alive(firstPid!)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("two clients connecting at once start one gateway terminal between them", async () => {
    const b = await box();
    const transport: Transport = { kind: "local", command: path, env: b.scratch.env };
    const [x, y] = await Promise.all([connect(transport), connect(transport)]);
    const errors = [...keep(x, b.argv), ...keep(y, b.argv)];
    await expect.poll(() => health(b.port), { timeout: 15_000 }).toMatchObject({ ok: true });
    await new Promise((r) => setTimeout(r, 500));
    expect(await gateways(x)).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test("inside the terminal the supervisor restarts a crashed gateway; ending the terminal ends the gateway, and the next connect starts it again", async () => {
    const b = await box();
    const line = relay(path, b.scratch.env, b.scratch.dir);
    cleanups.push(() => line.cleanup());
    const rt = await connect(line.transport);
    keep(rt, b.argv);
    await expect.poll(() => health(b.port), { timeout: 15_000 }).toMatchObject({ ok: true });
    const first = b.gatewayPid()!;

    process.kill(first, "SIGKILL");
    await expect.poll(async () => (b.gatewayPid() !== first ? await health(b.port) : null), { timeout: 15_000 }).toMatchObject({ ok: true });
    const second = b.gatewayPid()!;

    const [t] = await gateways(rt);
    await rt.kill(t!.address);
    await expect.poll(() => alive(second), { timeout: 10_000 }).toBe(false);
    expect(await health(b.port)).toBeNull();

    line.kill(); // the next connect
    await expect.poll(async () => (await gateways(rt)).length, { timeout: 10_000 }).toBe(1);
    await expect.poll(() => health(b.port), { timeout: 15_000 }).toMatchObject({ ok: true });
    expect((await gateways(rt))[0]!.address).not.toBe(t!.address);
  });

  test("the gateway is reached through the port forwarded on the ssh that carries hc, the same port after a reconnect", async () => {
    const b = await box();
    const ssh = fakeSsh(path, b.scratch.env, b.scratch.dir);
    cleanups.push(() => ssh.cleanup());
    const localPort = await freeLocalPort();
    const rt = await connect({ kind: "ssh", target: "box", ssh: ssh.path, gateway: { port: b.port, localPort } });
    expect(rt.gatewayPort).toBe(localPort);
    keep(rt, b.argv);
    await expect.poll(() => health(localPort), { timeout: 15_000 }).toMatchObject({ ok: true, home: b.home });

    ssh.kill();
    await expect.poll(() => health(localPort)).toBeNull(); // the forward went with the line
    await expect.poll(() => rt.link, { timeout: 10_000 }).toBe("connected");
    await expect.poll(() => health(localPort), { timeout: 10_000 }).toMatchObject({ ok: true, home: b.home });
    const calls = ssh.calls();
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c.args).toEqual(sshArgs({ kind: "ssh", target: "box", gateway: { port: b.port, localPort } }));
    expect(rt.gatewayPort).toBe(localPort);
  });

  test("a box that can't be reached at startup is retried with the same backoff, and then opens as usual", async () => {
    const b = await box();
    const ssh = fakeSsh(path, b.scratch.env, b.scratch.dir);
    cleanups.push(() => ssh.cleanup());
    ssh.setDown(true);
    const localPort = await freeLocalPort();
    const rt = await connect({ kind: "ssh", target: "box", ssh: ssh.path, gateway: { port: b.port, localPort } }, { backoff: { firstMs: 50, maxMs: 200 }, silenceMs: 30_000 });
    expect(rt.link).toBe("reconnecting");
    expect(rt.linkProblem).toContain("Network is unreachable");
    keep(rt, b.argv);
    let opened = false;
    const spaces = BoxSpaces.open(rt).then((s) => {
      opened = true;
      cleanups.push(() => s.close());
      return s;
    });
    await new Promise((r) => setTimeout(r, 700));
    expect(ssh.calls().length).toBeGreaterThan(2);
    expect(opened).toBe(false);
    const links: string[] = [];
    rt.onLink((s) => links.push(s));

    ssh.setDown(false);
    await spaces;
    expect(links).toEqual(["connected"]);
    expect(rt.linkProblem).toBeNull();
    await expect.poll(() => health(localPort), { timeout: 15_000 }).toMatchObject({ ok: true, home: b.home });
  });
});

/** The box's live gateway terminals, from a fresh snapshot. */
function gateways(rt: BoxRuntime): Promise<TerminalInfo[]> {
  return new Promise((resolve) => {
    const stop = rt.watch({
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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isGateway(pid: number): boolean {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${CLI} gateway`);
  } catch {
    return false;
  }
}
