// The runtime adapter against a real hc at the pinned version.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import { putLimit } from "../src/runtime/hc/runtime";
import type { BoxEvent, BoxRuntime, Ended, Size, TerminalInfo, TerminalLink } from "../src/runtime/runtime";
import { MAX_PUT_BYTES, TooLarge } from "../src/runtime/runtime";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping hc adapter tests: ${hc.missing}`);

describe("putLimit", () => {
  test("reads the limit from hc's refusal, its MB being MiB", () => {
    expect(putLimit("at most 8 MB per put")).toBe(MAX_PUT_BYTES);
    expect(putLimit("at most 4 MiB per put")).toBe(4 * 1024 * 1024);
    expect(putLimit("data: at most 512 KB")).toBe(512 * 1024);
    expect(putLimit("At most 1000 bytes per put")).toBe(1000);
  });

  test("none when the message names no limit", () => {
    expect(putLimit("at most one file per put")).toBeNull();
    expect(putLimit("bad name")).toBeNull();
  });
});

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

  test("run's env reaches the program, on top of the core's environment; it isn't in the terminal's argv", async () => {
    const t = await box.run({ argv: ["sh", "-c", 'echo "x=$SHOJI_PROBE home=$HOME"; exec sleep 60'], env: { SHOJI_PROBE: "it's set" }, size: { cols: 80, rows: 24 } });
    await expect.poll(() => box.read(t.address)).toContain(`x=it's set home=${scratch.dir}`);
    expect(JSON.stringify(t.argv)).not.toContain("it's set");
    await box.kill(t.address);
  });

  test("the box's home, and a file there read back; a missing file is null", async () => {
    expect(await box.home()).toBe(scratch.dir);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(`${scratch.dir}/cfg`, { recursive: true });
    writeFileSync(`${scratch.dir}/cfg/x.json`, '{"a": 1}\n');
    expect(await box.readFile(`${scratch.dir}/cfg/x.json`)).toBe('{"a": 1}\n');
    expect(await box.readFile(`${scratch.dir}/cfg/none.json`)).toBeNull();
  });

  test("exec through the login shell, with env on top of the core's: a program only the rc's PATH has, and the variable", async () => {
    const { chmodSync, mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(`${scratch.dir}/rcbin`, { recursive: true });
    writeFileSync(`${scratch.dir}/rcbin/shoji-rc-probe`, '#!/bin/sh\necho "probe $1 cfg=[$SHOJI_PROBE_CFG]"\n');
    chmodSync(`${scratch.dir}/rcbin/shoji-rc-probe`, 0o755);
    writeFileSync(`${scratch.dir}/.bashrc`, `export PATH="${scratch.dir}/rcbin:$PATH"\n`);
    const plain = await box.exec(["shoji-rc-probe", "x"]).catch((e: Error) => ({ code: -1, stdout: e.message }));
    expect(plain.stdout).not.toContain("probe x");
    const r = await box.exec(["shoji-rc-probe", "it's"], { loginShell: true, env: { SHOJI_PROBE_CFG: "/a b" }, timeoutS: 20 });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("probe it's cfg=[/a b]");
  });

  test("findPrograms: the programs the box's login shell finds", async () => {
    expect(await box.findPrograms(["sh", "shoji-no-such-agent"])).toEqual(["sh"]);
  });

  test("a program's own status report (OSC 7501) comes through get, the watch snapshot and status events", async () => {
    const events: BoxEvent[] = [];
    const snaps: TerminalInfo[][] = [];
    const stop = box.watch({ onSnapshot: (ts) => snaps.push(ts), onEvent: (e) => events.push(e) });
    await expect.poll(() => snaps.length).toBe(1);
    const msg = Buffer.from("approve Bash: ls").toString("base64");
    // Reports go out one per line typed, so the test decides when each one happens.
    const t = await box.run({ argv: ["sh", "-c", `stty -echo; printf '\\033]7501;state=working:app=claude-code\\033\\\\'; while read -r l; do printf "$l"; done`] });
    const mine = () => events.filter((e) => e.type === "status" && e.address === t.address);
    await expect.poll(mine).toEqual([{ type: "status", address: t.address, status: { state: "working", app: "claude-code", kind: null, message: null } }]);
    expect((await box.get(t.address))?.status).toEqual({ state: "working", app: "claude-code", kind: null, message: null });

    const a = await watch(t.address);
    a.terminalLink.input(`\\033]7501;state=blocked:kind=permission:app=claude-code:msg=${msg}\\033\\\\\r`);
    await expect.poll(() => mine().length).toBe(2);
    expect(mine()[1]).toMatchObject({ status: { state: "blocked", kind: "permission", message: "approve Bash: ls" } });
    a.terminalLink.input("\\033]7501;state=clear\\033\\\\\r");
    await expect.poll(() => mine().length).toBe(3);
    expect(mine()[2]).toMatchObject({ status: null });
    stop();

    // A fresh snapshot carries the status too (as after a reconnect or `missed`).
    a.terminalLink.input("\\033]7501;state=done:app=claude-code\\033\\\\\r");
    await expect.poll(async () => (await box.get(t.address))?.status?.state).toBe("done");
    const fresh: TerminalInfo[][] = [];
    const stop2 = box.watch({ onSnapshot: (ts) => fresh.push(ts), onEvent: () => {} });
    await expect.poll(() => fresh.length).toBe(1);
    expect(fresh[0]!.find((x) => x.address === t.address)?.status).toEqual({ state: "done", app: "claude-code", kind: null, message: null });
    stop2();
    // A program that never reported has no status.
    expect((await box.run({ argv: ["sleep", "30"] })).status).toBeNull();
  });

  test("a terminal started with `hc run` from inside another has it as parent: in run, get, created events and snapshots", async () => {
    const path = (hc as { path: string }).path;
    const events: BoxEvent[] = [];
    const stop = box.watch({ onSnapshot: () => {}, onEvent: (e) => events.push(e) });
    // The parent runs hc's own CLI, as an agent would; it inherits HC_TERMINAL_ID and the scratch core's env.
    const parent = await box.run({ argv: ["sh", "-c", `'${path}' run --bg -- sleep 300; '${path}' run --bg --no-parent -- sleep 301; exec sleep 600`] });
    expect(parent).toMatchObject({ parent: null, argv: ["sh", "-c", expect.any(String)] });
    const created = () => events.flatMap((e) => (e.type === "created" && e.terminal.address !== parent.address ? [e.terminal] : []));
    await expect.poll(() => created().length).toBe(2);
    const [child, orphan] = created();
    expect(child).toMatchObject({ parent: parent.address, argv: ["sleep", "300"] });
    expect(orphan).toMatchObject({ parent: null, argv: ["sleep", "301"] });
    expect(await box.get(child!.address)).toMatchObject({ parent: parent.address });
    stop();
    const snaps: TerminalInfo[][] = [];
    const stop2 = box.watch({ onSnapshot: (ts) => snaps.push(ts), onEvent: () => {} });
    await expect.poll(() => snaps.length).toBe(1);
    expect(snaps[0]!.find((x) => x.address === child!.address)).toMatchObject({ parent: parent.address });
    stop2();
    await box.kill(parent.address);
  });

  test("a terminal's labels: given to run, set from inside it, and kept once it has finished", async () => {
    const path = (hc as { path: string }).path;
    expect((await box.run({ argv: ["true"] })).labels).toEqual({});
    const t = await box.run({ argv: ["sh", "-c", `read -r _; '${path}' label $HC_TERMINAL_ID b=two=2; exit 3`], labels: { a: "1", b: "x:y z" } });
    expect(t.labels).toEqual({ a: "1", b: "x:y z" });
    expect((await box.get(t.address))?.labels).toEqual({ a: "1", b: "x:y z" });
    const line = await box.attach(t.address, { cols: 80, rows: 24 }, { onData() {}, onEnd() {} });
    line.input("\r");
    await expect.poll(async () => (await box.get(t.address))?.state).toBe("finished");
    expect(await box.get(t.address)).toMatchObject({ exitCode: 3, labels: { a: "1", b: "two=2" } });
    const snaps: TerminalInfo[][] = [];
    const stop = box.watch({ onSnapshot: (ts) => snaps.push(ts), onEvent: () => {} });
    await expect.poll(() => snaps.length).toBe(1);
    expect(snaps[0]!.find((x) => x.address === t.address)?.labels).toEqual({ a: "1", b: "two=2" });
    stop();
  });

  test("attach paints the current screen first, then carries input and output", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watch(t.address);
    a.terminalLink.input("echo one-$((40+2))\r");
    await a.waitFor(/one-42/);
    await a.terminalLink.detach();
    expect((await a.ended).reason).toBe("detached");

    const again = await watch(t.address);
    await again.waitFor(/one-42/); // nothing typed: the first paint restored the screen
  });

  test("attach with history paints the scrolled-off lines before the screen; without it, only the screen", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 10 } });
    const a = await watch(t.address, { size: { cols: 80, rows: 10 } });
    a.terminalLink.input("for i in $(seq 1 60); do echo row-$i; done; echo end-$((40+2))\r");
    await a.waitFor(/end-42/);
    await a.terminalLink.detach();

    const plain = await watch(t.address, { size: { cols: 80, rows: 10 } });
    await plain.waitFor(/end-42/);
    expect(plain.text()).not.toMatch(/row-5\r?\n/);
    await plain.terminalLink.detach();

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
    a.terminalLink.resize({ cols: 101, rows: 33 });
    await expect.poll(async () => (await box.get(t.address))?.size).toEqual({ cols: 101, rows: 33 });
    a.terminalLink.input("stty size\r");
    await a.waitFor(/33 101/);
  });

  test("put lands a file beside a terminal and says where; the same name again gets a path of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    const first = await box.put(t.address, "shot.png", bytes);
    expect(first.path).toMatch(/\/shot[^/]*\.png$/);
    expect(new Uint8Array(readFileSync(first.path))).toEqual(bytes);
    const second = await box.put(t.address, "shot.png", new Uint8Array([7]));
    expect(second.path).not.toBe(first.path);
    expect(second.path).toMatch(/\.png$/);
    expect(new Uint8Array(readFileSync(first.path))).toEqual(bytes);
    await box.kill(t.address);
  });

  test("put of more than 8 MB rejects as TooLarge; exactly 8 MB lands", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const err = await box.put(t.address, "big.bin", new Uint8Array(MAX_PUT_BYTES + 1)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TooLarge);
    expect(err).toMatchObject({ name: "TooLarge", size: MAX_PUT_BYTES + 1, limit: MAX_PUT_BYTES });
    expect((await box.put(t.address, "edge.bin", new Uint8Array(MAX_PUT_BYTES))).path).toMatch(/edge\.bin$/);
    await box.kill(t.address);
  });

  test("output stops at 256 KiB unacknowledged and resumes once consumed", async () => {
    const t = await box.run({ argv: ["sh"], size: { cols: 80, rows: 24 } });
    const a = await watch(t.address, { autoConsume: false });
    a.terminalLink.consumed(a.received()); // the first paint
    const mark = a.received();
    // About 1 MiB of output, then a marker.
    a.terminalLink.input("yes 0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz | head -c 1048576; echo; echo done-$((1+1))\r");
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
    let terminalLink!: TerminalLink;
    let ended!: (e: Ended) => void;
    const endedP = new Promise<Ended>((r) => (ended = r));
    const ack = () => {
      if (terminalLink && bytes > acked) {
        terminalLink.consumed(bytes - acked);
        acked = bytes;
      }
    };
    terminalLink = await box.attach(address, opts.size ?? { cols: 80, rows: 24 }, {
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
      terminalLink,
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
