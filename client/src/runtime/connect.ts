// The one place that picks the runtime implementation: today, hc.
import { HcConnection } from "./hc/connection";
import { HcBoxRuntime } from "./hc/runtime";
import type { Transport } from "./hc/transport";
import type { BoxRuntime } from "./runtime";

export { isolatedEnv, scratchHcEnv, type Transport } from "./hc/transport";

export async function connectBox(box: string, transport: Transport): Promise<BoxRuntime> {
  const { conn } = await HcConnection.open(transport);
  return new HcBoxRuntime(box, conn);
}
