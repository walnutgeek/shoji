// Shoji's pi status extension: reports pi's status to the hc terminal it runs in, as OSC 7501
// (hc's Program Status Protocol), with the words the claude hook uses (src/hooks/claude-status.sh).
// `shoji install-pi-extension` copies this file into ~/.pi/agent/extensions/ (or
// $PI_CODING_AGENT_DIR/extensions/), where pi loads it at startup.
//
//   session_start     -> idle
//   agent_start       -> working
//   ui_prompt_start   -> blocked, msg the prompt's title (an extension's confirm/select/input)
//   ui_prompt_end     -> working while a run is going, else what it was before the prompt
//   agent_settled     -> done (no retry, compaction or follow-up left); idle if the run was
//                        interrupted (Esc), error if it ended in one
//
// - Outside an hc terminal (no HC_TERMINAL_ID: a herdr pane, a plain terminal) it does nothing.
// - Only while pi is the terminal's program: TUI mode, or print mode with stdout on the terminal.
//   In rpc and json modes stdout is a protocol, and a pi piped by another program says nothing.
// - It writes to pi's own stdout: an extension runs inside pi, whose stdout is the hc terminal's
//   pty (checked with pi 0.85.1; /dev/tty opens too).
// - A pi that reports status by itself is left to do so: once hc holds a report that isn't one of
//   Shoji's (ours carry title "shoji-pi", the claude hook's msg "shoji-hook"), it stays quiet.
//   pi 0.85.1 doesn't report by itself.
// - Whatever the status, it keeps pi's session id on the terminal, as the hc labels
//   `shoji-session=pi:<id>` and `shoji-session-pid=<pi's pid>`, for Shoji to resume that session
//   once pi has ended. It changes with /new, /resume and a fork. A pi started by another agent in
//   the same terminal leaves that agent's id: its pid is on the terminal, and it still runs.
// Self-contained (no imports from pi), so it loads in any pi with extensions. Test seams: the
// second argument of shojiStatus; SHOJI_HC (the herdr-core to ask).
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

type Word = "idle" | "working" | "blocked" | "done" | "error";
type Handler = (event: any, ctx: any) => unknown;
/** The part of pi's ExtensionAPI this uses. */
export interface PiEvents {
  on(event: string, handler: Handler): void;
}
export interface StatusDeps {
  env: Record<string, string | undefined>;
  /** Whether pi's stdout is a terminal. */
  tty: boolean;
  /** Puts the sequence on the terminal. */
  write(seq: string): void;
  /** `herdr-core get <id> --json`'s output, or null when hc can't be asked. */
  ask(id: string): Promise<string | null>;
  /** `herdr-core label <id> <key=value>…`; rejects when it fails. */
  label(id: string, pairs: string[]): Promise<void>;
  /** pi's own, and whether another process runs. */
  pid: number;
  alive(pid: number): boolean;
}

export const MARK = "shoji-pi";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** One report: `ESC ] 7501 ; state=…:app=pi:title=<b64 mark>[:msg=<b64>] ESC \`. */
export function report(state: Word, msg?: string): string {
  const text = msg?.replace(/\s+/g, " ").trim().slice(0, 200);
  return `\x1b]7501;state=${state}:app=pi:title=${b64(MARK)}${text ? `:msg=${b64(text)}` : ""}\x1b\\`;
}

/** Whether hc's record of the terminal (`get --json`) holds a status someone other than Shoji reported. */
export function reportedByOther(get: string): boolean {
  let status: unknown;
  try {
    status = JSON.parse(get)?.status;
  } catch {
    return false;
  }
  if (!status || typeof status !== "object") return false;
  const s = status as { title?: unknown; msg?: unknown };
  return s.title !== MARK && s.msg !== "shoji-hook";
}

/** The session `ctx` is in, if it can be resumed by id: saved (not `--no-session`), with a plain id. */
function sessionId(ctx: any): string | null {
  try {
    const id = ctx.sessionManager.getSessionId();
    return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) && ctx.sessionManager.getSessionFile() ? id : null;
  } catch {
    return null;
  }
}

/** Whether pi (`pid`) may put its session on the terminal, by hc's record of it (`get --json`): it is live, and no other agent that still runs is on it. */
export function ownsTerminal(get: string, pid: number, alive: (pid: number) => boolean): boolean {
  try {
    const t = JSON.parse(get);
    const owner = Number(t.labels?.["shoji-session-pid"]);
    return t.state === "live" && !(owner > 0 && owner !== pid && alive(owner));
  } catch {
    return false;
  }
}

export function shojiStatus(pi: PiEvents, deps: StatusDeps = defaultDeps()): void {
  const id = deps.env.HC_TERMINAL_ID;
  if (!id) return;

  let on = false; // pi is the terminal's program (decided at session_start)
  let running = false;
  let settled: Word = "idle"; // what a prompt outside a run goes back to
  let ended: { stopReason?: string; errorMessage?: string } | undefined; // the last run's last reply
  let last = "";
  let session: string | null = null; // the one on the terminal
  let chain: Promise<void> = Promise.resolve();

  // Reports go out one at a time, in order; each first asks hc whether pi speaks for itself.
  const say = (state: Word, msg?: string) => {
    if (!on) return;
    const seq = report(state, msg);
    if (seq === last) return;
    last = seq;
    chain = chain.then(async () => {
      const now = await deps.ask(id).catch(() => null);
      if (now !== null && reportedByOther(now)) return;
      try {
        deps.write(seq);
      } catch {
        // A status report never gets in pi's way.
      }
    });
  };

  const track = (ctx: unknown) => {
    const now = on ? sessionId(ctx) : null;
    if (!now || now === session) return;
    chain = chain.then(async () => {
      try {
        const get = await deps.ask(id);
        if (get === null || !ownsTerminal(get, deps.pid, deps.alive)) return;
        await deps.label(id, [`shoji-session=pi:${now}`, `shoji-session-pid=${deps.pid}`]);
        session = now;
      } catch {
        // Tried again with the next run.
      }
    });
  };

  pi.on("session_start", (_e, ctx) => {
    on = ctx?.mode === "tui" || (ctx?.mode === "print" && deps.tty);
    running = false;
    settled = "idle";
    last = "";
    say("idle");
    track(ctx);
  });
  pi.on("agent_start", (_e, ctx) => {
    running = true;
    ended = undefined;
    say("working");
    track(ctx);
  });
  pi.on("agent_end", (e) => {
    const msgs: any[] = Array.isArray(e?.messages) ? e.messages : [];
    ended = msgs.filter((m) => m?.role === "assistant").at(-1);
  });
  pi.on("ui_prompt_start", (e) => say("blocked", typeof e?.title === "string" ? e.title : undefined));
  pi.on("ui_prompt_end", () => say(running ? "working" : settled));
  pi.on("agent_settled", () => {
    running = false;
    if (ended?.stopReason === "error") {
      settled = "error";
      say("error", ended.errorMessage);
    } else {
      settled = ended?.stopReason === "aborted" ? "idle" : "done";
      say(settled);
    }
  });
}

function defaultDeps(): StatusDeps {
  const env = process.env;
  const hc = (...args: string[]) =>
    new Promise<string>((resolve, reject) => {
      const path = env.SHOJI_HC || join(env.HOME || homedir(), ".local", "bin", "herdr-core");
      execFile(path, args, { timeout: 2000 }, (err, out) => (err ? reject(err) : resolve(String(out))));
    });
  return {
    env,
    tty: process.stdout.isTTY === true,
    write: (seq) => process.stdout.write(seq),
    ask: (id) => hc("get", id, "--json").catch(() => null),
    label: async (id, pairs) => void (await hc("label", id, ...pairs)),
    pid: process.pid,
    alive(pid) {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    },
  };
}

export default function (pi: PiEvents): void {
  shojiStatus(pi);
}
