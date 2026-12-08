// The runtime adapter surviving a dropped line, against a real hc at the pinned version.
// Drops are simulated at the transport (this machine cannot ssh to itself): the relay standing in
// for `ssh box herdr-core connect` is killed, frozen, or refused, or the core itself restarts.
import { afterEach, describe, expect, test } from "vitest";
import { connectBox, type ConnectOptions } from "../src/runtime/connect";
import { HcConnection } from "../src/runtime/hc/connection";
import { backoffDelay } from "../src/runtime/hc/link";
import type { AttachOptions, BoxEvent, BoxRuntime, LinkState, Size, TerminalInfo, TerminalLink } from "../src/runtime/runtime";
import { findHc, relay, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping hc reconnect tests: ${hc.missing}`);

/** Fast timings for tests: production waits 1 s → 10 s and 45 s of silence. */
const FAST: ConnectOptions = { backoff: { firstMs: 50, maxMs: 200 }, silenceMs: 30_000 };

test("reconnect delays double from the first up to the cap", () => {
  const b = { firstMs: 1000, maxMs: 10_000 };
  const seq: number[] = [];
  let d: number | undefined;
  for (let i = 0; i < 6; i++) seq.push((d = backoffDelay(d, b)));
  expect(seq).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000]);
});

describe.skipIf("missing" in hc)("hc runtime adapter: dropped connections", () => {
  const path = (hc as { path: string }).path;
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const c of cleanups.splice(0).reverse()) c();
  });

  /** A fresh hc, a breakable relay to it, and a box connected through that relay. */
  async function setup(opts: ConnectOptions = FAST, hcOpts: { heartbeatMs?: number } = {}) {
    const scratch = scratchHc(path, hcOpts);
    cleanups.push(() => scratch.stop());
    const line = relay(path, scratch.env, scratch.dir);
    cleanups.push(() => line.cleanup());
    const box = await connectBox("local", line.transport, opts);
    cleanups.push(() => box.close());
    const links: LinkState[] = [];
    box.onLink((s) => links.push(s));
    return { scratch, line, box, links };
  }

  test("a killed line comes back by itself: the tile goes reconnecting, then hc's first paint restores its screen", async () => {
    const { line, box, links } = await setup();
    expect(box.link).toBe("connected");
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watchTile(box, t.address);
    a.terminalLink.input("echo before-$((40+2))\r");
    await a.waitFor(/before-42/);

    line.kill();
    await expect.poll(() => a.log).toContain("reconnecting");
    await expect.poll(() => a.log).toContain("reattached");
    expect(a.ended).toBeNull();
    expect(links).toEqual(["reconnecting", "connected"]);
    expect(line.started()).toBe(2);
    // The first paint after reattaching repaints the screen: nothing was typed since.
    await a.waitFor(/before-42/, { after: a.reattachedAt() });
    // And the same TerminalLink carries input again.
    a.terminalLink.input("echo after-$((50+5))\r");
    await a.waitFor(/after-55/);
  });

  test("history is painted on the first attach only: a reattach after a drop repaints the screen, not the scrollback again", async () => {
    const { line, box } = await setup();
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 10 } });
    const first = await watchTile(box, t.address, { cols: 80, rows: 10 });
    first.terminalLink.input("for i in $(seq 1 40); do echo row-$i; done; echo end-$((40+2))\r");
    await first.waitFor(/end-42/);
    await first.terminalLink.detach();

    const a = await watchTile(box, t.address, { cols: 80, rows: 10 }, { history: 1000 });
    await a.waitFor(/row-3\r?\n[^]*end-42/);
    line.kill();
    await expect.poll(() => a.log).toContain("reattached");
    await a.waitFor(/end-42/, { after: a.reattachedAt() });
    expect(a.text().slice(a.reattachedAt())).not.toMatch(/row-3\r?\n/);
  });

  test("a resize made while the line was down reaches hc after reattaching", async () => {
    const { line, box } = await setup();
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watchTile(box, t.address);
    line.setDown(true);
    line.kill();
    await expect.poll(() => box.link).toBe("reconnecting");
    a.terminalLink.resize({ cols: 99, rows: 31 });
    line.setDown(false);
    await expect.poll(() => a.log).toContain("reattached");
    a.terminalLink.input("stty size\r");
    await a.waitFor(/31 99/);
  });

  test("an unreachable box is retried with backoff until it answers", async () => {
    const { line, box } = await setup({ backoff: { firstMs: 30, maxMs: 120 }, silenceMs: 30_000 });
    line.setDown(true);
    line.kill();
    await expect.poll(() => box.link).toBe("reconnecting");
    await new Promise((r) => setTimeout(r, 600));
    expect(box.link).toBe("reconnecting");
    line.setDown(false);
    await expect.poll(() => box.link).toBe("connected");
    // Calls made while it was down wait for the line rather than fail.
    expect(await box.get("nope")).toBeNull();
  });

  test("calls made while reconnecting wait for the line", async () => {
    const { line, box } = await setup();
    line.setDown(true);
    line.kill();
    await expect.poll(() => box.link).toBe("reconnecting");
    const pending = box.run({ argv: ["sh"], name: "later", size: { cols: 80, rows: 24 } });
    line.setDown(false);
    expect((await pending).name).toBe("later");
  });

  test("a silently dead line (no bytes, nothing closed) is noticed by the missing heartbeats and replaced", async () => {
    const { line, box, links } = await setup({ backoff: { firstMs: 50, maxMs: 200 }, silenceMs: 800 }, { heartbeatMs: 100 });
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watchTile(box, t.address);
    a.terminalLink.input("echo quiet-$((3*3))\r");
    await a.waitFor(/quiet-9/);
    // Heartbeats alone keep an idle line up past the silence limit.
    await new Promise((r) => setTimeout(r, 1200));
    expect(links).toEqual([]);

    const frozen = line.current();
    line.freeze();
    await expect.poll(() => links, { timeout: 5000 }).toEqual(["reconnecting", "connected"]);
    expect(line.current()).not.toBe(frozen);
    await expect.poll(() => a.log).toContain("reattached");
    await a.waitFor(/quiet-9/, { after: a.reattachedAt() });
  });

  test("a core restart (sequence numbers start over): watchers get a fresh snapshot and tiles reattach", async () => {
    const { scratch, box } = await setup();
    const t = await box.run({ argv: ["sh"], name: "survivor", size: { cols: 80, rows: 24 } });
    const w = watchBox(box);
    await expect.poll(() => w.snapshots.length).toBe(1);
    expect(w.snapshots[0]!.why).toBe("subscribed");
    const a = await watchTile(box, t.address);
    a.terminalLink.input("echo kept-$((2*21))\r");
    await a.waitFor(/kept-42/);

    scratch.cli("server", "restart");
    await expect.poll(() => a.log, { timeout: 10_000 }).toContain("reattached");
    await expect.poll(() => w.snapshots.map((s) => s.why)).toEqual(["subscribed", "reconnected"]);
    expect(w.snapshots[1]!.terminals.map((x) => x.name)).toContain("survivor");
    await a.waitFor(/kept-42/, { after: a.reattachedAt() });

    // Events flow on the new subscription.
    const other = await box.run({ argv: ["sh"], name: "after-restart", size: { cols: 80, rows: 24 } });
    await expect.poll(() => w.events.some((e) => e.type === "created" && e.terminal.address === other.address)).toBe(true);
  });

  test("events: created, size and finished arrive with box-qualified addresses", async () => {
    const { box } = await setup();
    const w = watchBox(box);
    await expect.poll(() => w.snapshots.length).toBe(1);
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watchTile(box, t.address);
    a.terminalLink.resize({ cols: 90, rows: 30 });
    a.terminalLink.input("exit 3\r");
    await expect.poll(() => w.events.find((e) => e.type === "finished" && e.address === t.address)).toMatchObject({ exitCode: 3 });
    expect(w.events).toContainEqual({ type: "created", terminal: expect.objectContaining({ address: t.address }) });
    expect(w.events).toContainEqual({ type: "size", address: t.address, size: { cols: 90, rows: 30 } });
  });

  test("a watcher that fell behind gets `missed`: a fresh snapshot replaces what it had", async () => {
    const { scratch, line, box, links } = await setup();
    const w = watchBox(box);
    await expect.poll(() => w.snapshots.length).toBe(1);
    const t = await box.run({ argv: ["sh"], name: "busy", size: { cols: 80, rows: 24 } });
    await expect.poll(() => w.events.length).toBeGreaterThan(0);

    // Freeze our line, then make hc queue more events for us than it keeps (4 MiB) from a second
    // connection: 80 label changes of 64 KiB each.
    line.freeze();
    const { conn: flood } = await HcConnection.open({ kind: "local", command: path, env: scratch.env });
    cleanups.push(() => flood.close());
    const big = "x".repeat(64 * 1024);
    const local = t.address.split("/")[1]!;
    for (let i = 0; i < 80; i++) await flood.call("terminal.label", { terminal: local, labels: { bulk: `${i}${big}` } });
    await flood.call("terminal.label", { terminal: local, labels: { bulk: "" } });
    line.thaw();

    await expect.poll(() => w.snapshots.map((s) => s.why), { timeout: 10_000 }).toEqual(["subscribed", "missed"]);
    expect(links).toEqual([]); // a resync, not a reconnect
    expect(w.snapshots[1]!.terminals.map((x) => x.address)).toContain(t.address);
    // The stream carries on after the snapshot.
    const n = w.events.length;
    await box.run({ argv: ["sh"], name: "after-missed", size: { cols: 80, rows: 24 } });
    await expect.poll(() => w.events.slice(n).some((e) => e.type === "created" && e.terminal.name === "after-missed")).toBe(true);
  });

  test("a watcher added while the line is down starts once it is back", async () => {
    const { line, box } = await setup();
    line.setDown(true);
    line.kill();
    await expect.poll(() => box.link).toBe("reconnecting");
    const w = watchBox(box);
    line.setDown(false);
    await expect.poll(() => w.snapshots.map((s) => s.why)).toEqual(["subscribed"]);
  });

  test("close() while reconnecting ends tiles and stops retrying", async () => {
    const { line, box, links } = await setup();
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watchTile(box, t.address);
    line.setDown(true);
    line.kill();
    await expect.poll(() => box.link).toBe("reconnecting");
    box.close();
    expect(box.link).toBe("closed");
    expect(a.ended?.reason).toBe("closed");
    await expect(box.get("x")).rejects.toThrow();
    const tries = line.started();
    line.setDown(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(line.started()).toBe(tries);
    expect(links.at(-1)).toBe("closed");
  });

  function watchBox(box: BoxRuntime) {
    const snapshots: { terminals: TerminalInfo[]; why: string }[] = [];
    const events: BoxEvent[] = [];
    const stop = box.watch({
      onSnapshot: (terminals, why) => snapshots.push({ terminals, why }),
      onEvent: (e) => events.push(e),
    });
    cleanups.push(stop);
    return { snapshots, events };
  }

  /** Attach like a tile does: acknowledge everything, and log the reconnect hooks. */
  async function watchTile(box: BoxRuntime, address: string, size: Size = { cols: 80, rows: 24 }, options?: AttachOptions) {
    const dec = new TextDecoder();
    let text = "";
    let reattachedAt = 0;
    const state = { log: [] as string[], ended: null as { reason: string } | null };
    let terminalLink!: TerminalLink;
    terminalLink = await box.attach(address, size, {
      onData(b) {
        text += dec.decode(b, { stream: true });
        terminalLink?.consumed(b.byteLength);
      },
      onEnd: (e) => (state.ended = e),
      onReconnecting: () => state.log.push("reconnecting"),
      onReattached: () => {
        reattachedAt = text.length;
        state.log.push("reattached");
      },
    }, options);
    return {
      terminalLink,
      get log() {
        return state.log;
      },
      get ended() {
        return state.ended;
      },
      reattachedAt: () => reattachedAt,
      text: () => text,
      async waitFor(re: RegExp, opts: { after?: number; ms?: number } = {}) {
        const until = Date.now() + (opts.ms ?? 10_000);
        while (!re.test(text.slice(opts.after ?? 0))) {
          if (Date.now() > until) throw new Error(`no ${re} in output: ${JSON.stringify(text.slice(-500))}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      },
    };
  }
});
