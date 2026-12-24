// Against a real hc (ticket 36): asking a box which shoji it has, over its line, and a line that
// waits out its backoff being tried again at once (after setup installed hc). A scratch HOME only.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { connectBox, type Transport } from "../src/runtime/connect";
import type { BoxRuntime } from "../src/runtime/runtime";
import { probeBoxCli } from "../src/space/box-cli";
import { fakeSsh, findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping box shoji probe tests: ${hc.missing}`);

describe.skipIf("missing" in hc)("an ssh box's shoji", () => {
  const path = (hc as { path: string }).path;
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const c of cleanups.splice(0).reverse()) c();
  });

  function box() {
    const scratch = scratchHc(path);
    cleanups.push(() => scratch.stop());
    const ssh = fakeSsh(path, scratch.env, scratch.dir);
    cleanups.push(() => ssh.cleanup());
    return { scratch, ssh };
  }

  async function connect(transport: Transport, backoff = { firstMs: 50, maxMs: 200 }): Promise<BoxRuntime> {
    const rt = await connectBox("oma", transport, { backoff, silenceMs: 30_000 });
    cleanups.push(() => rt.close());
    return rt;
  }

  test("no ~/.local/bin/shoji there: missing; one there: its build id", async () => {
    const { scratch, ssh } = box();
    const rt = await connect({ kind: "ssh", target: "oma", ssh: ssh.path });
    expect(await probeBoxCli(rt)).toEqual({ state: "missing" });
    const bin = join(scratch.dir, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "shoji"), "#!/bin/sh\n[ \"$1\" = build-id ] && echo v0.1.0-rc2\n");
    chmodSync(join(bin, "shoji"), 0o755);
    expect(await probeBoxCli(rt)).toEqual({ state: "found", build: "v0.1.0-rc2" });
  });

  test("a line waiting out a long backoff connects at once on retryNow", async () => {
    const { ssh } = box();
    ssh.setDown(true);
    const rt = await connect({ kind: "ssh", target: "oma", ssh: ssh.path }, { firstMs: 60_000, maxMs: 60_000 });
    expect(rt.link).toBe("reconnecting");
    ssh.setDown(false);
    rt.retryNow();
    await expect.poll(() => rt.link, { timeout: 10_000 }).toBe("connected");
  });
});
