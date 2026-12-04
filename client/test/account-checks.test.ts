// Checking each claude entry's account (ticket 28): when (on connect, every 10 minutes, when the
// picker opens and the last check is over a minute old), one check at a time per box, and how
// (`claude auth status`, then `claude -p /usage` only when logged in, through the login shell with
// the entry's env). First on a fake runtime with fake timers; then on a real hc, with a fake
// `claude` that only the login shell's PATH has. Never a real claude.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { BoxRuntime, ExecOptions, ExecResult, LinkState } from "../src/runtime/runtime";
import { AccountChecks, type AccountSource } from "../src/space/account-checks";
import type { AgentStart } from "../src/space/agents";
import { BoxAgents } from "../src/space/box-agents";
import { accountLine } from "../src/space/claude-account";
import { findHc, scratchHc } from "./hc";

const AUTH = (email: string) => JSON.stringify({ loggedIn: true, email, planTier: "max_5x" });
const USAGE = "Current session: 17% used · resets Nov 27, 8:40pm (UTC)\nCurrent week (all models): 20% used · resets Nov 28, 1pm (UTC)\n";

interface Call {
  argv: string[];
  options: ExecOptions;
  done: (r: ExecResult) => void;
  fail: (e: Error) => void;
}

/** A runtime with only what the checks use: `exec` waits until the test answers it. */
function fakeRuntime() {
  const calls: Call[] = [];
  const linkCbs = new Set<(s: LinkState) => void>();
  const rt = {
    link: "connected" as LinkState,
    exec(argv: string[], options: ExecOptions = {}) {
      return new Promise<ExecResult>((done, fail) => calls.push({ argv, options, done, fail }));
    },
    onLink(cb: (s: LinkState) => void) {
      linkCbs.add(cb);
      return () => linkCbs.delete(cb);
    },
    setLink(s: LinkState) {
      rt.link = s;
      for (const cb of linkCbs) cb(s);
    },
  };
  return { rt, calls };
}

function fakeSource(entries: Record<string, AgentStart>) {
  const cbs = new Set<() => void>();
  const source: AccountSource & { set(e: Record<string, AgentStart>): void } = {
    async claudeChecks() {
      return Object.entries(entries).map(([name, start]) => ({ name, start }));
    },
    onChange(cb) {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
    set(e) {
      entries = e;
      for (const cb of cbs) cb();
    },
  };
  return source;
}

const flush = () => vi.advanceTimersByTimeAsync(0);
const ok = (stdout: string, code = 0): ExecResult => ({ code, stdout, stderr: "" });

describe("account checks: schedule and order (fake runtime)", () => {
  let now: number;
  beforeEach(() => {
    vi.useFakeTimers();
    now = Date.UTC(2026, 10, 27, 12, 0);
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  const two = () =>
    fakeSource({
      claude: { argv: ["claude"], env: {} },
      ultra: { argv: ["/opt/claude"], env: { CLAUDE_CONFIG_DIR: "/h/.claude-ultra" } },
    });

  test("on connect each entry is checked, one at a time: auth status, then /usage when logged in, through the login shell with its env", async () => {
    const { rt, calls } = fakeRuntime();
    const checks = AccountChecks.open(rt, two());
    const changes = vi.fn();
    checks.onChange(changes);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ argv: ["claude", "auth", "status"], options: { loginShell: true, env: {} } });
    calls[0]!.done(ok(AUTH("a@example.com")));
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ argv: ["claude", "-p", "/usage"], options: { loginShell: true } });
    calls[1]!.done(ok(USAGE));
    await flush();
    expect(checks.reading("claude")).toMatchObject({ at: now, auth: { email: "a@example.com" } });
    expect(accountLine(checks.reading("claude"), now)).toBe("max_5x · a@example.com · 9h 17% · week(1d1h) 20%");
    expect(changes).toHaveBeenCalledTimes(1);
    // Then the next entry, with its own program and env; logged out, so no /usage.
    expect(calls).toHaveLength(3);
    expect(calls[2]).toMatchObject({ argv: ["/opt/claude", "auth", "status"], options: { loginShell: true, env: { CLAUDE_CONFIG_DIR: "/h/.claude-ultra" } } });
    calls[2]!.done(ok(JSON.stringify({ loggedIn: false }), 1));
    await flush();
    expect(calls).toHaveLength(3);
    expect(accountLine(checks.reading("ultra"), now)).toBe("logged out");
    checks.close();
  });

  test("every 10 minutes again; the picker opening checks only readings over a minute old, and never twice at once", async () => {
    const { rt, calls } = fakeRuntime();
    const checks = AccountChecks.open(rt, two());
    const answer = async () => {
      // Answer whatever is asked until nothing more is: logged out, so one call per entry.
      for (let i = 0; i < 10 && calls.some((c) => !("answered" in c)); i++) {
        for (const c of calls.filter((c) => !("answered" in c))) {
          Object.assign(c, { answered: true });
          c.done(ok('{"loggedIn": false}', 1));
        }
        await flush();
      }
    };
    await flush();
    await answer();
    expect(calls).toHaveLength(2);
    // Fresh: opening the picker asks nothing.
    await vi.advanceTimersByTimeAsync(30_000);
    checks.opened();
    await flush();
    expect(calls).toHaveLength(2);
    // Over a minute old: it asks again, and opening it twice meanwhile doesn't queue a second round.
    await vi.advanceTimersByTimeAsync(31_000);
    checks.opened();
    checks.opened();
    await flush();
    expect(calls).toHaveLength(3);
    checks.opened();
    await answer();
    expect(calls).toHaveLength(4);
    expect(checks.reading("claude")?.at).toBe(now + 61_000);
    // 10 minutes after it was made: both again.
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 61_000);
    await answer();
    expect(calls).toHaveLength(6);
    checks.close();
  });

  test("a reconnect checks again; nothing is asked while the line is down; a dropped line leaves the last reading", async () => {
    const { rt, calls } = fakeRuntime();
    const checks = AccountChecks.open(rt, fakeSource({ claude: { argv: ["claude"], env: {} } }));
    await flush();
    calls[0]!.done(ok(AUTH("a@example.com")));
    await flush();
    calls[1]!.done(ok(USAGE));
    await flush();
    rt.setLink("reconnecting");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    checks.opened();
    await flush();
    expect(calls).toHaveLength(2);
    rt.setLink("connected");
    await flush();
    expect(calls).toHaveLength(3);
    rt.link = "reconnecting";
    calls[2]!.fail(new Error("line dropped"));
    await flush();
    expect(checks.reading("claude")).toMatchObject({ at: now, auth: { email: "a@example.com" } });
    checks.close();
  });

  test("a check that fails while the line is up reads as unknown; a new entry is checked when the list changes, a removed one forgotten", async () => {
    const { rt, calls } = fakeRuntime();
    const source = fakeSource({ claude: { argv: ["claude"], env: {} } });
    const checks = AccountChecks.open(rt, source);
    await flush();
    calls[0]!.fail(new Error("spawn_failed"));
    await flush();
    expect(accountLine(checks.reading("claude"), now)).toBe("account unknown");
    source.set({ other: { argv: ["claude"], env: { CLAUDE_CONFIG_DIR: "/o" } } });
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.options.env).toEqual({ CLAUDE_CONFIG_DIR: "/o" });
    expect(checks.reading("claude")).toBeNull();
    checks.close();
  });

  test("the readings carry no email into anything but the reading itself", async () => {
    const { rt, calls } = fakeRuntime();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const checks = AccountChecks.open(rt, fakeSource({ claude: { argv: ["claude"], env: {} } }));
    await flush();
    calls[0]!.done(ok(AUTH("secret@example.com")));
    await flush();
    calls[1]!.fail(new Error("boom"));
    await flush();
    expect(JSON.stringify([log.mock.calls, warn.mock.calls])).not.toContain("secret@");
    log.mockRestore();
    warn.mockRestore();
    checks.close();
  });
});

const hc = findHc();
if ("missing" in hc) console.warn(`skipping account checks on hc: ${hc.missing}`);

describe.skipIf("missing" in hc)("account checks on a real hc, with a fake claude", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let rt: BoxRuntime;

  beforeAll(async () => {
    scratch = scratchHc(path);
    mkdirSync(join(scratch.dir, ".config", "shoji"), { recursive: true });
    mkdirSync(join(scratch.dir, "bin"));
    // Logged in only with its own config dir; says which dir it was given.
    writeFileSync(
      join(scratch.dir, "bin", "claude"),
      `#!/bin/sh
if [ "$1 $2" = "auth status" ]; then
  if [ -z "$CLAUDE_CONFIG_DIR" ]; then echo '{"loggedIn": false}'; exit 1; fi
  printf '{"loggedIn": true, "email": "u@example.com", "planTier": "max_20x", "configDirectory": "%s"}\\n' "$CLAUDE_CONFIG_DIR"; exit 0
fi
if [ "$1 $2" = "-p /usage" ]; then echo 'Current week (all models): 91% used · resets Nov 28, 1pm (UTC)'; exit 0; fi
exit 2
`,
    );
    chmodSync(join(scratch.dir, "bin", "claude"), 0o755);
    writeFileSync(join(scratch.dir, ".bashrc"), `export PATH="$HOME/bin:$PATH"\n`);
    scratch.env.PATH = "/usr/bin:/bin";
    scratch.env.SHELL = "/bin/bash";
    delete scratch.env.CLAUDE_CONFIG_DIR;
    writeFileSync(
      join(scratch.dir, ".config", "shoji", "box.json"),
      JSON.stringify({
        agents: [
          { name: "claude", kind: "claude" },
          { name: "ultra", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" } },
          { name: "pi", kind: "pi" },
          // A wrapper command: checked with its `check`, not as `sh auth status`.
          { name: "wrapped", kind: "claude", command: ["sh", "-c", "exec claude --wrapped"], check: ["claude"], env: { CLAUDE_CONFIG_DIR: "~/.claude-wrapped" } },
          { name: "bare-wrapper", kind: "claude", command: ["sh", "-c", "exec claude"], env: { CLAUDE_CONFIG_DIR: "~/.claude-bare" } },
        ],
      }),
    );
    rt = await connectBox("local", { kind: "local", command: path, env: scratch.env });
  });
  afterAll(() => {
    rt?.close();
    scratch?.stop();
  });

  test("each claude entry is read with its own env, through the login shell's PATH; pi isn't checked", async () => {
    const agents = BoxAgents.open(rt, { detect: false });
    const checks = AccountChecks.open(rt, agents);
    await expect.poll(() => checks.reading("ultra"), { timeout: 15_000 }).not.toBeNull();
    await expect.poll(() => checks.reading("claude"), { timeout: 15_000 }).not.toBeNull();
    const now = Date.now();
    expect(accountLine(checks.reading("claude"), now)).toBe("logged out");
    expect(accountLine(checks.reading("ultra"), now)).toMatch(/^max_20x · u@example\.com · week\((\d+d)?\d+h\) 91%$/);
    expect(checks.reading("ultra")?.usage).toEqual([{ label: "Current week (all models)", short: "week", percent: 91, resets: "Nov 28, 1pm", zone: "UTC", main: true }]);
    expect(checks.reading("pi")).toBeNull();
    await expect.poll(() => checks.reading("wrapped"), { timeout: 15_000 }).not.toBeNull();
    expect(accountLine(checks.reading("wrapped"), now)).toMatch(/^max_20x · u@example\.com · /);
    // Without `check`, a wrapper's program (sh) can't tell its account.
    await expect.poll(() => checks.reading("bare-wrapper"), { timeout: 15_000 }).not.toBeNull();
    expect(accountLine(checks.reading("bare-wrapper"), now)).toBe("account unknown");
    checks.close();
    agents.close();
  });
});
