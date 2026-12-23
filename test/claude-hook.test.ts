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

const session = { session_id: "d0528a73-1c2d-4e5f-8a9b-0c1d2e3f4a5b", transcript_path: "/x/y.jsonl", cwd: "/tmp/proj" };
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
  const native = fakeHc({ address: "t7", state: "finished", status: { app: "claude-code", state: "working" }, title: "" });
  expect((await hook(PAYLOADS.permission, { SHOJI_HC: native.path })).wrote).toBeNull();
  expect(readFileSync(native.log, "utf8")).toBe("get t7 --json\n"); // it isn't live, so no session is reported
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

// The session id, as the terminal's labels. Which process is claude is read with ps: a stand-in here,
// given the hook's parents from the nearest up (`ps -o ppid= -o tty= -o comm=`). Real process trees,
// with nested agents, are in client/test/claude-hook-hc.test.ts.
const ID = session.session_id;
function fakePs(lines: string[]): string {
  const dir = mkdtempSync(join(work, "ps-"));
  writeFileSync(join(dir, "ps"), `#!/bin/sh\nn=$(cat '${dir}/n' 2>/dev/null || echo 0); echo $((n+1)) > '${dir}/n'\ncase $n in\n${lines.map((l, i) => `${i}) echo '${l}' ;;`).join("\n")}\n*) exit 1 ;;\nesac\n`);
  chmodSync(join(dir, "ps"), 0o755);
  return `${dir}:/usr/bin:/bin`;
}
/** Runs the hook in a terminal with these labels, under claude (pid 4242 behind the shell that started the hook); the `hc label` calls it made. */
async function labelled(payload: unknown, labels: Record<string, string> = {}, over: { ps?: string[]; record?: object } = {}) {
  const hc = fakeHc({ address: "t7", state: "live", labels, status: null, ...over.record });
  const r = await hook(payload, { SHOJI_HC: hc.path, PATH: fakePs(over.ps ?? ["4242 ? sh", "4000 pts/3 claude"]) });
  expect(r).toMatchObject({ code: 0, out: "", err: "" });
  return { wrote: r.wrote, labels: readFileSync(hc.log, "utf8").split("\n").filter((l) => l.startsWith("label")) };
}
const DEAD = "99999999";
const reports = (id: string) => [`label t7 shoji-session=claude:${id} shoji-session-pid=4242`];

test("it reports claude's session id with every event, also where it reports no status", async () => {
  for (const p of Object.values(PAYLOADS)) expect((await labelled(p)).labels).toEqual(reports(ID));
  // A claude that reports its own status: the status stays quiet, the id doesn't.
  const native = await labelled(PAYLOADS.prompt, {}, { record: { status: { app: "claude-code", state: "working" } } });
  expect(native).toEqual({ wrote: null, labels: reports(ID) });
  // macOS's ps: a path, and its own names for ttys.
  expect((await labelled(PAYLOADS.start, {}, { ps: ["4242 ?? /bin/sh", "4000 ttys003 /opt/homebrew/bin/claude"] })).labels).toEqual(reports(ID));
});

test("an id already there isn't reported again; a new one (/clear, /resume) and a new claude's are", async () => {
  const me = String(process.pid); // any live process
  expect((await labelled(PAYLOADS.tool, { "shoji-session": `claude:${ID}`, "shoji-session-pid": me })).labels).toEqual([]);
  // Set by the client when it resumed: claude makes it its own.
  expect((await labelled(PAYLOADS.start, { "shoji-session": `claude:${ID}` })).labels).toEqual(reports(ID));
  expect((await labelled(PAYLOADS.start, { "shoji-session": "claude:older", "shoji-session-pid": DEAD })).labels).toEqual(reports(ID));
});

test("a nested agent's id is left out: while the terminal's own agent runs, or without a terminal of its own", async () => {
  expect((await labelled(PAYLOADS.prompt, { "shoji-session": "claude:main", "shoji-session-pid": String(process.pid) })).labels).toEqual([]);
  expect((await labelled(PAYLOADS.prompt, { "shoji-session": "pi:main", "shoji-session-pid": String(process.pid) })).labels).toEqual([]);
  expect((await labelled(PAYLOADS.prompt, {}, { ps: ["4242 ? sh", "4000 ? claude"] })).labels).toEqual([]);
  // One that outlives the terminal's program.
  expect((await labelled(PAYLOADS.prompt, { "shoji-session": "claude:main", "shoji-session-pid": DEAD }, { record: { state: "finished" } })).labels).toEqual([]);
});

test("only a plain id is reported, and claude's own: not one in a tool's input", async () => {
  for (const id of ["", "-x", "a b", "$(id)", "a/b", "a=b", "x".repeat(200), 7, null]) expect((await labelled({ ...PAYLOADS.start, session_id: id })).labels).toEqual([]);
  expect((await labelled({ hook_event_name: "Stop" })).labels).toEqual([]);
  expect((await labelled({ ...PAYLOADS.tool, tool_input: { session_id: "other", command: '"session_id":"x"' } })).labels).toEqual(reports(ID));
});

test("a label that fails, or an hc that can't be asked, doesn't get in claude's way", async () => {
  const dir = mkdtempSync(join(work, "hc-"));
  const path = join(dir, "herdr-core");
  writeFileSync(path, `#!/bin/sh\n[ "$1" = get ] && { echo '{"state":"live","labels":{},"status":null}'; exit 0; }\necho broken; echo broken >&2; exit 4\n`);
  chmodSync(path, 0o755);
  const PATH = fakePs(["4000 pts/3 claude"]);
  expect(await hook(PAYLOADS.start, { SHOJI_HC: path, PATH })).toEqual({ code: 0, out: "", err: "", wrote: osc("idle") });
  expect(await hook(PAYLOADS.start, { SHOJI_HC: fakeHc("fail").path, PATH })).toEqual({ code: 0, out: "", err: "", wrote: osc("idle") });
});
