// src/hooks/claude-status.sh inside a real hc terminal, started the way claude starts hooks: in a
// session of its own with no controlling terminal (so /dev/tty fails), its payload on a pipe. The
// "claude" here is a Node stand-in; CI has no claude. Its reports must reach hc as the terminal's
// status, and the hook must leave a claude that reports by itself alone.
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

describe.skipIf("missing" in hc)("claude's status hook in an hc terminal", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let rt: BoxRuntime;
  let script: string;

  beforeAll(async () => {
    scratch = scratchHc(path);
    script = join(scratch.dir, "stand-in-claude.cjs");
    writeFileSync(script, STAND_IN);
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
});
