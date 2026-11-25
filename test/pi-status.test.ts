import { expect, test } from "bun:test";
import { MARK, report, reportedByOther, shojiStatus, type StatusDeps } from "../src/pi/shoji-status";

// src/pi/shoji-status.ts driven by a fake pi that fires the extension events (shapes from pi
// 0.85.1's docs and a recorded run). The terminal is a list here; a real hc terminal is covered by
// client/test/pi-status-hc.test.ts, and a real pi by the run recorded in docs/slice-2-spec.md.
const b64 = (s: string) => Buffer.from(s).toString("base64");
const osc = (state: string, msg?: string) => `\x1b]7501;state=${state}:app=pi:title=${b64("shoji-pi")}${msg ? `:msg=${b64(msg)}` : ""}\x1b\\`;

function fakePi(deps: Partial<StatusDeps> = {}) {
  const handlers = new Map<string, ((e: unknown, ctx: unknown) => unknown)[]>();
  const wrote: string[] = [];
  const asked: string[] = [];
  shojiStatus(
    { on: (name, h) => handlers.set(name, [...(handlers.get(name) ?? []), h]) },
    {
      env: { HC_TERMINAL_ID: "t3" },
      tty: true,
      write: (s) => wrote.push(s),
      ask: async (id) => (asked.push(id), null),
      ...deps,
    },
  );
  return {
    handlers,
    wrote,
    asked,
    async fire(name: string, event: unknown = {}, ctx: unknown = { mode: "tui" }) {
      for (const h of handlers.get(name) ?? []) await h({ type: name, ...(event as object) }, ctx);
      await new Promise((r) => setTimeout(r, 5)); // reports go out on a promise chain
    },
  };
}

const reply = (stopReason: string, extra = {}) => ({ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: [], stopReason, ...extra }] });

test("each lifecycle point reports its status to the terminal as OSC 7501", async () => {
  const pi = fakePi();
  await pi.fire("session_start", { reason: "startup" });
  expect(pi.wrote).toEqual([osc("idle")]);
  await pi.fire("agent_start");
  await pi.fire("turn_start");
  await pi.fire("ui_prompt_start", { reason: "ui_prompt", kind: "confirm", title: "Allow rm -rf?" });
  await pi.fire("ui_prompt_end", { reason: "ui_prompt", kind: "confirm", title: "Allow rm -rf?" });
  await pi.fire("agent_end", reply("stop"));
  await pi.fire("agent_settled");
  expect(pi.wrote).toEqual([osc("idle"), osc("working"), osc("blocked", "Allow rm -rf?"), osc("working"), osc("done")]);
  expect(pi.asked.every((id) => id === "t3")).toBe(true);
});

test("a prompt outside a run goes back to what was there; an interrupt is idle, an error error", async () => {
  const pi = fakePi();
  await pi.fire("session_start", { reason: "startup" });
  await pi.fire("agent_start");
  await pi.fire("agent_end", reply("stop"));
  await pi.fire("agent_settled");
  await pi.fire("ui_prompt_start", { kind: "select", title: "Pick one" });
  await pi.fire("ui_prompt_end", { kind: "select" });
  expect(pi.wrote.slice(-3)).toEqual([osc("done"), osc("blocked", "Pick one"), osc("done")]);

  await pi.fire("agent_start");
  await pi.fire("agent_end", reply("aborted"));
  await pi.fire("agent_settled");
  expect(pi.wrote.slice(-2)).toEqual([osc("working"), osc("idle")]);

  await pi.fire("agent_start");
  await pi.fire("agent_end", reply("error", { errorMessage: "429 rate limited\nretry later" }));
  await pi.fire("agent_settled");
  expect(pi.wrote.slice(-2)).toEqual([osc("working"), osc("error", "429 rate limited retry later")]);

  // A new session (/new, /resume) starts idle again.
  await pi.fire("session_start", { reason: "new" });
  expect(pi.wrote.at(-1)).toBe(osc("idle"));
});

test("agent_end alone isn't done: pi may still retry or compact; only agent_settled is", async () => {
  const pi = fakePi();
  await pi.fire("session_start");
  await pi.fire("agent_start");
  await pi.fire("agent_end", reply("error"));
  await pi.fire("agent_start");
  expect(pi.wrote).toEqual([osc("idle"), osc("working")]);
});

test("outside an hc terminal it does nothing: no handlers, no hc, no writes", async () => {
  const pi = fakePi({ env: {} });
  expect(pi.handlers.size).toBe(0);
  const empty = fakePi({ env: { HC_TERMINAL_ID: "" } });
  expect(empty.handlers.size).toBe(0);
});

test("only when pi is the terminal's program: not in rpc or json mode, nor print mode piped", async () => {
  for (const [mode, tty] of [["rpc", true], ["json", true], ["print", false]] as const) {
    const pi = fakePi({ tty });
    await pi.fire("session_start", {}, { mode });
    await pi.fire("agent_start", {}, { mode });
    await pi.fire("agent_settled", {}, { mode });
    expect({ mode, wrote: pi.wrote, asked: pi.asked }).toEqual({ mode, wrote: [], asked: [] });
  }
  const print = fakePi({ tty: true });
  await print.fire("session_start", {}, { mode: "print" });
  expect(print.wrote).toEqual([osc("idle")]);
});

test("it stays quiet while hc holds someone else's report, and reports over its own", async () => {
  let now: unknown = { address: "t3", state: "live", status: { app: "pi", state: "working" } };
  const pi = fakePi({ ask: async () => JSON.stringify(now) });
  await pi.fire("session_start");
  await pi.fire("agent_start");
  expect(pi.wrote).toEqual([]);
  now = { address: "t3", state: "live", status: { app: "pi", state: "idle", title: MARK } };
  await pi.fire("agent_settled");
  expect(pi.wrote).toEqual([osc("done")]);
  now = { address: "t3", status: null };
  await pi.fire("agent_start");
  expect(pi.wrote).toEqual([osc("done"), osc("working")]);
  // hc can't be asked (no herdr-core, an error): report anyway.
  const lost = fakePi({ ask: async () => null });
  await lost.fire("session_start");
  const failing = fakePi({ ask: () => Promise.reject(new Error("spawn ENOENT")) });
  await failing.fire("session_start");
  expect([lost.wrote, failing.wrote]).toEqual([[osc("idle")], [osc("idle")]]);
});

test("repeats aren't sent again, and a write that throws never reaches pi", async () => {
  const pi = fakePi();
  await pi.fire("session_start");
  await pi.fire("ui_prompt_start", { title: "A" });
  await pi.fire("ui_prompt_end");
  await pi.fire("ui_prompt_start", { title: "A" });
  expect(pi.wrote).toEqual([osc("idle"), osc("blocked", "A"), osc("idle"), osc("blocked", "A")]);
  await pi.fire("ui_prompt_start", { title: "A" });
  expect(pi.wrote.length).toBe(4);

  const broken = fakePi({ write: () => { throw new Error("EIO"); } });
  await broken.fire("session_start");
  await broken.fire("agent_start");
});

test("the wire format: base64 fields, no ':' inside them, the message trimmed", () => {
  expect(report("blocked", "approve: rm -rf /tmp/x")).toBe(`\x1b]7501;state=blocked:app=pi:title=c2hvamktcGk=:msg=${b64("approve: rm -rf /tmp/x")}\x1b\\`);
  expect(report("blocked", "x".repeat(500))).toBe(osc("blocked", "x".repeat(200)));
  expect(report("blocked", "  ")).toBe(osc("blocked"));
  expect(reportedByOther("not json")).toBe(false);
  expect(reportedByOther(JSON.stringify({ status: { state: "done", msg: "shoji-hook" } }))).toBe(false);
  expect(reportedByOther(JSON.stringify({ status: { state: "done", app: "claude-code" } }))).toBe(true);
});
