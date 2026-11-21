// Nudge: when a review is answered while no `show --await` is listening, type a line into the
// agent's herdr pane once herdr reports that agent idle, so the agent fetches the answer itself.
import { existsSync } from "node:fs";
import { homedir } from "node:os";

/** Where the review's agent runs. `terminal` pins the exact terminal, so a reused pane id is detected. */
export interface HerdrTarget {
  pane: string;
  terminal: string;
  socket: string;
}

export type HerdrRun = (socket: string, args: string[]) => Promise<{ ok: boolean; json: any }>;

/**
 * The herdr binary is chosen by the gateway, never by a request: anyone on the box's localhost can
 * POST to the gateway, and a request-supplied path would let them run any program as this user.
 */
export function herdrBin(env = process.env): string | undefined {
  const local = `${homedir()}/.local/bin/herdr`;
  return env.SHOJI_HERDR || env.HERDR_BIN_PATH || (existsSync(local) ? local : undefined) || Bun.which("herdr") || undefined;
}

export function herdrRunner(bin: string | undefined): HerdrRun {
  return async (socket, args) => {
    if (!bin) return { ok: false, json: null };
    const p = Bun.spawn([bin, ...args], {
      env: { ...process.env, HERDR_ENV: "1", HERDR_SOCKET_PATH: socket },
      stdout: "pipe", stderr: "pipe", stdin: "ignore",
    });
    const out = await new Response(p.stdout).text();
    await p.exited;
    let json: any = null;
    try { json = JSON.parse(out); } catch {}
    return { ok: p.exitCode === 0 && !json?.error, json };
  };
}

/** Called by `show` inside a herdr pane: identifies the agent there, or undefined if there is none. */
export function herdrTargetFromEnv(env = process.env): HerdrTarget | undefined {
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID || !env.HERDR_SOCKET_PATH) return undefined;
  const bin = herdrBin(env);
  if (!bin) return undefined;
  const r = Bun.spawnSync([bin, "agent", "get", env.HERDR_PANE_ID], { stderr: "ignore" });
  try {
    const terminal = JSON.parse(r.stdout.toString())?.result?.agent?.terminal_id;
    return typeof terminal === "string" ? { pane: env.HERDR_PANE_ID, terminal, socket: env.HERDR_SOCKET_PATH } : undefined;
  } catch {
    return undefined;
  }
}

export function validTarget(t: any): HerdrTarget | undefined {
  const ok = t && ["pane", "terminal", "socket"].every((k) => typeof t[k] === "string" && t[k].length > 0 && t[k].length < 512);
  return ok ? { pane: t.pane, terminal: t.terminal, socket: t.socket } : undefined;
}

export const nudgeText = (rid: string) => `shoji: ${rid} answered — run: show --await ${rid}`;

export type NudgeResult = "sent" | "delivered" | "gone" | "expired";

/**
 * Polls the agent until it is idle (or done), then submits the nudge line. Stops early when
 * `delivered()` reports the agent already fetched the answer, or the pane no longer runs that terminal.
 */
export async function nudge(opts: {
  target: HerdrTarget;
  rid: string;
  run: HerdrRun;
  delivered: () => boolean;
  everyMs: number;
  graceMs: number;
  maxMs: number;
}): Promise<NudgeResult> {
  const { target: t, run } = opts;
  const deadline = Date.now() + opts.maxMs;
  await Bun.sleep(opts.graceMs); // an agent between two `--await` calls picks it up by itself
  while (Date.now() < deadline) {
    if (opts.delivered()) return "delivered";
    const g = await run(t.socket, ["agent", "get", t.pane]);
    const a = g.json?.result?.agent;
    if (!g.ok || !a || a.terminal_id !== t.terminal) return "gone";
    if (a.agent_status === "idle" || a.agent_status === "done") {
      // `agent prompt` refuses an agent sitting at an approval dialog, so that case just retries.
      const p = await run(t.socket, ["agent", "prompt", t.pane, nudgeText(opts.rid)]);
      if (p.ok) return "sent";
    }
    await Bun.sleep(opts.everyMs);
  }
  return "expired";
}
