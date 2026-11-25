// The runtime adapter against a real hc at the pinned version.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { Attachment, BoxRuntime, Ended, Size } from "../src/runtime/runtime";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping hc adapter tests: ${hc.missing}`);

describe.skipIf("missing" in hc)("hc runtime adapter", () => {
  let scratch: ReturnType<typeof scratchHc>;
  let box: BoxRuntime;

  beforeAll(async () => {
    const path = (hc as { path: string }).path;
    scratch = scratchHc(path);
    box = await connectBox("local", { kind: "local", command: path, env: scratch.env });
  });
  afterAll(() => {
    box?.close();
    scratch?.stop();
  });

  test("runs a shell and finds it by its box-qualified address and by name", async () => {
    const t = await box.run({ name: "first", size: { cols: 80, rows: 24 } });
    expect(t.address).toMatch(/^local\/t\d+$/);
    expect(t.state).toBe("live");
    expect(await box.get(t.address)).toMatchObject({ address: t.address, name: "first" });
    expect(await box.get("first")).toMatchObject({ address: t.address });
    expect(await box.get("nope")).toBeNull();
  });

  test("attach paints the current screen first, then carries input and output", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watch(t.address);
    a.attachment.input("echo one-$((40+2))\r");
    await a.waitFor(/one-42/);
    await a.attachment.detach();
    expect((await a.ended).reason).toBe("detached");

    const again = await watch(t.address);
    await again.waitFor(/one-42/); // nothing typed: the first paint restored the screen
  });

  test("attach with history paints the scrolled-off lines before the screen; without it, only the screen", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 10 } });
    const a = await watch(t.address, { size: { cols: 80, rows: 10 } });
    a.attachment.input("for i in $(seq 1 60); do echo row-$i; done; echo end-$((40+2))\r");
    await a.waitFor(/end-42/);
    await a.attachment.detach();

    const plain = await watch(t.address, { size: { cols: 80, rows: 10 } });
    await plain.waitFor(/end-42/);
    expect(plain.text()).not.toMatch(/row-5\r?\n/);
    await plain.attachment.detach();

    const full = await watch(t.address, { size: { cols: 80, rows: 10 }, history: 1000 });
    await full.waitFor(/end-42/);
    expect(full.text()).toMatch(/row-1\r?\n/);
    expect(full.text()).toMatch(/row-5\r?\n/);
    // History comes first, in order.
    expect(full.text().indexOf("row-5\r")).toBeLessThan(full.text().indexOf("row-55\r"));
  });

  test("resize sets the program's terminal size", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watch(t.address);
    a.attachment.resize({ cols: 101, rows: 33 });
    await expect.poll(async () => (await box.get(t.address))?.size).toEqual({ cols: 101, rows: 33 });
    a.attachment.input("stty size\r");
    await a.waitFor(/33 101/);
  });

  test("output stops at 256 KiB unacknowledged and resumes once consumed", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watch(t.address, { autoConsume: false });
    a.attachment.consumed(a.received()); // the first paint
    const mark = a.received();
    // About 1 MiB of output, then a marker.
    a.attachment.input("yes 0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz | head -c 1048576; echo; echo done-$((1+1))\r");
    await new Promise((r) => setTimeout(r, 1500));
    const held = a.received() - mark;
    expect(held).toBeGreaterThan(200 * 1024);
    expect(held).toBeLessThanOrEqual(256 * 1024 + 4096);
    expect(a.text()).not.toMatch(/done-2/);
    a.autoConsume(); // acknowledge everything so far and from now on
    await a.waitFor(/done-2/);
  });

  async function watch(address: string, opts: { autoConsume?: boolean; size?: Size; history?: number } = {}) {
    let auto = opts.autoConsume ?? true;
    let bytes = 0;
    let acked = 0;
    let text = "";
    const dec = new TextDecoder();
    const waiters: (() => void)[] = [];
    let attachment!: Attachment;
    let ended!: (e: Ended) => void;
    const endedP = new Promise<Ended>((r) => (ended = r));
    const ack = () => {
      if (attachment && bytes > acked) {
        attachment.consumed(bytes - acked);
        acked = bytes;
      }
    };
    attachment = await box.attach(address, opts.size ?? { cols: 80, rows: 24 }, {
      onData(b) {
        bytes += b.byteLength;
        text = (text + dec.decode(b, { stream: true })).slice(-64 * 1024);
        if (auto) ack();
        for (const w of waiters.splice(0)) w();
      },
      onEnd: (e) => ended(e),
    }, opts.history === undefined ? undefined : { history: opts.history });
    if (auto) ack();
    return {
      attachment,
      ended: endedP,
      received: () => bytes,
      text: () => text,
      autoConsume() {
        auto = true;
        ack();
      },
      async waitFor(re: RegExp, ms = 10_000) {
        const until = Date.now() + ms;
        while (!re.test(text)) {
          if (Date.now() > until) throw new Error(`no ${re} in output: ${JSON.stringify(text.slice(-500))}`);
          await new Promise<void>((r) => {
            waiters.push(r);
            setTimeout(r, 200);
          });
        }
      },
    };
  }
});
