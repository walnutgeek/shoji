// Asks a box which `shoji` it has (ticket 36), over the line the client already has to its hc:
// `~/.local/bin/shoji build-id`, run without a terminal. Built on the runtime adapter only; what
// the answer means is `judgeBoxCli` in setup/setup.ts.
import type { BoxRuntime } from "../runtime/runtime";
import { probeResult, type CliProbe } from "../setup/setup";

/** Exits 127 when there is no shoji, as a shell would; else whatever `build-id` does. */
export const PROBE_ARGV = ["/bin/sh", "-c", 'p="$HOME/.local/bin/shoji"; [ -x "$p" ] || exit 127; exec "$p" build-id'];

export async function probeBoxCli(rt: BoxRuntime): Promise<CliProbe> {
  try {
    return probeResult(await rt.exec(PROBE_ARGV, { timeoutS: 20 }));
  } catch {
    return { state: "unknown" };
  }
}
