// How the client reaches a box's hc: `ssh box ~/.local/bin/herdr-core connect`, or the same
// command run here for a local box. hc speaks its protocol over the child's stdio, and the same
// ssh forwards a local port to the box's gateway (ADR 0003).
// Node APIs only: this runs in Electron's main process.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { isHcVar } from "../runtime";

export type Transport =
  | {
      kind: "local";
      command: string;
      env?: NodeJS.ProcessEnv;
      /** The gateway's port here: a local box's gateway needs no forward. */
      gateway?: { port: number };
    }
  | {
      kind: "ssh";
      target: string;
      command?: string;
      env?: NodeJS.ProcessEnv;
      /** The ssh program (default `ssh`); tests use a stand-in. */
      ssh?: string;
      /**
       * `-L localPort:127.0.0.1:port` on the ssh that carries hc: the box's gateway, reached here
       * on `localPort`. Every reconnect asks for the same local port.
       */
      gateway?: { port: number; localPort: number };
    };

/** The port here that reaches the box's gateway: forwarded for ssh, the gateway's own for a local box. */
export function gatewayLocalPort(transport: Transport): number | null {
  if (!transport.gateway) return null;
  return transport.kind === "ssh" ? transport.gateway.localPort : transport.gateway.port;
}

/** Keepalives make a connection that died silently (laptop sleep, network change) fail within ~45 s. */
const SSH_OPTS = ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ConnectTimeout=10"];

/**
 * The ssh command line for a box. With a gateway forward, ssh exits when it can't listen on the
 * local port (`ExitOnForwardFailure`), so the line is retried rather than kept up without its forward.
 */
export function sshArgs(transport: Extract<Transport, { kind: "ssh" }>): string[] {
  const forward = transport.gateway
    ? ["-o", "ExitOnForwardFailure=yes", "-L", `${transport.gateway.localPort}:127.0.0.1:${transport.gateway.port}`]
    : [];
  return [...SSH_OPTS, ...forward, transport.target, `${transport.command ?? REMOTE_HC} connect`];
}

/** A port free on 127.0.0.1 now, for the gateway forward: `preferred` if it is free, else any. */
export async function freeLocalPort(preferred = 0): Promise<number> {
  const tryPort = (port: number) =>
    new Promise<number | null>((resolve) => {
      const srv = createServer();
      srv.once("error", () => resolve(null));
      srv.listen(port, "127.0.0.1", () => {
        const got = (srv.address() as { port: number }).port;
        srv.close(() => resolve(got));
      });
    });
  const got = (preferred ? await tryPort(preferred) : null) ?? (await tryPort(0));
  if (got === null) throw new Error("no free local port for the gateway forward");
  return got;
}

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
    if (isHcVar(k)) continue;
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
      : [transport.ssh ?? "ssh", sshArgs(transport)];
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
