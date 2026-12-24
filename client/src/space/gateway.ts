// The box's gateway runs as an hc terminal named `shoji-gateway`, running `shoji gateway
// --supervise`, which restarts the gateway whenever it exits (hc doesn't restart programs). Each
// time the client connects (the first time, and after every reconnect), it starts that terminal
// if the box has none live. hc keeps names unique among live terminals, so two clients connecting
// at once start one between them (ADR 0003). Built on the runtime adapter only.
import { NameTaken, type BoxRuntime, type TerminalInfo } from "../runtime/runtime";

/** The terminal's hc name; `OWN_TERMINALS` keeps it out of tiles and the unplaced list. */
export const GATEWAY_TERMINAL = "shoji-gateway";
/** The gateway's port on a box, as step 1's `show` uses it. */
export const DEFAULT_GATEWAY_PORT = 7717;

/**
 * The supervisor as installed on a box (`scripts/install.sh` puts `shoji` in ~/.local/bin). Through
 * `sh`, since hc runs argv as given and doesn't expand `~` or `$HOME`.
 */
export function gatewayArgv(port: number): string[] {
  return ["sh", "-c", 'exec "$HOME/.local/bin/shoji" gateway --supervise --port "$1"', "shoji-gateway", String(port)];
}

export interface KeepGatewayOptions {
  /** The supervisor's command; default `gatewayArgv(DEFAULT_GATEWAY_PORT)`. */
  argv?: string[];
  /** A start that failed for another reason than a live one already being there. */
  onError?: (e: unknown) => void;
}

/**
 * Starts `shoji-gateway` on every connect if the box has none live. A finished one (its supervisor
 * was killed) is removed first, so it doesn't linger. Started with no caller, so it has no parent.
 * Returns a stop.
 */
export function keepGateway(rt: BoxRuntime, options: KeepGatewayOptions = {}): () => void {
  const argv = options.argv ?? gatewayArgv(DEFAULT_GATEWAY_PORT);
  let stopped = false;
  let starting: Promise<void> | null = null;
  const ensure = async (terminals: TerminalInfo[]) => {
    const mine = terminals.filter((t) => t.name === GATEWAY_TERMINAL);
    if (mine.some((t) => t.state === "live")) return;
    for (const t of mine) await rt.remove(t.address).catch(() => {});
    if (stopped) return;
    try {
      await rt.run({ name: GATEWAY_TERMINAL, argv });
    } catch (e) {
      if (e instanceof NameTaken) return; // another client started it a moment ago
      options.onError?.(e);
    }
  };
  const stop = rt.watch({
    onSnapshot: (terminals, why) => {
      // A connect, not a resync: `missed` only means events were dropped on a line that stayed up.
      if (why === "missed" || stopped || starting) return;
      starting = ensure(terminals).finally(() => (starting = null));
    },
    onEvent: () => {},
  });
  return () => {
    stopped = true;
    stop();
  };
}

/**
 * Ends the box's gateway terminal and starts it again (ticket 36: after setup installed another
 * build). The supervisor keeps the gateway it started, of its own build, for as long as that runs;
 * a new one, from the binary now on disk, judges the old gateway stale and replaces it.
 */
export async function restartGateway(rt: BoxRuntime, argv: string[] = gatewayArgv(DEFAULT_GATEWAY_PORT)): Promise<void> {
  const t = await rt.get(GATEWAY_TERMINAL);
  if (t) {
    if (t.state === "live") await rt.kill(t.address);
    await rt.remove(t.address).catch(() => {});
  }
  try {
    await rt.run({ name: GATEWAY_TERMINAL, argv });
  } catch (e) {
    if (!(e instanceof NameTaken)) throw e; // another client started it a moment ago
  }
}
