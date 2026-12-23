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
  const labels: string[][] = [];
  shojiStatus(
    { on: (name, h) => handlers.set(name, [...(handlers.get(name) ?? []), h]) },
    {
      env: { HC_TERMINAL_ID: "t3" },
      tty: true,
      write: (s) => wrote.push(s),
      ask: async (id) => (asked.push(id), null),
      label: async (id, pairs) => void labels.push([id, ...pairs]),
      pid: 4242,
      alive: () => false,
      ...deps,
    },
  );
  return {
    handlers,
    wrote,
    asked,
    labels,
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

const inSession = (id: unknown, mode = "tui", file: string | undefined = "/s.jsonl") => ({ mode, sessionManager: { getSessionId: () => id, getSessionFile: () => file } });
const holding = (labels: object, more: object = {}) => async () => JSON.stringify({ address: "t3", state: "live", labels, status: null, ...more });
const reported = (id: string) => ["t3", `shoji-session=pi:${id}`, "shoji-session-pid=4242"];

test("it reports pi's session id, at startup and after /new and /resume, also while pi reports its own status", async () => {
  const pi = fakePi({ ask: holding({}, { status: { app: "pi", state: "working" } }) });
  await pi.fire("session_start", { reason: "startup" }, inSession("0199-a"));
  await pi.fire("agent_start", {}, inSession("0199-a"));
  expect(pi.labels).toEqual([reported("0199-a")]); // once
  await pi.fire("session_start", { reason: "new" }, inSession("0199-b"));
  await pi.fire("session_start", { reason: "resume" }, inSession("0199-a"));
  expect(pi.labels.slice(1)).toEqual([reported("0199-b"), reported("0199-a")]);
  expect(pi.wrote).toEqual([]);
  // One the client put there when it resumed: pi makes it its own.
  const resumed = fakePi({ ask: holding({ "shoji-session": "pi:0199-a" }) });
  await resumed.fire("session_start", {}, inSession("0199-a"));
  expect(resumed.labels).toEqual([reported("0199-a")]);
});

test("a nested pi's id is left out, and one that can't be resumed", async () => {
  const main = { "shoji-session": "claude:main", "shoji-session-pid": "77" };
  const nested = fakePi({ ask: holding(main), alive: (pid) => pid === 77 });
  await nested.fire("session_start", {}, inSession("0199-n"));
  expect(nested.labels).toEqual([]);
  const after = fakePi({ ask: holding(main) }); // that agent has ended
  await after.fire("session_start", {}, inSession("0199-n"));
  expect(after.labels).toEqual([reported("0199-n")]);
  const same = fakePi({ ask: holding({ ...main, "shoji-session-pid": "4242" }), alive: () => true }); // /new reloads the extension in the same pi
  await same.fire("session_start", {}, inSession("0199-n"));
  expect(same.labels).toEqual([reported("0199-n")]);

  for (const [mode, tty] of [["rpc", true], ["json", true], ["print", false]] as const) {
    const pi = fakePi({ tty, ask: holding({}) });
    await pi.fire("session_start", {}, inSession("0199-a", mode));
    expect(pi.labels).toEqual([]);
  }
  const ended = fakePi({ ask: holding({}, { state: "finished" }) });
  await ended.fire("session_start", {}, inSession("0199-a"));
  const unsaved = fakePi({ ask: holding({}) }); // --no-session
  await unsaved.fire("session_start", {}, { mode: "tui", sessionManager: { getSessionId: () => "0199-a", getSessionFile: () => undefined } });
  const odd = fakePi({ ask: holding({}) });
  for (const id of ["", "-x", "a b", "a/b", 7, undefined]) await odd.fire("session_start", {}, inSession(id));
  expect([ended.labels, unsaved.labels, odd.labels]).toEqual([[], [], []]);
});

test("a label that fails is tried again with the next run, and never reaches pi", async () => {
  let fail = true;
  const labels: string[][] = [];
  const pi = fakePi({ ask: holding({}), label: async (id, pairs) => { if (fail) throw new Error("spawn ENOENT"); labels.push([id, ...pairs]); } });
  await pi.fire("session_start", {}, inSession("0199-a"));
  expect(pi.wrote).toEqual([osc("idle")]);
  fail = false;
  await pi.fire("agent_start", {}, inSession("0199-a"));
  expect(labels).toEqual([reported("0199-a")]);
  const broken = fakePi({ ask: holding({}) });
  await broken.fire("session_start", {}, { mode: "tui", get sessionManager() { throw new Error("stale ctx"); } });
  expect(broken.wrote).toEqual([osc("idle")]);
});
