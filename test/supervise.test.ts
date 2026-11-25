// `shoji gateway --supervise`: keeps one gateway of its home up on a fixed port, restarting it
// when it exits, and stands by while a gateway it didn't start (`show`'s fallback) holds the port.
// Every gateway here has a temp SHOJI_HOME and a free port, never the user's own.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("HERDR_") && !k.startsWith("HC_")));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

function freePort(): number {
  const s = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = s.port;
  s.stop(true);
  return port;
}

/** A temp home and a free port; whatever gateways run there are stopped afterwards. */
function scratch() {
  const home = mkdtempSync(join(tmpdir(), "shoji-sup-"));
  const port = freePort();
  const env = { ...baseEnv, SHOJI_HOME: home, SHOJI_PORT: String(port), SHOJI_HERDR: "/bin/false" };
  const pids = new Set<number>();
  const procs: ReturnType<typeof Bun.spawn>[] = [];
  const gwPid = () => (existsSync(join(home, "gateway.pid")) ? Number(readFileSync(join(home, "gateway.pid"), "utf8").trim()) : undefined);
  cleanups.push(() => {
    for (const p of procs) p.kill("SIGKILL");
    // Gateways this test saw, and only if the pid is still one of this home's gateways.
    for (const pid of pids) if (isGateway(pid)) process.kill(pid, "SIGKILL");
    rmSync(home, { recursive: true, force: true });
  });
  return {
    home, port, env,
    /** The gateway now running for this home (from its pid file), remembered for cleanup. */
    gatewayPid() {
      const pid = gwPid();
      if (pid) pids.add(pid);
      return pid;
    },
    spawn(args: string[]) {
      const p = Bun.spawn(["bun", CLI, ...args], { env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      procs.push(p);
      return p;
    },
    async run(args: string[]) {
      const p = Bun.spawn(["bun", CLI, ...args], { env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
      return { code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() };
    },
  };
}

/** Only ever signal a pid that is still a gateway from this repo's CLI, never a recycled one. */
function isGateway(pid: number): boolean {
  const cmd = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]).stdout.toString();
  return cmd.includes(`${CLI} gateway`);
}

async function health(port: number): Promise<any> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function until<T>(what: string, f: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Whether `pid` is a direct child of `parent`. */
const childOf = (pid: number, parent: number) => Number(Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid)]).stdout.toString().trim()) === parent;

test("--supervise starts a gateway on its port and restarts it when it crashes or exits", async () => {
  const s = scratch();
  const sup = s.spawn(["gateway", "--supervise", "--port", String(s.port)]);
  await until("the gateway", async () => (await health(s.port))?.home === s.home);
  const first = await until("its pid", () => s.gatewayPid());
  expect(childOf(first, sup.pid)).toBe(true);

  // A crash: the gateway is killed outright, and its port and pid files are left behind.
  process.kill(first, "SIGKILL");
  const second = await until("a restarted gateway", async () => {
    const pid = s.gatewayPid();
    return pid && pid !== first && (await health(s.port)) ? pid : undefined;
  });
  expect(childOf(second, sup.pid)).toBe(true);

  // A clean exit is restarted too.
  process.kill(second, "SIGTERM");
  const third = await until("another restarted gateway", async () => {
    const pid = s.gatewayPid();
    return pid && pid !== second && (await health(s.port)) ? pid : undefined;
  });
  expect(childOf(third, sup.pid)).toBe(true);
  expect(Number(readFileSync(join(s.home, "gateway.port"), "utf8"))).toBe(s.port);

  // Ending the supervisor (hc hangs up its terminal) ends its gateway too.
  sup.kill("SIGHUP");
  expect(await sup.exited).toBe(0);
  await until("the gateway to stop", async () => !(await health(s.port)) && !alive(third));
}, 30_000);

test("a supervisor stands by while `show`'s gateway holds the port, then takes over when it goes; never two gateways", async () => {
  const s = scratch();
  // `show` outside Shoji: its fallback starts a gateway (SHOJI_PORT is the free port here).
  const ensured = await s.run(["gateway", "--ensure"]);
  expect(ensured.code).toBe(0);
  expect(Number(ensured.out.trim())).toBe(s.port);
  const external = await until("show's gateway", () => s.gatewayPid());

  const sup = s.spawn(["gateway", "--supervise", "--port", String(s.port)]);
  const out = (async () => new Response(sup.stdout).text())();
  await Bun.sleep(1500);
  // It started nothing of its own: the same gateway, and only it, still answers.
  expect(s.gatewayPid()).toBe(external);
  expect(alive(external)).toBe(true);

  // `show` while supervised still finds the one gateway.
  const again = await s.run(["gateway", "--ensure"]);
  expect(Number(again.out.trim())).toBe(s.port);
  expect(s.gatewayPid()).toBe(external);

  // Once show's gateway stops, the supervisor starts its own on the same port.
  process.kill(external, "SIGTERM");
  const own = await until("the supervisor's gateway", async () => {
    const pid = s.gatewayPid();
    return pid && pid !== external && (await health(s.port)) ? pid : undefined;
  });
  expect(childOf(own, sup.pid)).toBe(true);

  sup.kill("SIGTERM");
  await sup.exited;
  expect(await out).toContain("already running");
}, 30_000);

test("a gateway that finds this home's gateway already on its port steps aside instead of moving to another port", async () => {
  const s = scratch();
  const first = s.spawn(["gateway"]);
  await until("the first gateway", () => health(s.port));
  s.gatewayPid();
  // As if the second start raced the first: the first has the port, but its port file isn't there yet.
  unlinkSync(join(s.home, "gateway.port"));
  const second = await s.run(["gateway"]);
  expect(second.code).toBe(1);
  expect(second.err).toContain(`gateway already running on port ${s.port}`);
  // Only the first runs, and it still has the port.
  expect((await health(s.port))?.home).toBe(s.home);
  first.kill("SIGTERM");
  await first.exited;
});

test("a gateway with --port refuses a port another program holds, rather than move", async () => {
  const s = scratch();
  const squatter = Bun.listen({ hostname: "127.0.0.1", port: s.port, socket: { data() {} } });
  cleanups.push(() => squatter.stop(true));
  const r = await s.run(["gateway", "--port", String(s.port)]);
  expect(r.code).toBe(1);
  expect(r.err).toContain(`port ${s.port} is taken`);
  expect(existsSync(join(s.home, "gateway.port"))).toBe(false);
});
