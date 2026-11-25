// Nudge: when a review is answered while no `show --await` is listening, type a line into the
// agent's terminal once it is idle, so the agent fetches the answer itself: its herdr pane (step 1)
// or its hc terminal (step 2, below).
import { existsSync, lstatSync } from "node:fs";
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

// ---------------- hc ----------------
// An agent in an hc terminal is nudged through `herdr-core send`, once hc says the agent is idle
// or done. hc addresses (`t7`) are never reused on a core, so no second id is needed to tell a
// reused terminal apart; the core's socket is recorded instead, so the gateway reaches the agent's
// core and no other (`t7` names a different terminal on every core).

/** Where the review's agent runs: its hc terminal and the socket of that terminal's core. */
export interface HcTarget {
  terminal: string;
  socket: string;
}

/** What `follow` reports: the terminal's status word (null when it reports none), or that it is gone. */
export type HcEvent = { kind: "status"; state: string | null } | { kind: "gone" };

/** The two things the nudge needs from hc; tests give a fake. */
export interface HcApi {
  /**
   * Follows one terminal: its current status first, then each change. Resolves "gone" when the
   * terminal is or becomes gone (finished, removed, never existed, its core's socket missing),
   * "ended" when the stream stops otherwise (the core restarting, `signal` aborted).
   */
  follow(t: HcTarget, onEvent: (e: HcEvent) => void, signal: AbortSignal): Promise<"gone" | "ended">;
  /** `hc send`; `ifIdle` adds `--if idle`. "busy": nothing typed (not idle, or blocked); "failed": anything else. */
  send(t: HcTarget, text: string, ifIdle: boolean, signal: AbortSignal): Promise<"sent" | "busy" | "gone" | "failed">;
}

/**
 * The hc binary, chosen by the gateway and never by a request (as with `herdrBin`): `SHOJI_HC`, else
 * the pinned install at ~/.local/bin/herdr-core. Not a bare `hc` from PATH: some systems ship an
 * unrelated `hc`.
 */
export function hcBin(env = process.env): string | undefined {
  const local = `${homedir()}/.local/bin/herdr-core`;
  return env.SHOJI_HC || (existsSync(local) ? local : undefined);
}

const HC_TERMINAL_RE = /^t[0-9]{1,9}[a-z]{0,4}$/;

/** Validates an hc target from a request body strictly: it reaches argv and an env var. */
export function validHcTarget(t: any): HcTarget | undefined {
  if (!t || typeof t.terminal !== "string" || typeof t.socket !== "string") return undefined;
  if (!HC_TERMINAL_RE.test(t.terminal)) return undefined;
  // A Unix socket path: absolute, under the ~104-byte limit, no control characters.
  if (!t.socket.startsWith("/") || t.socket.length > 104 || /[\x00-\x1f\x7f]/.test(t.socket)) return undefined;
  return { terminal: t.terminal, socket: t.socket };
}

/** Called by `show` inside an hc terminal: hc sets both variables in every terminal it runs. */
export function hcTargetFromEnv(env = process.env): HcTarget | undefined {
  return validHcTarget({ terminal: env.HC_TERMINAL_ID, socket: env.HC_TERMINAL_SOCKET });
}

/**
 * The environment hc runs with: the gateway's own, minus the variables that would make hc act as
 * the terminal the gateway happens to run in (a gateway `show` started inherits the *agent's*
 * `HC_TERMINAL_ID`; with it, `send` wraps the text in `<hc from="t…">`), and pointed at the
 * recorded core's socket.
 */
export function hcEnv(t: HcTarget, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || k === "HC_TERMINAL_ID" || k === "HC_SCOPE" || k === "HC_TERMINAL_SOCKET") continue;
    env[k] = v;
  }
  env.HC_SOCKET = t.socket;
  return env;
}

/** Only a socket this user owns: the path came in a request, so it must at least be a live core of ours. */
function ownSocket(path: string): boolean {
  try {
    const s = lstatSync(path);
    return s.isSocket() && s.uid === process.getuid?.();
  } catch {
    return false;
  }
}

/** The real hc, run as `bin` (no bin: every terminal counts as gone). `base` is the env to start from. */
export function hcRunner(bin: string | undefined, base: NodeJS.ProcessEnv = process.env): HcApi {
  return {
    async follow(t, onEvent, signal) {
      if (!bin || !ownSocket(t.socket)) return "gone";
      if (signal.aborted) return "ended";
      const p = Bun.spawn([bin, "events", "--json", "--terminal", t.terminal], {
        env: hcEnv(t, base), stdin: "ignore", stdout: "pipe", stderr: "ignore",
      });
      const kill = () => p.kill();
      signal.addEventListener("abort", kill);
      let gone = false;
      const see = (line: string) => {
        let m: any;
        try { m = JSON.parse(line); } catch { return; }
        if (Array.isArray(m?.terminals)) {
          // A snapshot: the first line, and again after a resync.
          const me = m.terminals.find((x: any) => x?.address === t.terminal);
          if (!me || me.state !== "live") gone = true;
          else onEvent({ kind: "status", state: me.status?.state ?? null });
        } else if (m?.method === "event" && m.params?.terminal === t.terminal) {
          const ty = m.params.type;
          if (ty === "status") onEvent({ kind: "status", state: m.params.data?.status?.state ?? null });
          else if (ty === "finished" || ty === "removed") gone = true;
        } else if (m?.error?.kind === "not_found") gone = true;
        if (gone) kill();
      };
      try {
        let buf = "";
        const dec = new TextDecoder();
        for await (const chunk of p.stdout) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf("\n")) >= 0) { see(buf.slice(0, i)); buf = buf.slice(i + 1); }
        }
        if (buf.trim()) see(buf);
        await p.exited;
      } finally {
        signal.removeEventListener("abort", kill);
        kill();
      }
      if (gone) onEvent({ kind: "gone" });
      return gone ? "gone" : "ended";
    },
    async send(t, text, ifIdle, signal) {
      if (!bin || !ownSocket(t.socket)) return "gone";
      // `--`: the terminal and text are positional whatever they start with.
      const p = Bun.spawn([bin, "send", "--json", ...(ifIdle ? ["--if", "idle"] : []), "--", t.terminal, text], {
        env: hcEnv(t, base), stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      const kill = () => p.kill();
      signal.addEventListener("abort", kill);
      try {
        const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
        await p.exited;
        if (p.exitCode === 0) return "sent";
        const kind = /"kind":"([a-z_]+)"/.exec(out)?.[1];
        if (kind === "not_found") return "gone";
        if (kind === "status_mismatch" || kind === "blocked") return "busy";
        return "failed";
      } finally {
        signal.removeEventListener("abort", kill);
      }
    },
  };
}

/** Statuses that end a turn: hc's `send` types into either (blocked it refuses). */
const ENDS_TURN = new Set(["idle", "done"]);

/**
 * Waits for the agent's terminal to report idle or done, then types the nudge line with `hc send`
 * (`--if idle` for idle; hc 0.1.21 has no `--if done`, so a plain send for done, which still
 * refuses a blocked terminal). hc's own `draft_wait` holds the send while a person has an
 * unfinished draft in that terminal. Stops early when `delivered()` reports the agent fetched the
 * answer, or the terminal is gone; resubscribes if the event stream drops (a core restart).
 */
export async function nudgeHc(opts: {
  target: HcTarget;
  rid: string;
  hc: HcApi;
  delivered: () => boolean;
  everyMs: number;
  graceMs: number;
  maxMs: number;
  signal?: AbortSignal;
}): Promise<NudgeResult> {
  const { target: t, hc } = opts;
  const outer = opts.signal ?? new AbortController().signal;
  const deadline = Date.now() + opts.maxMs;
  const sleep = (ms: number) => new Promise<void>((r) => {
    const done = () => { clearTimeout(timer); outer.removeEventListener("abort", done); r(); };
    const timer = setTimeout(done, ms);
    outer.addEventListener("abort", done);
  });
  await sleep(opts.graceMs); // an agent between two `--await` calls picks it up by itself
  while (Date.now() < deadline && !outer.aborted) {
    if (opts.delivered()) return "delivered";
    const ac = new AbortController();
    let onAbort = () => {};
    const timers: ReturnType<typeof setTimeout>[] = [];
    const result = await new Promise<NudgeResult | null>((resolve) => {
      let finished = false;
      const end = (r: NudgeResult | null) => { if (!finished) { finished = true; resolve(r); } };
      onAbort = () => end("expired");
      outer.addEventListener("abort", onAbort);
      timers.push(setInterval(() => { if (opts.delivered()) end("delivered"); }, opts.everyMs));
      timers.push(setTimeout(() => end("expired"), Math.max(0, deadline - Date.now())));
      let sending = false;
      let again: string | null = null; // a turn ended while a send was in flight
      const attempt = async (state: string) => {
        if (sending) { again = state; return; }
        sending = true;
        try {
          if (opts.delivered()) return end("delivered");
          const r = await hc.send(t, nudgeText(opts.rid), state === "idle", ac.signal);
          if (r === "sent") return end("sent");
          if (r === "gone") return end("gone");
          // busy or failed: the next idle or done tries again.
        } finally {
          sending = false;
        }
        if (again && !finished) { const s = again; again = null; void attempt(s); }
      };
      hc.follow(t, (e) => {
        if (finished) return;
        if (e.kind === "gone") return end("gone");
        if (e.state && ENDS_TURN.has(e.state)) void attempt(e.state);
        else again = null;
      }, ac.signal).then((how) => end(how === "gone" ? "gone" : null), () => end(null));
    });
    for (const x of timers) clearTimeout(x);
    outer.removeEventListener("abort", onAbort);
    ac.abort(); // ends the `follow` and any send still running
    if (result) return result;
    await sleep(opts.everyMs); // the stream dropped: follow again
  }
  return opts.delivered() ? "delivered" : "expired";
}
