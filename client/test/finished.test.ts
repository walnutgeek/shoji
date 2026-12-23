// What a finished tile's strip says and offers, and what `Ctrl+B r` and `R` do in a tile: pure.
import { describe, expect, test } from "vitest";
import { finishedStrip, restartKey, type FinishedTile } from "../src/space/finished";

const choices = [
  { name: "claude", kind: "claude" as const, note: null },
  { name: "ultra", kind: "claude" as const, note: null },
  { name: "pi", kind: "pi" as const, note: null },
  { name: "aider", kind: "other" as const, note: null },
];
const box = { down: false, choices };
const exited = (exitCode: number | null, reason = "exited") => ({ state: "finished" as const, reason, exitCode });
const agent = (more: Partial<FinishedTile> = {}): FinishedTile => ({ type: "agent", status: exited(0), agentEntry: "ultra", parent: null, ...more });
const shell = (more: Partial<FinishedTile> = {}): FinishedTile => ({ type: "shell", status: exited(0), agentEntry: null, parent: null, ...more });
const said = (t: FinishedTile) => finishedStrip(t, box)?.text;
const offered = (t: FinishedTile, b: Parameters<typeof finishedStrip>[1] = box) => finishedStrip(t, b)?.actions.map((a) => `${a.label} ${a.key}`);

describe("the finished strip", () => {
  test("after every ending: an exit, a crash, a kill, a terminal gone from its box", () => {
    expect(said(agent())).toBe("Agent exited (0)");
    expect(said(shell({ status: exited(7) }))).toBe("Shell exited (7)");
    expect(said(agent({ status: exited(null) }))).toBe("Agent ended by a signal");
    expect(said(agent({ status: exited(null, "killed") }))).toBe("Agent killed");
    expect(said(shell({ status: exited(null, "server_stop") }))).toBe("Shell ended (server stop)");
    expect(said(shell({ status: { state: "finished", reason: null, exitCode: null } }))).toBe("Shell ended");
    expect(said(agent({ status: { state: "missing" } }))).toBe("Agent gone from its box");
    // What an agent started there (a dev server) wasn't the shell.
    expect(said(shell({ parent: "a", status: exited(1) }))).toBe("Program exited (1)");
  });

  test("none while the program runs, in a viewer tile, or while the box is reconnecting", () => {
    expect(finishedStrip(agent({ status: { state: "live" } }), box)).toBeNull();
    expect(finishedStrip({ type: "viewer", status: { state: "live" }, agentEntry: null, parent: null }, box)).toBeNull();
    for (const status of [exited(0), { state: "missing" as const }]) expect(finishedStrip(agent({ status }), { ...box, down: true })).toBeNull();
  });

  test("a claude or pi tile offers to resume its session, or a new one; an agent of another kind only a new one; a shell tile a new shell, and both to close, with their keys", () => {
    expect(offered(agent())).toEqual(["Resume session Ctrl+B r", "New session Ctrl+B R", "Close Ctrl+B x"]);
    expect(offered(agent({ agentEntry: "pi" }))).toEqual(["Resume session Ctrl+B r", "New session Ctrl+B R", "Close Ctrl+B x"]);
    expect(offered(agent({ agentEntry: "aider" }))).toEqual(["New session Ctrl+B R", "Close Ctrl+B x"]);
    expect(offered(shell())).toEqual(["New shell Ctrl+B r", "Close Ctrl+B x"]);
  });

  test("an entry the box doesn't list any more offers only Close, and says so; not while the entries aren't read yet", () => {
    const gone = agent({ agentEntry: "old" });
    expect(offered(gone)).toEqual(["Close Ctrl+B x"]);
    expect(finishedStrip(gone, box)?.note).toBe("unknown agent old");
    expect(offered(gone, { down: false, choices: null })).toEqual(["New session Ctrl+B R", "Close Ctrl+B x"]);
  });

  test("an agent whose entry isn't known offers only Close: the wrong one is never started", () => {
    expect(offered(agent({ agentEntry: null }))).toEqual(["Close Ctrl+B x"]);
    expect(finishedStrip(agent({ agentEntry: null }), box)?.note).toBe("which agent ran here isn't known");
  });
});

describe("Ctrl+B r and R in the focused tile", () => {
  test("in a finished agent tile r resumes its session and R starts a new one; in a finished shell tile r starts a new shell", () => {
    expect(restartKey("r", agent(), box)).toEqual({ start: "resume" });
    expect(restartKey("R", agent(), box)).toEqual({ start: "restart" });
    expect(restartKey("r", shell(), box)).toEqual({ start: "restart" });
  });

  test("a key with nothing to start there only hints", () => {
    expect(restartKey("r", agent({ agentEntry: "aider" }), box)).toEqual({ hint: "Ctrl+B R starts a new session here" });
    expect(restartKey("R", shell(), box)).toEqual({ hint: "Ctrl+B r starts a new shell here" });
  });

  test("nothing starts when only Close is offered, nothing has finished, or the box is reconnecting", () => {
    expect(restartKey("R", agent({ agentEntry: "old" }), box)).toEqual({ hint: "unknown agent old: Ctrl+B x closes the tile" });
    expect(restartKey("r", agent({ agentEntry: null }), box)).toEqual({ hint: "which agent ran here isn't known: Ctrl+B x closes the tile" });
    expect(restartKey("R", agent({ status: { state: "live" } }), box)).toEqual({ hint: "Nothing has finished in this tile" });
    expect(restartKey("r", shell(), { ...box, down: true })).toEqual({ hint: "The box is reconnecting" });
    expect(restartKey("r", null, box)).toEqual({ hint: "Nothing has finished in this tile" });
  });
});
