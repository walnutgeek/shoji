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

export function shojiStatus(pi: PiEvents, deps: StatusDeps = defaultDeps()): void {
  const id = deps.env.HC_TERMINAL_ID;
  if (!id) return;

  let on = false; // pi is the terminal's program (decided at session_start)
  let running = false;
  let settled: Word = "idle"; // what a prompt outside a run goes back to
  let ended: { stopReason?: string; errorMessage?: string } | undefined; // the last run's last reply
  let last = "";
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

  pi.on("session_start", (_e, ctx) => {
    on = ctx?.mode === "tui" || (ctx?.mode === "print" && deps.tty);
    running = false;
    settled = "idle";
    last = "";
    say("idle");
  });
  pi.on("agent_start", () => {
    running = true;
    ended = undefined;
    say("working");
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
  return {
    env,
    tty: process.stdout.isTTY === true,
    write: (seq) => process.stdout.write(seq),
    ask(id) {
      const hc = env.SHOJI_HC || join(env.HOME || homedir(), ".local", "bin", "herdr-core");
      return new Promise((resolve) => {
        execFile(hc, ["get", id, "--json"], { timeout: 2000 }, (err, out) => resolve(err ? null : String(out)));
      });
    },
  };
}

export default function (pi: PiEvents): void {
  shojiStatus(pi);
}
