// A tile's label in its header and on a spine, and the program it names.
import { describe, expect, test } from "vitest";
import type { TerminalInfo } from "../src/runtime/runtime";
import { programOf, spineLabel, tileLabel, windowTitle, type LabelledTile } from "../src/space/label";

const term = (over: Partial<TerminalInfo> = {}): TerminalInfo => ({
  address: "box/t1",
  name: null,
  state: "live",
  size: { cols: 80, rows: 24 },
  pid: 100,
  foreground: { pid: 100, name: "bash" },
  labels: {},
  reason: null,
  exitCode: null,
  status: null,
  parent: null,
  argv: ["/bin/bash"],
  ...over,
});

const tile = (over: Partial<LabelledTile> = {}): LabelledTile => ({ type: "shell", terminal: "t1", pinned: false, program: null, agentEntry: null, ...over });

describe("the program in a terminal's foreground", () => {
  test("is none while its shell sits at the prompt", () => {
    expect(programOf(term())).toBeNull();
    expect(programOf(term({ foreground: { pid: 100, name: "zsh" } }))).toBeNull();
  });

  test("is the program a command started from the shell", () => {
    expect(programOf(term({ foreground: { pid: 200, name: "fresh" } }))).toBe("fresh");
    // A nested shell started from the prompt is a program too.
    expect(programOf(term({ foreground: { pid: 200, name: "bash" } }))).toBe("bash");
  });

  test("is the terminal's own program when that isn't a shell (an agent, a dev server run directly)", () => {
    expect(programOf(term({ foreground: { pid: 100, name: "node" } }))).toBe("node");
  });

  test("is none when finished, not yet known, or the terminal is gone", () => {
    expect(programOf(term({ state: "finished", foreground: null, reason: "exited", exitCode: 3 }))).toBeNull();
    expect(programOf(term({ foreground: null }))).toBeNull();
    expect(programOf(undefined)).toBeNull();
  });
});

describe("a tile's label", () => {
  test("a shell tile names the program running in it, and only the shell when idle", () => {
    expect(tileLabel(tile({ program: "fresh" }))).toBe("shell · fresh");
    expect(tileLabel(tile())).toBe("shell");
    expect(spineLabel(tile({ program: "fresh" }))).toBe("shell · fresh t1");
    expect(spineLabel(tile())).toBe("shell t1");
  });

  test("pinned and started-from parts stay", () => {
    expect(tileLabel(tile({ pinned: true }))).toBe("shell · pinned");
    expect(tileLabel(tile({ program: "sleep" }), "t3")).toBe("shell · sleep · from t3");
    expect(tileLabel(tile(), "t3")).toBe("shell · from t3");
    expect(spineLabel(tile({ pinned: true, program: "vim" }))).toBe("shell · vim t1 ·pinned");
  });

  test("an agent tile names its entry, whatever runs in it; plain agent when the entry isn't known", () => {
    const agent = (over: Partial<LabelledTile> = {}) => tile({ type: "agent", terminal: "t2", program: "node", agentEntry: "claude-ultra", ...over });
    expect(tileLabel(agent({ pinned: true }))).toBe("agent · claude-ultra · pinned");
    expect(spineLabel(agent())).toBe("agent · claude-ultra t2");
    expect(tileLabel(agent({ agentEntry: null }), "t3")).toBe("agent · from t3");
    expect(spineLabel(agent({ agentEntry: null }))).toBe("agent t2");
  });

  test("a viewer tile is just that", () => {
    expect(spineLabel(tile({ type: "viewer", terminal: null }))).toBe("viewer");
  });
});

describe("the window's title", () => {
  const dir = "/home/me/w/shoji";

  test("the space's full path and its box; its name first, only when you renamed it", () => {
    expect(windowTitle({ dir }, "local")).toBe("/home/me/w/shoji · local — Shoji");
    expect(windowTitle({ dir, name: "Tiles" }, "oma")).toBe("Tiles · /home/me/w/shoji · oma — Shoji");
  });

  test("with no space, the box if there is one", () => {
    expect(windowTitle(null, "local")).toBe("local — Shoji");
    expect(windowTitle(null, null)).toBe("Shoji");
  });
});
