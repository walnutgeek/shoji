// How the client reaches a box's hc: `ssh box ~/.local/bin/herdr-core connect`, or the same
// command run here for a local box. hc speaks its protocol over the child's stdio.
// Node APIs only: this runs in Electron's main process.
import { spawn } from "node:child_process";

export type Transport =
  | { kind: "local"; command: string; env?: NodeJS.ProcessEnv }
  | { kind: "ssh"; target: string; command?: string; env?: NodeJS.ProcessEnv };

/** A byte pipe to hc. */
export interface Pipe {
  write(bytes: Uint8Array): void;
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: (why: string) => void): void;
  kill(): void;
}

/** hc under ssh: the install path, since non-interactive ssh may lack ~/.local/bin on PATH. */
export const REMOTE_HC = "~/.local/bin/herdr-core";

/**
 * The environment for hc children: `base` without HERDR_* (so a herdr pane's variables never
 * steer this client) and without HC_* unless set in `extra`, plus `extra`.
 */
export function isolatedEnv(base: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (k.startsWith("HERDR_") || k.startsWith("HC_")) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

/**
 * A throwaway hc: HOME, XDG state/config/runtime dirs under `dir`, so its core, terminals and
 * state are never the user's. Keep `dir` short: hc's Unix socket lives in it.
 */
export function scratchHcEnv(base: NodeJS.ProcessEnv, dir: string, session = "shoji"): NodeJS.ProcessEnv {
  return isolatedEnv(base, {
    HOME: dir,
    XDG_RUNTIME_DIR: dir,
    XDG_STATE_HOME: `${dir}/state`,
    XDG_CONFIG_HOME: `${dir}/config`,
    HC_SESSION: session,
  });
}

/**
 * Runs `argv` with every fd above stderr closed. libuv's spawn passes on any fd not marked
 * close-on-exec, and Electron's main process has some (Chromium's cache files, the pipes of
 * whoever launched it). A local `connect` autostarts the hc core, and the core and every terminal
 * it starts would hold those for good. bash, because it closes fds above 9 (dash can't).
 */
export function withoutInheritedFds(argv: string[]): [string, string[]] {
  const script = 'for fd in $(ls /dev/fd); do [ "$fd" -gt 2 ] && eval "exec $fd>&-"; done 2>/dev/null; exec "$@"';
  return ["/bin/bash", ["-c", script, "bash", ...argv]];
}

export function openPipe(transport: Transport): Pipe {
  const [cmd, args] =
    transport.kind === "local"
      ? withoutInheritedFds([transport.command, "connect"])
      : [
          "ssh",
          ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", transport.target, `${transport.command ?? REMOTE_HC} connect`],
        ];
  const child = spawn(cmd, args, {
    env: transport.env ?? isolatedEnv(process.env),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (s: string) => {
    stderr = (stderr + s).slice(-2000);
  });
  const closeCbs: ((why: string) => void)[] = [];
  let closed = false;
  const close = (why: string) => {
    if (closed) return;
    closed = true;
    for (const cb of closeCbs) cb(stderr.trim() ? `${why}: ${stderr.trim()}` : why);
  };
  child.on("error", (e) => close(`cannot start ${cmd}: ${e.message}`));
  child.on("exit", (code, signal) => close(`${cmd} exited (${signal ?? code})`));
  child.stdin.on("error", () => {});
  return {
    write: (bytes) => {
      if (!closed) child.stdin.write(bytes);
    },
    onData: (cb) => child.stdout.on("data", (b: Buffer) => cb(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))),
    onClose: (cb) => closeCbs.push(cb),
    kill: () => {
      child.stdin.end();
      child.kill();
      // A stopped child (a frozen line) only acts on SIGTERM once continued.
      if (child.exitCode === null) child.kill("SIGCONT");
    },
  };
}
