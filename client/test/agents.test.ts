// Agent entries (ticket 27): a box's `~/.config/shoji/box.json`, what a box offers without one,
// and how an entry starts. Pure: no hc, DOM or Electron.
import { describe, expect, test } from "vitest";
import { accountOfTile, agentRow, checkOf, choiceOf, tileEntry, detectedEntries, DETECTED_KINDS, entryOfArgv, expandHome, isUnknownAgent, kindOfArgv, parseBoxConfig, startOf, type AgentEntry } from "../src/space/agents";
import type { SpaceView, TileView } from "../src/shared/api";

const programs = { claude: ["claude"], pi: ["pi"] };

describe("accountOfTile: the reading of the entry a tile runs", () => {
  test("its own entry's, else its space's; none for a shell tile, an entry without one, or an unknown tile", () => {
    const reading = (email: string) => ({ at: 1, auth: { loggedIn: true, email, plan: null, loginEndsAt: null }, usage: [] });
    const tile = (id: string, type: TileView["type"], entry?: string) => ({ id, type, ...(entry ? { entry } : {}) }) as TileView;
    const a = tile("a", "agent");
    const b = tile("b", "agent", "plain");
    const sh = tile("s", "shell");
    const state = {
      spaces: [{ id: "x", agent: "ultra", tiles: [a, b, sh] } as unknown as SpaceView],
      agents: [
        { name: "ultra", kind: "claude" as const, note: null, account: reading("u@example.com") },
        { name: "plain", kind: "claude" as const, note: null, account: null },
      ],
    };
    expect(accountOfTile(state, a)?.auth?.email).toBe("u@example.com");
    expect(accountOfTile(state, b)).toBeNull();
    expect(accountOfTile(state, sh)).toBeNull();
    expect(accountOfTile(state, tile("gone", "agent"))).toBeNull();
    expect(accountOfTile(undefined, a)).toBeNull();
    expect(accountOfTile({ ...state, agents: null }, a)).toBeNull();
  });
});

describe("tileEntry: the entry an agent tile runs", () => {
  test("its own when the picker chose one, else its space's; none for a shell or viewer tile, or an agent tile in a shell space without one", () => {
    expect(tileEntry({ type: "agent" }, { agent: "ultra" })).toBe("ultra");
    expect(tileEntry({ type: "agent", entry: "claude" }, { agent: "ultra" })).toBe("claude");
    expect(tileEntry({ type: "agent", entry: "claude" }, { agent: "shell" })).toBe("claude");
    expect(tileEntry({ type: "agent" }, { agent: "shell" })).toBeNull();
    expect(tileEntry({ type: "shell" }, { agent: "ultra" })).toBeNull();
    expect(tileEntry({ type: "viewer" }, { agent: "ultra" })).toBeNull();
  });

  test("not known for one another terminal started, unless it has its own", () => {
    expect(tileEntry({ type: "agent" }, { agent: "ultra" }, true)).toBeNull();
    expect(tileEntry({ type: "agent", entry: "claude" }, { agent: "ultra" }, true)).toBe("claude");
  });

  test("not known for one its doc says isn't, whatever its space runs", () => {
    expect(tileEntry({ type: "agent", entry: null }, { agent: "ultra" })).toBeNull();
  });
});

describe("entryOfArgv: the one entry a terminal placed by hand can be", () => {
  const starts = [
    { name: "claude", start: { argv: ["claude"], env: {} } },
    { name: "aider", start: { argv: ["aider", "--no-auto-commits"], env: {} } },
    { name: "pi", start: { argv: ["/opt/pi/bin/pi"], env: {} } },
  ];
  test("the only entry whose start it is, more arguments allowed after", () => {
    expect(entryOfArgv(["/usr/bin/claude", "--resume"], starts)).toBe("claude");
    expect(entryOfArgv(["pi"], starts)).toBe("pi");
  });
  test("null when two entries start the same way (they differ by env, which a terminal doesn't show), or none does", () => {
    expect(entryOfArgv(["claude"], [...starts, { name: "claude-ultra", start: { argv: ["claude"], env: { CLAUDE_CONFIG_DIR: "/h/.ultra" } } }])).toBeNull();
    expect(entryOfArgv(["aider"], starts)).toBeNull();
    // Its own variables may make it another account's.
    expect(entryOfArgv(["env", "CLAUDE_CONFIG_DIR=/x", "claude"], starts)).toBeNull();
    expect(entryOfArgv(null, starts)).toBeNull();
    expect(entryOfArgv(["x"], [{ name: "none", start: { argv: [], env: {} } }])).toBeNull();
  });
});

describe("parsing box.json", () => {
  test("the ticket's example: names, kinds, commands, env and notes", () => {
    const text = JSON.stringify({
      agents: [
        { name: "claude", kind: "claude" },
        { name: "claude-ultra", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" }, note: "renews 12 Dec" },
        { name: "pi", kind: "pi" },
        { name: "aider", kind: "other", command: ["aider", "--no-auto-commits"] },
      ],
    });
    expect(parseBoxConfig(text)).toEqual({
      problem: null,
      agents: [
        { name: "claude", kind: "claude", command: null, env: {}, note: null },
        { name: "claude-ultra", kind: "claude", command: null, env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" }, note: "renews 12 Dec" },
        { name: "pi", kind: "pi", command: null, env: {}, note: null },
        { name: "aider", kind: "other", command: ["aider", "--no-auto-commits"], env: {}, note: null },
      ],
    });
  });

  test("no file, or a file without `agents`: nothing listed, no problem (the box's agents are detected)", () => {
    expect(parseBoxConfig(null)).toEqual({ agents: null, problem: null });
    expect(parseBoxConfig("{}")).toEqual({ agents: null, problem: null });
    expect(parseBoxConfig('{"theme": "dark"}')).toEqual({ agents: null, problem: null });
  });

  test("an empty list is kept: the box offers only shell", () => {
    expect(parseBoxConfig('{"agents": []}')).toEqual({ agents: [], problem: null });
  });

  test("invalid JSON is a problem, and nothing is listed", () => {
    const r = parseBoxConfig('{"agents": [');
    expect(r.agents).toBeNull();
    expect(r.problem).toBe("box.json is not valid JSON (line 1, column 13)");
    expect(parseBoxConfig('{\n  "agents": [\n    {"name": "a",, }\n  ]\n}').problem).toBe("box.json is not valid JSON (line 3, column 18)");
    expect(parseBoxConfig("[1]").problem).toBe("box.json: expected an object");
    expect(parseBoxConfig('{"agents": {}}').problem).toBe("box.json: agents: expected a list");
  });

  test("every bad entry is named; one bad entry drops the whole list", () => {
    const text = JSON.stringify({
      agents: [
        { name: "ok", kind: "claude" },
        { kind: "claude" },
        { name: "two words", kind: "pi" },
        { name: "shell", kind: "pi" },
        { name: "ok", kind: "pi" },
        { name: "x", kind: "codex" },
        { name: "aider", kind: "other" },
        { name: "y", kind: "pi", command: [] },
        { name: "z", kind: "pi", command: ["pi", 3] },
        { name: "e", kind: "claude", env: { "BAD-NAME": "1", OK: 2 } },
        { name: "h", kind: "claude", env: { HC_TERMINAL_ID: "t1" } },
        { name: "n", kind: "claude", note: 4 },
        "claude",
      ],
    });
    const r = parseBoxConfig(text);
    expect(r.agents).toBeNull();
    expect(r.problem!.split("; ")).toEqual([
      "box.json: agents[1]: name: expected 1-32 of letters, digits, . _ -",
      'box.json: agents[2]: name "two words": expected 1-32 of letters, digits, . _ -',
      'box.json: agents[3]: name "shell" is taken by the shell',
      'box.json: agents[4]: name "ok" is used twice',
      'box.json: "x": kind: expected claude, pi or other',
      'box.json: "aider": kind other needs a command',
      'box.json: "y": command: expected a non-empty list of strings',
      'box.json: "z": command: expected a non-empty list of strings',
      'box.json: "e": env: BAD-NAME is not a variable name',
      'box.json: "e": env.OK: expected a string',
      'box.json: "h": env: HC_TERMINAL_ID is hc\'s own',
      'box.json: "n": note: expected a string',
      "box.json: agents[12]: expected an object",
    ]);
  });

  test("a problem never shows an env value", () => {
    const r = parseBoxConfig(JSON.stringify({ agents: [{ name: "a", kind: "claude", env: { TOKEN: { secret: "hunter2" } } }] }));
    expect(r.problem).toBe('box.json: "a": env.TOKEN: expected a string');
    expect(r.problem).not.toContain("hunter2");
  });

  test("no message ever quotes a secret-looking env value, however the file is broken", () => {
    const secret = "sk-ant-api03-TOPSECRET";
    const good = `{"agents": [{"name": "a", "kind": "claude", "env": {"ANTHROPIC_API_KEY": "${secret}"}}]}`;
    for (const text of [
      good.slice(0, -2), // cut short after the value
      good.replace(`"${secret}"`, secret), // the value unquoted: JSON.parse's own message would quote it
      good.replace(`"${secret}"`, `"${secret}\\u00"`), // a bad escape inside it
      good.replace(`"${secret}"`, `"${secret}" "x"`),
      good.replace('"kind": "claude"', '"kind": "codex"'),
      good.replace("ANTHROPIC_API_KEY", "HC_SECRET"),
      good.replace('"env"', '"check": [], "env"'),
      `{"agents": [{"name": "${secret}", "kind": "claude"}]}`.replace(secret, "x".repeat(40)), // a long name: shown, but no env
    ]) {
      const r = parseBoxConfig(text);
      expect(r.problem).not.toBeNull();
      expect(r.problem).not.toContain("TOPSECRET");
    }
    expect(parseBoxConfig(good).problem).toBeNull();
  });

  test("check: a claude entry's own argv for its account check", () => {
    expect(parseBoxConfig(JSON.stringify({ agents: [{ name: "w", kind: "claude", command: ["sh", "-c", "exec claude"], check: ["~/bin/claude"] }] })).agents).toEqual([
      { name: "w", kind: "claude", command: ["sh", "-c", "exec claude"], env: {}, note: null, check: ["~/bin/claude"] },
    ]);
    expect(parseBoxConfig(JSON.stringify({ agents: [{ name: "p", kind: "pi", check: ["pi"] }] })).problem).toBe('box.json: "p": check: only a claude entry has an account check');
    expect(parseBoxConfig(JSON.stringify({ agents: [{ name: "c", kind: "claude", check: [] }] })).problem).toBe('box.json: "c": check: expected a non-empty list of strings');
  });
});

describe("what a box offers", () => {
  test("without a list: the detected kinds, claude then pi, under their kind's name", () => {
    expect(DETECTED_KINDS).toEqual(["claude", "pi"]);
    expect(detectedEntries(["pi", "claude"])).toEqual([
      { name: "claude", kind: "claude", command: null, env: {}, note: null },
      { name: "pi", kind: "pi", command: null, env: {}, note: null },
    ]);
    expect(detectedEntries(["pi"]).map((e) => e.name)).toEqual(["pi"]);
    expect(detectedEntries([])).toEqual([]);
  });

});

describe("starting an entry", () => {
  const home = "/home/u";

  test("the kind's program by default, with no env", () => {
    expect(startOf({ name: "claude", kind: "claude", command: null, env: {}, note: null }, home, programs)).toEqual({ argv: ["claude"], env: {} });
    expect(startOf({ name: "p", kind: "pi", command: null, env: {}, note: null }, home, { ...programs, pi: ["sh", "-c", "stand-in"] })).toEqual({ argv: ["sh", "-c", "stand-in"], env: {} });
  });

  test("its own command and env, with ~ expanded to the box's home", () => {
    const e: AgentEntry = { name: "ultra", kind: "claude", command: ["~/bin/claude", "--x", "a~b"], env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra", HOME_ITSELF: "~", LITERAL: "x~/y" }, note: null };
    expect(startOf(e, home, programs)).toEqual({
      argv: ["/home/u/bin/claude", "--x", "a~b"],
      env: { CLAUDE_CONFIG_DIR: "/home/u/.claude-ultra", HOME_ITSELF: "/home/u", LITERAL: "x~/y" },
    });
  });

  test("an account check: its `check`, else its program (the command's first word, else the kind's), with its env", () => {
    const env = { CLAUDE_CONFIG_DIR: "~/.claude-ultra" };
    const entry = (more: Partial<AgentEntry>): AgentEntry => ({ name: "c", kind: "claude", command: null, env, note: null, ...more });
    const expanded = { CLAUDE_CONFIG_DIR: "/home/u/.claude-ultra" };
    expect(checkOf(entry({}), home, programs)).toEqual({ argv: ["claude"], env: expanded });
    expect(checkOf(entry({ command: ["~/bin/claude", "--model", "opus"] }), home, programs)).toEqual({ argv: ["/home/u/bin/claude"], env: expanded });
    // A wrapper is checked with its `check`, so its account is still known.
    expect(checkOf(entry({ command: ["sh", "-c", "exec claude --x"], check: ["~/.local/bin/claude"] }), home, programs)).toEqual({ argv: ["/home/u/.local/bin/claude"], env: expanded });
  });

  test("~ expands only at the start of a value, as `~` or `~/…`", () => {
    expect(expandHome("~", "/h")).toBe("/h");
    expect(expandHome("~/a", "/h")).toBe("/h/a");
    expect(expandHome("~bob/a", "/h")).toBe("~bob/a");
    expect(expandHome("/a/~", "/h")).toBe("/a/~");
  });
});

describe("the kind a terminal runs, from its argv (a tile placed without an entry)", () => {
  const starts = [
    { kind: "claude" as const, argv: ["claude"] },
    { kind: "claude" as const, argv: ["sh", "-c", "exec claude --wrapped"] },
    { kind: "other" as const, argv: ["aider", "--no-auto-commits"] },
    { kind: "pi" as const, argv: ["/opt/pi/bin/pi"] },
  ];

  test("an entry's start, the program by basename, with more arguments after it, also behind env", () => {
    expect(kindOfArgv(["claude", "--resume"], starts)).toBe("claude");
    expect(kindOfArgv(["/home/u/.local/bin/claude"], starts)).toBe("claude");
    expect(kindOfArgv(["aider", "--no-auto-commits", "x.py"], starts)).toBe("other");
    expect(kindOfArgv(["/usr/bin/aider", "--no-auto-commits"], starts)).toBe("other");
    expect(kindOfArgv(["sh", "-c", "exec claude --wrapped"], starts)).toBe("claude");
    expect(kindOfArgv(["pi", "-p", "x"], starts)).toBe("pi");
    expect(kindOfArgv(["env", "FOO=1", "-u", "BAR", "aider", "--no-auto-commits"], starts)).toBe("other");
    expect(kindOfArgv(["env", "FOO=1", "claude"], [])).toBe("claude");
  });

  test("not an entry's: claude or pi by name still are; anything else is a shell tile", () => {
    expect(kindOfArgv(["/home/u/.local/bin/pi"], [])).toBe("pi");
    expect(kindOfArgv(["claude"], [{ kind: "other", argv: ["aider"] }])).toBe("claude");
    expect(kindOfArgv(["aider"], starts)).toBeNull(); // without the entry's own arguments
    expect(kindOfArgv(["sh", "-c", "echo hi"], starts)).toBeNull();
    expect(kindOfArgv(["sh"], starts)).toBeNull();
    expect(kindOfArgv(["sleep", "600"], starts)).toBeNull();
    expect(kindOfArgv(["npm", "run", "dev"], starts)).toBeNull();
    expect(kindOfArgv(null, starts)).toBeNull();
    expect(kindOfArgv([], starts)).toBeNull();
  });
});

describe("what the window sees of an entry, and its picker row", () => {
  test("a choice has the name, kind and note, never the command or env", () => {
    const e: AgentEntry = { name: "ultra", kind: "claude", command: ["c"], env: { TOKEN: "secret" }, note: "renews 12 Dec" };
    expect(choiceOf(e)).toEqual({ name: "ultra", kind: "claude", note: "renews 12 Dec", account: null });
    expect(choiceOf({ ...e, kind: "pi" })).toEqual({ name: "ultra", kind: "pi", note: "renews 12 Dec" });
  });

  test("a space's agent is unknown when the box's entries are known and don't list it; shell never is", () => {
    const choices = [{ name: "claude", kind: "claude" as const, note: null }];
    expect(isUnknownAgent({ agent: "ultra" }, choices)).toBe(true);
    expect(isUnknownAgent({ agent: "claude" }, choices)).toBe(false);
    expect(isUnknownAgent({ agent: "shell" }, [])).toBe(false);
    // Not read yet: nothing is called unknown.
    expect(isUnknownAgent({ agent: "ultra" }, null)).toBe(false);
  });

  test("a row: the name, the kind when it isn't the name, and the note", () => {
    expect(agentRow({ name: "pi", kind: "pi", note: null })).toEqual({ name: "pi", kind: null, details: [] });
    expect(agentRow({ name: "aider", kind: "other", note: "mine" })).toEqual({ name: "aider", kind: "other", details: ["mine"] });
    // A claude entry: its account line first (ticket 28), then the note.
    expect(agentRow({ name: "claude", kind: "claude", note: null, account: null })).toEqual({ name: "claude", kind: null, details: ["checking account…"] });
    const now = new Date(2026, 10, 27, 12, 0).getTime();
    const account = { at: now, auth: { loggedIn: true, email: "u@example.com", plan: "max_5x", loginEndsAt: new Date(2026, 11, 13, 12).getTime() }, usage: [{ label: "Current session", short: "5h", percent: 17, resets: "8:40pm", zone: null, main: true }] };
    expect(agentRow({ name: "ultra", kind: "claude", note: "renews 12 Dec", account }, now)).toEqual({ name: "ultra", kind: "claude", details: ["max_5x · u@example.com · 9h 17%", "renews 12 Dec"] });
  });
});
