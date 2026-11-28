import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxClaudeConfigDirs, mergeClaudeHooks } from "../src/claude-hooks";

// Merging Shoji's status hooks into claude's settings, and `shoji install-claude-hooks`, against
// fixture settings in temp HOMEs: never the real ~/.claude.
const FIXTURE = join(import.meta.dir, "fixtures", "claude-settings-herdr.json");
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const HOOK = "/home/u/.local/share/shoji/claude-status.sh";
const ours = (cmd = `'${HOOK}'`) => ({ type: "command", command: cmd, timeout: 5 });
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "shoji-hooks-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

test("our hooks are added beside the user's own, which stay exactly as they were", () => {
  const before = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const after = mergeClaudeHooks(before, HOOK) as any;
  // Everything but `hooks` is untouched, and so is every existing hook group, in order.
  expect({ ...after, hooks: undefined }).toEqual({ ...before, hooks: undefined });
  for (const [event, groups] of Object.entries<unknown[]>(before.hooks)) expect(after.hooks[event].slice(0, groups.length)).toEqual(groups);
  expect(after.hooks.SessionStart.at(-1)).toEqual({ matcher: "startup|resume|clear", hooks: [ours()] });
  expect(after.hooks.UserPromptSubmit.at(-1)).toEqual({ hooks: [ours()] });
  expect(after.hooks.PostToolUse.at(-1)).toEqual({ hooks: [ours()] });
  expect(after.hooks.Notification.at(-1)).toEqual({ matcher: "permission_prompt", hooks: [ours()] });
  expect(after.hooks.Stop.at(-1)).toEqual({ hooks: [ours()] });
  // Nothing added where we have no hook.
  for (const e of ["PreToolUse", "PermissionRequest", "SessionEnd"]) expect(after.hooks[e]).toEqual(before.hooks[e]);
  expect(before).toEqual(JSON.parse(readFileSync(FIXTURE, "utf8"))); // the input isn't mutated
});

test("merging again changes nothing: no duplicates", () => {
  const once = mergeClaudeHooks(JSON.parse(readFileSync(FIXTURE, "utf8")), HOOK);
  expect(mergeClaudeHooks(once, HOOK)).toEqual(once);
});

test("an earlier install of ours is replaced, even at another path, and other commands in its group stay", () => {
  const old = {
    hooks: {
      Stop: [{ hooks: [{ type: "command", command: "'/old/home/.local/share/shoji/claude-status.sh'", timeout: 9 }, { type: "command", command: "say done" }] }],
      Notification: [{ matcher: "", hooks: [{ type: "command", command: "/old/home/.local/share/shoji/claude-status.sh" }] }],
    },
  };
  const after = mergeClaudeHooks(old, HOOK) as any;
  expect(after.hooks.Stop).toEqual([{ hooks: [{ type: "command", command: "say done" }] }, { hooks: [ours()] }]);
  expect(after.hooks.Notification).toEqual([{ matcher: "permission_prompt", hooks: [ours()] }]);
});

test("no settings yet, or settings without hooks", () => {
  expect(Object.keys((mergeClaudeHooks(null, HOOK) as any).hooks).sort()).toEqual(["Notification", "PostToolUse", "SessionStart", "Stop", "UserPromptSubmit"]);
  expect((mergeClaudeHooks({ model: "opus" }, HOOK) as any).model).toBe("opus");
});

test("settings it can't safely change are refused", () => {
  expect(() => mergeClaudeHooks([], HOOK)).toThrow(/object/);
  expect(() => mergeClaudeHooks({ hooks: [] }, HOOK)).toThrow(/hooks/);
  expect(() => mergeClaudeHooks({ hooks: { Stop: {} } }, HOOK)).toThrow(/Stop/);
});

test("a path with a quote or space is quoted for the shell", () => {
  const after = mergeClaudeHooks(null, "/home/o'brien x/.local/share/shoji/claude-status.sh") as any;
  expect(after.hooks.Stop[0].hooks[0].command).toBe(`'/home/o'\\''brien x/.local/share/shoji/claude-status.sh'`);
});

// --- the CLI, in a temp HOME --------------------------------------------------------------------

async function install(home: string, env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", CLI, "install-claude-hooks"], { env: { PATH: process.env.PATH!, HOME: home, ...env }, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

function home(settings?: string): string {
  const h = mkdtempSync(join(work, "home-"));
  if (settings !== undefined) {
    mkdirSync(join(h, ".claude"));
    writeFileSync(join(h, ".claude", "settings.json"), settings);
  }
  return h;
}

test("install-claude-hooks writes the hook script and merges the settings; a rerun changes nothing", async () => {
  const h = home(readFileSync(FIXTURE, "utf8"));
  chmodSync(join(h, ".claude", "settings.json"), 0o600);
  const r = await install(h);
  expect(r).toMatchObject({ code: 0, err: "" });
  const hook = join(h, ".local", "share", "shoji", "claude-status.sh");
  expect(readFileSync(hook, "utf8")).toBe(readFileSync(join(import.meta.dir, "..", "src", "hooks", "claude-status.sh"), "utf8"));
  expect(statSync(hook).mode & 0o111).toBe(0o111);
  const settings = readFileSync(join(h, ".claude", "settings.json"), "utf8");
  expect(statSync(join(h, ".claude", "settings.json")).mode & 0o777).toBe(0o600);
  expect(JSON.parse(settings)).toEqual(mergeClaudeHooks(JSON.parse(readFileSync(FIXTURE, "utf8")), hook) as object);
  const again = await install(h);
  expect(again.code).toBe(0);
  expect(again.out.trim()).toBe("claude status hooks already in place for default (1 config dir)");
  expect(readFileSync(join(h, ".claude", "settings.json"), "utf8")).toBe(settings);
  expect(readdirSync(join(h, ".claude"))).toEqual(["settings.json"]); // no temp file left
});

test("install-claude-hooks: no ~/.claude yet; CLAUDE_CONFIG_DIR; a symlinked settings file stays a symlink", async () => {
  const fresh = home();
  expect((await install(fresh)).code).toBe(0);
  expect(JSON.parse(readFileSync(join(fresh, ".claude", "settings.json"), "utf8")).hooks.Stop).toHaveLength(1);

  const h = home();
  const cfg = join(h, "cfg");
  expect((await install(h, { CLAUDE_CONFIG_DIR: cfg })).code).toBe(0);
  expect(existsSync(join(cfg, "settings.json"))).toBe(true);
  expect(existsSync(join(h, ".claude"))).toBe(false);

  const dot = home();
  mkdirSync(join(dot, "dotfiles"));
  writeFileSync(join(dot, "dotfiles", "claude.json"), '{"theme":"light"}\n');
  mkdirSync(join(dot, ".claude"));
  symlinkSync(join(dot, "dotfiles", "claude.json"), join(dot, ".claude", "settings.json"));
  expect((await install(dot)).code).toBe(0);
  expect(lstatSync(join(dot, ".claude", "settings.json")).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(join(dot, "dotfiles", "claude.json"), "utf8"))).toMatchObject({ theme: "light", hooks: { Stop: expect.any(Array) } });
});

test("install-claude-hooks leaves settings it can't read alone and says why", async () => {
  const h = home('{"hooks": {"Stop": [ // a comment\n]}}');
  const r = await install(h);
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("default: settings.json is not plain JSON (line 1, column 22)");
  expect(r.err).not.toContain(h);
  expect(readFileSync(join(h, ".claude", "settings.json"), "utf8")).toBe('{"hooks": {"Stop": [ // a comment\n]}}');
});

// --- the claude entries of the box's ~/.config/shoji/box.json (ticket 28) -------------------------

function boxJson(h: string, v: unknown): void {
  mkdirSync(join(h, ".config", "shoji"), { recursive: true });
  writeFileSync(join(h, ".config", "shoji", "box.json"), typeof v === "string" ? v : JSON.stringify(v));
}

test("boxClaudeConfigDirs: each claude entry's CLAUDE_CONFIG_DIR, ~ expanded, once each; other kinds and entries without one are skipped", () => {
  const h = home();
  expect(boxClaudeConfigDirs(h)).toEqual({ dirs: [], defaultNames: [], problem: null }); // no file
  boxJson(h, {
    agents: [
      { name: "claude", kind: "claude" },
      { name: "ultra", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" } },
      { name: "abs", kind: "claude", env: { CLAUDE_CONFIG_DIR: "/srv/claude-abs" } },
      { name: "again", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" } },
      { name: "bare", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~" } },
      { name: "pi", kind: "pi", env: { CLAUDE_CONFIG_DIR: "~/.not-claude" } },
      { name: "aider", kind: "other", command: ["aider"] },
    ],
  });
  expect(boxClaudeConfigDirs(h)).toEqual({
    dirs: [
      { dir: join(h, ".claude-ultra"), names: ["ultra", "again"] },
      { dir: "/srv/claude-abs", names: ["abs"] },
      { dir: h, names: ["bare"] },
    ],
    defaultNames: ["claude"],
    problem: null,
  });
  boxJson(h, "{ nope");
  expect(boxClaudeConfigDirs(h).dirs).toEqual([]);
  expect(boxClaudeConfigDirs(h).problem).toBe("box.json is not valid JSON (line 1, column 3)");
  boxJson(h, { agents: "x" });
  expect(boxClaudeConfigDirs(h)).toMatchObject({ dirs: [] });
});

test("install-claude-hooks also installs into every CLAUDE_CONFIG_DIR a claude entry in box.json names", async () => {
  const h = home();
  boxJson(h, { agents: [{ name: "claude", kind: "claude" }, { name: "ultra", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" } }, { name: "pi", kind: "pi" }] });
  const r = await install(h);
  expect(r).toMatchObject({ code: 0, err: "" });
  const hook = join(h, ".local", "share", "shoji", "claude-status.sh");
  for (const dir of [".claude", ".claude-ultra"]) expect(JSON.parse(readFileSync(join(h, dir, "settings.json"), "utf8"))).toEqual(mergeClaudeHooks(null, hook) as object);
  // Entry names and a count, never a config dir's path.
  expect(r.out.trim()).toBe("claude status hooks installed for claude, ultra (2 config dirs)");
  const again = await install(h);
  expect(again.code).toBe(0);
  expect(again.out.trim()).toBe("claude status hooks already in place for claude, ultra (2 config dirs)");
});

test("install-claude-hooks: a bad box.json is reported, and ~/.claude still gets the hooks", async () => {
  const h = home();
  boxJson(h, "{ nope");
  const r = await install(h);
  expect(r.code).toBe(0);
  expect(r.err).toContain("box.json");
  expect(existsSync(join(h, ".claude", "settings.json"))).toBe(true);
});

test("install-claude-hooks never prints a box.json env value or a config dir, whatever is wrong with the file", async () => {
  const secret = "sk-ant-TOPSECRET-123";
  for (const text of [
    `{"agents": [{"name": "x", "kind": "claude", "env": {"ANTHROPIC_API_KEY": "${secret}", "CLAUDE_CONFIG_DIR": "~/.c-x"}}`, // cut short
    `{"agents": [{"name": "x", "kind": "claude", "env": {"ANTHROPIC_API_KEY": ${secret}}}]}`, // unquoted value
    `{"agents": [{"name": "x", "kind": "claude", "env": {"ANTHROPIC_API_KEY": "${secret}", "CLAUDE_CONFIG_DIR": "~/.c-x"}}]}`, // fine
  ]) {
    const h = home();
    boxJson(h, text);
    mkdirSync(join(h, ".c-x"));
    writeFileSync(join(h, ".c-x", "settings.json"), `{"env": {"TOKEN": "${secret}"}, oops}`);
    const r = await install(h);
    for (const out of [r.out, r.err]) {
      expect(out).not.toContain(secret);
      expect(out).not.toContain("TOPSECRET");
      expect(out).not.toContain(".c-x");
    }
    expect(boxClaudeConfigDirs(h).problem ?? "").not.toContain("TOPSECRET");
  }
});

test("src/box-json.ts and client/src/space/box-json.ts are the same but for the line naming the other", () => {
  const body = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8").split("\n").filter((l) => !l.startsWith("// A copy of"));
  expect(body("client/src/space/box-json.ts")).toEqual(body("src/box-json.ts"));
});
