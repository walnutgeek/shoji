// src/pi/shoji-status.ts inside a real hc terminal. The "pi" here is a Node stand-in that loads the
// extension the way pi does (its default export, handed an `on`) and fires pi's events at it; CI
// has no pi. Its reports go out on the stand-in's stdout, the terminal, and must reach hc as the
// terminal's status; a pi that reports by itself must be left alone. (A real pi 0.85.1 run is
// recorded in docs/slice-2-spec.md → Status.)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { BoxEvent, BoxRuntime } from "../src/runtime/runtime";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping pi extension tests: ${hc.missing}`);
const EXTENSION = join(import.meta.dirname, "..", "..", "src", "pi", "shoji-status.ts");

/** argv: extension, a status to report itself first ("" for none), then events (`ui_prompt_start=Title`). */
const STAND_IN = `
const [ext, native, ...events] = process.argv.slice(2);
const handlers = {};
const pi = { on: (name, h) => (handlers[name] ??= []).push(h) };
if (native) process.stdout.write("\\x1b]7501;state=" + native + ":app=pi\\x1b\\\\");
(async () => {
  (await import(ext)).default(pi);
  for (const e of events) {
    const [name, title] = e.split("=");
    const event = { type: name, title, messages: [{ role: "assistant", stopReason: "stop" }] };
    const sessionManager = { getSessionId: () => process.env.STAND_IN_SESSION, getSessionFile: () => "/s.jsonl" };
    if (name === "session_start" && title) process.env.STAND_IN_SESSION = title;
    for (const h of handlers[name] ?? []) await h(event, { mode: "tui", sessionManager });
    // Each step's report lands before the next (the extension first asks hc), so the test sees them in order.
    await new Promise((r) => setTimeout(r, 300));
  }
  process.stdout.write("events-fired\\n");
  setInterval(() => {}, 1 << 30);
})();
`;

describe.skipIf("missing" in hc)("pi's status extension in an hc terminal", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let rt: BoxRuntime;
  let script: string;

  beforeAll(async () => {
    scratch = scratchHc(path);
    script = join(scratch.dir, "stand-in-pi.mjs");
    writeFileSync(script, STAND_IN);
    rt = await connectBox("local", { kind: "local", command: path, env: scratch.env });
  });
  afterAll(() => {
    rt?.close();
    scratch?.stop();
  });

  async function pi(native: string, events: string[]) {
    const seen: BoxEvent[] = [];
    const stop = rt.watch({ onSnapshot: () => {}, onEvent: (e) => seen.push(e) });
    // SHOJI_HC: the extension asks this hc (not ~/.local/bin's) whether pi reports by itself.
    const argv = ["env", `SHOJI_HC=${path}`, process.execPath, script, pathToFileURL(EXTENSION).href, native, ...events];
    const t = await rt.run({ argv });
    await expect.poll(() => rt.read(t.address), { timeout: 15_000 }).toContain("events-fired");
    await new Promise((r) => setTimeout(r, 200));
    stop();
    return seen.filter((e): e is Extract<BoxEvent, { type: "status" }> => e.type === "status" && e.address === t.address).map((e) => e.status);
  }

  test("each lifecycle point's status lands in hc, from pi's own stdout", async () => {
    const said = await pi("", ["session_start", "agent_start", "ui_prompt_start=Allow rm?", "ui_prompt_end", "agent_end", "agent_settled"]);
    expect(said).toEqual([
      { state: "idle", app: "pi", kind: null, message: null },
      { state: "working", app: "pi", kind: null, message: null },
      { state: "blocked", app: "pi", kind: null, message: "Allow rm?" },
      { state: "working", app: "pi", kind: null, message: null },
      { state: "done", app: "pi", kind: null, message: null },
    ]);
  });

  test("a pi that reports its own status is left to it", async () => {
    const said = await pi("working", ["session_start", "agent_start", "agent_end", "agent_settled"]);
    expect(said).toEqual([{ state: "working", app: "pi", kind: null, message: null }]);
  });

  test("pi's session id is on its terminal, follows /new, and is still there once pi has ended", async () => {
    const argv = (...events: string[]) => ["env", `SHOJI_HC=${path}`, process.execPath, script, pathToFileURL(EXTENSION).href, "working", ...events];
    const t = await rt.run({ argv: argv("session_start=0199-a", "agent_start", "session_start=0199-b") });
    await expect.poll(() => rt.read(t.address), { timeout: 15_000 }).toContain("events-fired");
    expect((await rt.get(t.address))?.labels["shoji-session"]).toBe("pi:0199-b");
    await rt.kill(t.address);
    expect((await rt.get(t.address))?.labels["shoji-session"]).toBe("pi:0199-b");
  });
});
