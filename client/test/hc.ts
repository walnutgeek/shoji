// Finds the pinned hc for tests and gives each test file its own isolated hc session.
// hc: $SHOJI_HC, else ~/.local/bin/herdr-core (where CI installs it, ticket 01).
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { scratchHcEnv } from "../src/runtime/connect";

export function pinnedHcVersion(): string {
  const toml = readFileSync(join(import.meta.dirname, "..", "..", "mise.toml"), "utf8");
  const m = toml.match(/^HC_VERSION = "([^"]+)"$/m);
  if (!m) throw new Error("HC_VERSION missing from mise.toml");
  return m[1]!;
}

/** The pinned hc binary, or why there is none (tests then skip). */
export function findHc(): { path: string } | { missing: string } {
  const path = process.env.SHOJI_HC || join(homedir(), ".local", "bin", "herdr-core");
  const want = `hc ${pinnedHcVersion()}`;
  if (!existsSync(path)) return { missing: `no hc at ${path} (set SHOJI_HC, or run scripts/install-hc.sh)` };
  const have = execFileSync(path, ["--version"], { encoding: "utf8" }).trim();
  if (have !== want) return { missing: `${path} is ${have}, the pin is ${want}` };
  return { path };
}

/**
 * A scratch HOME, XDG dirs and HC_SESSION, so the test's core is never the developer's.
 * `stop()` stops that core and removes the directory.
 */
/**
 * A temp dir short enough for hc's socket inside it: Unix socket paths max out around 104 bytes,
 * and macOS's tmpdir() is a long /var/folders/... path, so Unix uses /tmp.
 */
export function shortTempDir(prefix: string): string {
  return mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", prefix));
}

export function scratchHc(hc: string, opts: { heartbeatMs?: number } = {}) {
  const dir = shortTempDir("shoji-hc-");
  const env = scratchHcEnv(process.env, dir, "shoji-test");
  // The core reads this when it starts (autostarted by the first `connect`); default 15 s.
  if (opts.heartbeatMs) env.HC_HEARTBEAT_MS = String(opts.heartbeatMs);
  return {
    env,
    dir,
    /** Run an hc CLI verb against this core, e.g. `server restart`. */
    cli(...args: string[]): string {
      return execFileSync(hc, args, { env, encoding: "utf8", timeout: 15_000 });
    },
    stop() {
      try {
        execFileSync(hc, ["server", "stop"], { env, stdio: "ignore", timeout: 10_000 });
      } catch {
        // No core was running (e.g. it never started); nothing to stop.
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * A stand-in for `ssh box herdr-core connect` that a test can break: each `connect` runs through a
 * wrapper script that records its pid, so the test can kill it (a dropped line), stop it (a
 * silently dead line), or make new ones fail (an unreachable box).
 */
export function relay(hc: string, env: NodeJS.ProcessEnv, dir: string) {
  const script = join(dir, "relay.sh");
  const pids = join(dir, "relay.pids");
  const down = join(dir, "relay.down");
  writeFileSync(
    script,
    `#!/bin/sh\nif [ -e '${down}' ]; then echo 'box unreachable' >&2; exit 255; fi\necho $$ >> '${pids}'\nexec '${hc}' "$@"\n`,
  );
  chmodSync(script, 0o755);
  const all = () => (existsSync(pids) ? readFileSync(pids, "utf8").split("\n").filter(Boolean).map(Number) : []);
  // Only ever signal a pid that is still one of these relays, never a recycled one.
  const ours = (pid: number) => {
    try {
      return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`${hc} connect`);
    } catch {
      return false;
    }
  };
  const signal = (pid: number | undefined, sig: NodeJS.Signals) => {
    try {
      if (pid && ours(pid)) process.kill(pid, sig);
    } catch {}
  };
  return {
    transport: { kind: "local" as const, command: script, env },
    /** How many relays have started (one per connection the adapter opened). */
    started: () => all().length,
    current: () => all().at(-1),
    kill: () => signal(all().at(-1), "SIGKILL"),
    freeze: () => signal(all().at(-1), "SIGSTOP"),
    thaw: () => signal(all().at(-1), "SIGCONT"),
    /** New connections fail (or succeed again) until changed. */
    setDown(isDown: boolean) {
      if (isDown) writeFileSync(down, "");
      else rmSync(down, { force: true });
    },
    /** Leave no stopped or running relay behind. */
    cleanup() {
      for (const pid of all()) {
        signal(pid, "SIGCONT");
        signal(pid, "SIGKILL");
      }
    },
  };
}

/**
 * A stand-in for `ssh` (this machine can't ssh to itself): it takes ssh's command line, forwards
 * each `-L lp:host:rp` with a real listener on lp, and runs the scratch hc's `connect` in place of
 * the remote command, over pipes, so killing it ends both the line and the forward, as with ssh.
 * With `-o ExitOnForwardFailure=yes`, a local port it can't listen on makes it exit 255, as ssh
 * does. Each start is logged with its pid and arguments.
 */
export function fakeSsh(hc: string, env: NodeJS.ProcessEnv, dir: string) {
  const script = join(dir, "fake-ssh.mjs");
  const wrapper = join(dir, "ssh");
  const calls = join(dir, "ssh.calls");
  const down = join(dir, "ssh.down");
  writeFileSync(
    script,
    `import { spawn } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { createServer, connect } from "node:net";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ pid: process.pid, args }) + "\\n");
if (existsSync(${JSON.stringify(down)})) { process.stderr.write("ssh: connect to host: Network is unreachable\\n"); process.exit(255); }
const opts = [], forwards = [], rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "-o") opts.push(args[++i]);
  else if (args[i] === "-L") forwards.push(args[++i]);
  else rest.push(args[i]);
}
const [target, command] = rest;
if (!target || !command || !command.endsWith(" connect")) { process.stderr.write("fake ssh: expected <target> '<hc> connect', got " + JSON.stringify(rest) + "\\n"); process.exit(255); }
const exitOnFailure = opts.includes("ExitOnForwardFailure=yes");
const servers = [];
for (const f of forwards) {
  const [lp, host, rp] = f.split(":");
  const srv = createServer((sock) => { const up = connect(Number(rp), host); sock.pipe(up); up.pipe(sock); up.on("error", () => sock.destroy()); sock.on("error", () => up.destroy()); });
  await new Promise((resolve) => {
    srv.once("error", (e) => { process.stderr.write("bind [127.0.0.1]:" + lp + ": " + e.message + "\\n"); if (exitOnFailure) process.exit(255); resolve(); });
    srv.listen(Number(lp), "127.0.0.1", resolve);
  });
  servers.push(srv);
}
// Every fd above stderr closed, as the client does for a local connect: the core it may start
// must not hold whatever this process inherited.
const close = 'for fd in $(ls /dev/fd); do [ "$fd" -gt 2 ] && eval "exec $fd>&-"; done 2>/dev/null; exec "$@"';
const child = spawn("/bin/bash", ["-c", close, "bash", ${JSON.stringify(hc)}, "connect"], { env: ${JSON.stringify(env)}, stdio: ["pipe", "pipe", "pipe"] });
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
child.stdin.on("error", () => {});
process.stdout.on("error", () => {});
child.on("exit", (code) => { for (const s of servers) s.close(); process.exit(code ?? 255); });
process.on("SIGTERM", () => { child.kill(); process.exit(255); });
`,
  );
  writeFileSync(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`);
  chmodSync(wrapper, 0o755);
  const all = (): { pid: number; args: string[] }[] =>
    existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const ours = (pid: number) => {
    try {
      return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(script);
    } catch {
      return false;
    }
  };
  return {
    /** The `ssh` program to give the client. */
    path: wrapper,
    /** Every start so far, with its arguments. */
    calls: all,
    /** Drops the line the way a dead ssh does: the newest one is killed outright. */
    kill() {
      const pid = all().at(-1)?.pid;
      if (pid && ours(pid)) process.kill(pid, "SIGKILL");
    },
    /** New starts fail (or succeed again), like an unreachable box. */
    setDown(isDown: boolean) {
      if (isDown) writeFileSync(down, "");
      else rmSync(down, { force: true });
    },
    cleanup() {
      for (const { pid } of all()) {
        try {
          if (ours(pid)) process.kill(pid, "SIGKILL");
        } catch {}
      }
    },
  };
}
