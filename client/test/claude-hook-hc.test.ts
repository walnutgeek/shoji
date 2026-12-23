// src/hooks/claude-status.sh inside a real hc terminal, started the way claude starts hooks: in a
// session of its own with no controlling terminal (so /dev/tty fails), its payload on a pipe. The
// "claude" here is a Node stand-in; CI has no claude. Its reports must reach hc as the terminal's
// status, and the hook must leave a claude that reports by itself alone. Its session id must reach hc
// as the terminal's labels, and that of an agent it starts itself must not.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { BoxEvent, BoxRuntime } from "../src/runtime/runtime";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping claude hook tests: ${hc.missing}`);
const HOOK = join(import.meta.dirname, "..", "..", "src", "hooks", "claude-status.sh");

/**
 * A stand-in claude: optionally reports a status itself (as claude 2.1.326 does when the terminal
 * answers `OSC 7501;?`), then runs the hook once per event named in argv, the way claude does
 * (detached = a new session, no tty; payload on stdin), waiting for each, then idles.
 */
const STAND_IN = `
const { spawn } = require("node:child_process");
const [hook, native, ...events] = process.argv.slice(2);
if (native) process.stdout.write("\\x1b]7501;state=" + native + ":app=claude-code\\x1b\\\\");
const payloads = {
  SessionStart: { hook_event_name: "SessionStart", source: "startup" },
  UserPromptSubmit: { hook_event_name: "UserPromptSubmit", prompt: "hi" },
  Notification: { hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission" },
  Stop: { hook_event_name: "Stop", stop_hook_active: false },
};
(async () => {
  for (const e of events) {
    await new Promise((done) => {
      const p = spawn("sh", [hook], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
      p.on("exit", done);
      p.stdin.end(JSON.stringify({ session_id: "s", cwd: process.cwd(), ...payloads[e] }));
    });
    // Each step's report lands before the next, so the test can see them in order.
    await new Promise((r) => setTimeout(r, 150));
  }
  process.stdout.write("hooks-ran\\n");
  setInterval(() => {}, 1 << 30);
})();
`;

/**
 * A stand-in claude in a tree of processes: each step is `<how>:<session id>`. `self` runs the hook
 * for its own session, as claude does (through a shell, in a session of its own). `tool` starts a
 * nested stand-in the way claude's shell tool starts `claude -p` (a new session, piped, behind a
 * shell); `inline` starts one that keeps the terminal; `orphan` one that is left behind when this
 * one ends. `exit` ends.
 */
const TREE = `
const { spawn } = require("node:child_process");
const [hook, ...steps] = process.argv.slice(2);
const sh = (script, detached, wait = true) => new Promise((done) => {
  const p = spawn("/bin/sh", ["-c", script], { detached, stdio: ["pipe", "ignore", "ignore"] });
  p.on("exit", done);
  return wait ? p : (p.unref(), done());
});
const q = (s) => "'" + s + "'";
const nested = (id) => [process.execPath, __filename, hook, "self:" + id, "exit"].map(q).join(" ");
(async () => {
  for (const step of steps) {
    const [how, id] = step.split(":");
    if (how === "self") {
      await new Promise((done) => {
        const p = spawn("/bin/sh", ["-c", q(hook)], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
        p.on("exit", done);
        p.stdin.end(JSON.stringify({ session_id: id, cwd: process.cwd(), hook_event_name: "UserPromptSubmit", prompt: "hi" }));
      });
    } else if (how === "tool") await sh(nested(id) + "; true", true);
    else if (how === "inline") await sh(nested(id) + "; true", false);
    else if (how === "orphan") await sh("sleep 1; " + nested(id) + "; true", true, false);
    else process.exit(0);
  }
  process.stdout.write("steps-done\\n");
  setInterval(() => {}, 1 << 30);
})();
`;

describe.skipIf("missing" in hc)("claude's status hook in an hc terminal", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let rt: BoxRuntime;
  let script: string;
  let tree: string;

  beforeAll(async () => {
    scratch = scratchHc(path);
    script = join(scratch.dir, "stand-in-claude.cjs");
    writeFileSync(script, STAND_IN);
    tree = join(scratch.dir, "stand-in-tree.cjs");
    writeFileSync(tree, TREE);
    rt = await connectBox("local", { kind: "local", command: path, env: scratch.env });
  });
  afterAll(() => {
    rt?.close();
    scratch?.stop();
  });

  async function claude(native: string, events: string[], env: Record<string, string> = {}) {
    const seen: BoxEvent[] = [];
    const stop = rt.watch({ onSnapshot: () => {}, onEvent: (e) => seen.push(e) });
    const t = await rt.run({ argv: ["env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), process.execPath, script, HOOK, native, ...events] });
    await expect.poll(() => rt.read(t.address), { timeout: 15_000 }).toContain("hooks-ran");
    await new Promise((r) => setTimeout(r, 200));
    stop();
    return seen.filter((e): e is Extract<BoxEvent, { type: "status" }> => e.type === "status" && e.address === t.address).map((e) => e.status);
  }

  test("a hook without a terminal of its own reaches claude's: each event's status lands in hc", async () => {
    const said = await claude("", ["SessionStart", "UserPromptSubmit", "Notification", "Stop"]);
    expect(said).toEqual([
      { state: "idle", app: "claude-code", kind: null, message: "shoji-hook" },
      { state: "working", app: "claude-code", kind: null, message: "shoji-hook" },
      { state: "blocked", app: "claude-code", kind: "permission", message: "shoji-hook" },
      { state: "done", app: "claude-code", kind: null, message: "shoji-hook" },
    ]);
  });

  test("a claude that reports its own status is left to it", async () => {
    const said = await claude("working", ["Notification", "Stop"], { SHOJI_HC: path });
    expect(said).toEqual([{ state: "working", app: "claude-code", kind: null, message: null }]);
  });

  /** Runs the steps (`TREE`) in a terminal of their own, behind the login shell and a wrapper that stays; its labels once `until` shows on its screen. */
  async function sessionAfter(steps: string[], opts: { labels?: Record<string, string>; until?: string; wrapper?: string } = {}) {
    const wrapper = opts.wrapper ?? '"$@"; echo wrapper-goes-on; exec sleep 600';
    const t = await rt.run({ argv: ["env", `SHOJI_HC=${path}`, "sh", "-c", wrapper, "wrapper", process.execPath, tree, HOOK, ...steps], labels: opts.labels, loginShell: true });
    await expect.poll(() => rt.read(t.address), { timeout: 15_000 }).toContain(opts.until ?? "steps-done");
    return { address: t.address, id: async () => (await rt.get(t.address))!.labels["shoji-session"] };
  }

  test("claude's session id is on its terminal, behind a wrapper too, and follows /clear", async () => {
    expect(await (await sessionAfter(["self:id-1"])).id()).toBe("claude:id-1");
    expect(await (await sessionAfter(["self:id-1", "self:id-1", "self:id-2"])).id()).toBe("claude:id-2");
    // Resumed by the client, which put the id there; then cleared.
    expect(await (await sessionAfter(["self:id-1", "self:id-2"], { labels: { "shoji-session": "claude:id-1" } })).id()).toBe("claude:id-2");
    // The wrapper starts another claude once the first has ended.
    expect(await (await sessionAfter(["self:id-1", "exit"], { wrapper: `"$@"; '${process.execPath}' '${tree}' '${HOOK}' self:id-2`, until: "steps-done" })).id()).toBe("claude:id-2");
  });

  test("an agent that claude starts in the same terminal leaves claude's id there", async () => {
    expect(await (await sessionAfter(["self:id-1", "tool:nested", "inline:nested"])).id()).toBe("claude:id-1");
    // The main one goes on changing it afterwards.
    expect(await (await sessionAfter(["self:id-1", "tool:nested", "self:id-2", "tool:nested"])).id()).toBe("claude:id-2");
    // Nothing reported yet (the first hook failed): a nested agent has no terminal of its own.
    expect(await (await sessionAfter(["tool:nested"])).id()).toBeUndefined();
  });

  test("a nested agent left behind changes nothing, whether the terminal finished or its wrapper goes on", async () => {
    for (const how of [{ until: "wrapper-goes-on" }, { until: "bye", wrapper: '"$@"; echo bye' }]) {
      const t = await sessionAfter(["self:id-1", "orphan:nested", "exit"], how);
      await new Promise((r) => setTimeout(r, 2500));
      expect(await t.id()).toBe("claude:id-1");
    }
  });
});
