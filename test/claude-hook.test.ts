import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// src/hooks/claude-status.sh given claude's hook payloads on stdin (shapes recorded from claude
// 2.1.326). The terminal it writes to is a file here (SHOJI_STATUS_TTY); the real tty path is
// covered by client/test/claude-hook-hc.test.ts against a real hc.
const HOOK = join(import.meta.dir, "..", "src", "hooks", "claude-status.sh");
let work: string;
let n = 0;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "shoji-hook-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const MARK = Buffer.from("shoji-hook").toString("base64");
const osc = (state: string, extra = "") => `\x1b]7501;state=${state}${extra}:app=claude-code:msg=${MARK}\x1b\\`;

const session = { session_id: "d0528a73", transcript_path: "/x/y.jsonl", cwd: "/tmp/proj" };
const PAYLOADS = {
  start: { ...session, hook_event_name: "SessionStart", source: "startup", model: "claude-haiku-5-5" },
  compact: { ...session, hook_event_name: "SessionStart", source: "compact" },
  prompt: { ...session, prompt_id: "p1", permission_mode: "default", hook_event_name: "UserPromptSubmit", prompt: 'say "hook_event_name":"Stop" back' },
  tool: { ...session, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_response: {} },
  permission: { ...session, prompt_id: "p1", hook_event_name: "Notification", message: "Claude needs your permission", notification_type: "permission_prompt" },
  idlePrompt: { ...session, prompt_id: "p1", hook_event_name: "Notification", message: "Claude is waiting for your input", notification_type: "idle_prompt" },
  stop: { ...session, prompt_id: "p1", hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: "ok" },
  end: { ...session, hook_event_name: "SessionEnd", reason: "exit" },
};

/** A stand-in herdr-core whose `get` prints `record` and logs its arguments. */
function fakeHc(record: unknown | "fail"): { path: string; log: string } {
  const dir = mkdtempSync(join(work, "hc-"));
  const path = join(dir, "herdr-core");
  const log = join(dir, "calls.log");
  const out = record === "fail" ? "exit 3" : `cat <<'JSON'\n${JSON.stringify(record)}\nJSON`;
  writeFileSync(path, `#!/bin/sh\necho "$*" >> '${log}'\n${out}\n`);
  chmodSync(path, 0o755);
  return { path, log };
}

async function hook(payload: unknown, env: Record<string, string | undefined> = {}) {
  const tty = join(work, `tty-${n++}`);
  const p = Bun.spawn(["sh", HOOK], {
    env: { PATH: "/usr/bin:/bin", HOME: work, HC_TERMINAL_ID: "t7", SHOJI_STATUS_TTY: tty, SHOJI_HC: join(work, "no-hc"), ...env } as Record<string, string>,
    stdin: new Blob([JSON.stringify(payload)]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err, wrote: existsSync(tty) ? readFileSync(tty, "utf8") : null };
}

test("each hook reports its status to the terminal as OSC 7501", async () => {
  expect((await hook(PAYLOADS.start)).wrote).toBe(osc("idle"));
  expect((await hook(PAYLOADS.prompt)).wrote).toBe(osc("working"));
  expect((await hook(PAYLOADS.tool)).wrote).toBe(osc("working"));
  expect((await hook(PAYLOADS.permission)).wrote).toBe(osc("blocked", ":kind=permission"));
  expect((await hook(PAYLOADS.stop)).wrote).toBe(osc("done"));
});

test("other notifications, compaction and other hooks report nothing", async () => {
  expect((await hook(PAYLOADS.idlePrompt)).wrote).toBeNull();
  expect((await hook(PAYLOADS.compact)).wrote).toBeNull();
  expect((await hook(PAYLOADS.end)).wrote).toBeNull();
  expect((await hook({ hook_event_name: "Stop" })).wrote).toBe(osc("done"));
  expect((await hook("not json at all")).wrote).toBeNull();
});

test("outside an hc terminal (a herdr pane) it does nothing, and doesn't ask hc", async () => {
  const hc = fakeHc(null);
  for (const p of Object.values(PAYLOADS)) {
    const r = await hook(p, { HC_TERMINAL_ID: undefined, SHOJI_HC: hc.path });
    expect(r).toMatchObject({ code: 0, out: "", err: "", wrote: null });
  }
  expect(existsSync(hc.log)).toBe(false);
});

test("it stays quiet once claude reports its own status, and keeps reporting over its own", async () => {
  const native = fakeHc({ address: "t7", state: "live", status: { app: "claude-code", state: "working" }, title: "" });
  expect((await hook(PAYLOADS.permission, { SHOJI_HC: native.path })).wrote).toBeNull();
  expect(readFileSync(native.log, "utf8")).toBe("get t7 --json\n");
  const nativeBlocked = fakeHc({ status: { app: "claude-code", kind: "permission", msg: "approve Bash: ls", state: "blocked" } });
  expect((await hook(PAYLOADS.stop, { SHOJI_HC: nativeBlocked.path })).wrote).toBeNull();

  const ours = fakeHc({ address: "t7", state: "live", status: { app: "claude-code", msg: "shoji-hook", state: "working" } });
  expect((await hook(PAYLOADS.stop, { SHOJI_HC: ours.path })).wrote).toBe(osc("done"));
  const none = fakeHc({ address: "t7", state: "live", status: null });
  expect((await hook(PAYLOADS.start, { SHOJI_HC: none.path })).wrote).toBe(osc("idle"));
  // hc can't be asked: report anyway (a stale report beats none).
  expect((await hook(PAYLOADS.start, { SHOJI_HC: fakeHc("fail").path })).wrote).toBe(osc("idle"));
});

test("it never fails claude: exit 0, nothing on stdout or stderr", async () => {
  for (const p of Object.values(PAYLOADS)) expect(await hook(p, { SHOJI_STATUS_TTY: "/nonexistent/dir/tty" })).toMatchObject({ code: 0, out: "", err: "" });
});
