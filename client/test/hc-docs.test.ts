// The adapter's docs, end-of-terminal and box-command calls, against a real hc at the pinned version.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import { DocConflict, type BoxRuntime } from "../src/runtime/runtime";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping hc doc tests: ${hc.missing}`);

describe.skipIf("missing" in hc)("hc runtime adapter: docs and terminal ends", () => {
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

  test("a doc never written reads as null at version 0, and a write moves its version on", async () => {
    expect(await box.getDoc("fresh")).toEqual({ value: null, version: 0 });
    const v = await box.setDoc("fresh", { spaces: [1] }, 0);
    expect(v).toBe(1);
    expect(await box.getDoc("fresh")).toEqual({ value: { spaces: [1] }, version: 1 });
  });

  test("a write at a stale version fails with DocConflict and changes nothing", async () => {
    await box.setDoc("stale", "first", 0);
    const err = await box.setDoc("stale", "second", 0).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DocConflict);
    expect(await box.getDoc("stale")).toEqual({ value: "first", version: 1 });
  });

  test("terminal info carries the shell's pid, what runs in the foreground, and the exit status", async () => {
    const t = await box.run({ argv: ["sh", "-c", "exit 3"] });
    await expect.poll(async () => (await box.get(t.address))?.state).toBe("finished");
    expect(await box.get(t.address)).toMatchObject({ state: "finished", exitCode: 3, reason: "exited", foreground: null });

    const sh = await box.run({ argv: ["sh"], cwd: "/" });
    await expect.poll(async () => (await box.get(sh.address))?.foreground?.pid).toBeTypeOf("number");
    const info = (await box.get(sh.address))!;
    // An idle shell is its own foreground. Its name is the OS's (`sh` is dash, bash or zsh by box).
    expect(info.foreground).toMatchObject({ pid: info.pid, name: expect.any(String) });
    expect(info.foreground!.name).not.toBe("");
  });

  test("kill ends a live terminal, read gives a finished one's last screen, and remove drops it", async () => {
    const t = await box.run({ argv: ["sh", "-c", "echo last-$((20+1)); sleep 30"] });
    await expect.poll(() => box.read(t.address)).toContain("last-21");
    const killed = await box.kill(t.address);
    expect(killed).toMatchObject({ address: t.address, state: "finished", reason: "killed" });
    expect(await box.read(t.address)).toContain("last-21");
    await box.remove(t.address);
    expect(await box.get(t.address)).toBeNull();
  });

  test("exec runs a program on the box and returns its exit code and output", async () => {
    expect(await box.exec(["sh", "-c", "pwd; echo err >&2; exit 4"], { cwd: "/" })).toEqual({ code: 4, stdout: "/\n", stderr: "err\n" });
  });
});
