// The one place that picks the runtime implementation: today, hc.
import { HcLink, type LinkOptions } from "./hc/link";
import { HcBoxRuntime } from "./hc/runtime";
import { gatewayLocalPort, type Transport } from "./hc/transport";
import type { BoxRuntime } from "./runtime";

export { freeLocalPort, gatewayLocalPort, isolatedEnv, scratchHcEnv, type Transport } from "./hc/transport";

/**
 * Timings for keeping the line up; tests shorten them.
 * - `backoff`: reconnect delays, default 1 s doubling up to 10 s.
 * - `silenceMs`: a line silent this long is dead, default 45 s (hc heartbeats every 15 s).
 */
export type ConnectOptions = LinkOptions;

/**
 * Connects to the box. Resolves after the first attempt, connected or not: a box that can't be
 * reached yet starts out `reconnecting` and is retried with backoff, like a dropped line, and
 * calls wait for it. The gateway forward (`transport.gateway`) rides the same line.
 */
export async function connectBox(box: string, transport: Transport, options: ConnectOptions = {}): Promise<BoxRuntime> {
  return new HcBoxRuntime(box, await HcLink.open(transport, options), gatewayLocalPort(transport));
}
