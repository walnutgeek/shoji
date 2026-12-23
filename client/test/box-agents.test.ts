// A box's agent entries (ticket 27) against a real hc at the pinned version: `box.json` read from
// the box's home through the adapter, followed as it changes, detection when there is none, and
// spaces started from a named entry with its env. Agents are stand-ins, never a real claude or pi.
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { BoxRuntime } from "../src/runtime/runtime";
import { DOC_NAME, parseDoc } from "../src/space/doc";
import { BoxAgents } from "../src/space/box-agents";
import { BoxSpaces } from "../src/space/spaces";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping box agents tests: ${hc.missing}`);

describe.skipIf("missing" in hc)("a box's agent entries", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let rt: BoxRuntime;
  let project: string;
  const open: { close(): void }[] = [];
  const file = () => join(scratch.dir, ".config", "shoji", "box.json");
  const write = (v: unknown) => writeFileSync(file(), typeof v === "string" ? v : JSON.stringify(v));

  beforeAll(async () => {
    scratch = scratchHc(path);
    mkdirSync(join(scratch.dir, ".config", "shoji"), { recursive: true });
    // Stand-ins named like the real agents, on the core's PATH only through the login shell's .bashrc.
    mkdirSync(join(scratch.dir, "bin"));
    for (const name of ["claude", "fake-agent"]) {
      writeFileSync(join(scratch.dir, "bin", name), `#!/bin/sh\necho "${name}-says dir=$CLAUDE_CONFIG_DIR args=$*"\nexec sleep 600\n`);
      chmodSync(join(scratch.dir, "bin", name), 0o755);
    }
    writeFileSync(join(scratch.dir, ".bashrc"), `export PATH="$HOME/bin:$PATH"\n`);
    scratch.env.PATH = "/usr/bin:/bin";
    scratch.env.SHELL = "/bin/bash";
    delete scratch.env.CLAUDE_CONFIG_DIR;
    mkdirSync(join(scratch.dir, "proj"));
    project = realpathSync(join(scratch.dir, "proj"));
    rt = await connectBox("local", { kind: "local", command: path, env: scratch.env });
  });
  afterEach(async () => {
    for (const c of open.splice(0).reverse()) c.close();
    rmSync(file(), { force: true });
  });
  afterAll(() => {
    rt?.close();
    scratch?.stop();
  });

  function agents(opts: Parameters<typeof BoxAgents.open>[1] = {}): BoxAgents {
    const a = BoxAgents.open(rt, { pollMs: 100, ...opts });
    open.push(a);
    return a;
  }

  test("no file: the kinds the login shell finds (here claude, not pi), and no problem", async () => {
    const a = agents();
    await a.ready;
    expect(a.choices()).toEqual([{ name: "claude", kind: "claude", note: null, account: null }]);
    expect(a.problem()).toBeNull();
  });

  test("the file's entries, then its changes, followed by polling; a bad file is named and detection takes over", async () => {
    write({ agents: [{ name: "claude", kind: "claude" }, { name: "ultra", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" }, note: "renews 12 Dec" }] });
    const a = agents();
    await a.ready;
    expect(a.choices()).toEqual([
      { name: "claude", kind: "claude", note: null, account: null },
      { name: "ultra", kind: "claude", note: "renews 12 Dec", account: null },
    ]);
    let changes = 0;
    a.onChange(() => changes++);
    write({ agents: [{ name: "aider", kind: "other", command: ["fake-agent"] }] });
    await expect.poll(() => a.choices()!.map((c) => c.name), { timeout: 5_000 }).toEqual(["aider"]);
    expect(changes).toBe(1);
    write('{"agents": [');
    await expect.poll(() => a.problem(), { timeout: 5_000 }).toMatch(/^box\.json is not valid JSON/);
    expect(a.choices()!.map((c) => c.name)).toEqual(["claude"]);
    rmSync(file());
    await expect.poll(() => a.problem(), { timeout: 5_000 }).toBeNull();
  });

  test("with detection off (SHOJI_AGENTS), both kinds are offered, with the programs given", async () => {
    const a = agents({ detect: false, programs: { claude: ["fake-agent", "c"], pi: ["fake-agent", "p"] } });
    await a.ready;
    expect(a.choices()!.map((c) => c.name)).toEqual(["claude", "pi"]);
    expect(await a.start("pi")).toEqual({ argv: ["fake-agent", "p"], env: {} });
    expect(await a.start("nope")).toBeNull();
    expect([a.entryKind("pi"), a.entryKind("nope")]).toEqual(["pi", null]);
  });

  test("a space of a named entry starts its command with its env (~ expanded), through the login shell; the doc remembers the name", async () => {
    write({ agents: [{ name: "claude", kind: "claude" }, { name: "ultra", kind: "claude", env: { CLAUDE_CONFIG_DIR: "~/.claude-ultra" } }] });
    const a = agents();
    const spaces = await BoxSpaces.open(rt, { entries: a, viewer: false });
    open.push(spaces);
    const s = await spaces.createSpace({ dir: project, agent: "ultra", size: { cols: 100, rows: 30 } });
    expect(s.agent).toBe("ultra");
    const agent = s.tiles[0]!;
    expect(agent.type).toBe("agent");
    await expect.poll(() => rt.read(agent.address!), { timeout: 10_000 }).toContain(`claude-says dir=${scratch.dir}/.claude-ultra args=`);
    const stored = parseDoc((await rt.getDoc(DOC_NAME)).value);
    expect(stored.spaces.find((x) => x.id === s.id)?.agent).toBe("ultra");
    expect(stored.schema).toBe(2);
    // A new agent tile in the space is the same entry; the picker's choice another one, without its env.
    const again = await spaces.addAgent(s.id, { size: { cols: 100, rows: 30 } });
    await expect.poll(() => rt.read(again.address!), { timeout: 10_000 }).toContain(`claude-says dir=${scratch.dir}/.claude-ultra`);
    const plain = await spaces.addAgent(s.id, { agent: "claude", size: { cols: 100, rows: 30 } });
    await expect.poll(() => rt.read(plain.address!), { timeout: 10_000 }).toContain("claude-says dir= args=");
    // The tile of another entry remembers which (for its usage badge, ticket 28); one of the space's own needs not.
    expect(plain.entry).toBe("claude");
    expect(again.entry).toBeUndefined();
    const tiles = parseDoc((await rt.getDoc(DOC_NAME)).value).spaces.find((x) => x.id === s.id)!.tiles;
    expect(tiles.find((t) => t.id === plain.id)).toMatchObject({ type: "agent", entry: "claude" });
    expect(tiles.find((t) => t.id === again.id)).not.toHaveProperty("entry");
    // A shell tile gets no entry's env.
    const shell = await spaces.addShell(s.id, { size: { cols: 100, rows: 30 } });
    await new Promise((r) => setTimeout(r, 500));
    const attach = await rt.attach(shell.address!, { cols: 100, rows: 30 }, { onData: () => {}, onEnd: () => {} });
    attach.input('echo "shell-dir=[$CLAUDE_CONFIG_DIR]"\r');
    await expect.poll(() => rt.read(shell.address!), { timeout: 10_000 }).toContain("shell-dir=[]");
    await attach.detach();

    // The entry is removed from the file: the space stays, and a new agent tile says why it can't start.
    write({ agents: [{ name: "claude", kind: "claude" }] });
    await expect.poll(() => a.choices()!.map((c) => c.name), { timeout: 5_000 }).toEqual(["claude"]);
    expect(spaces.spaces().some((x) => x.id === s.id)).toBe(true);
    await expect(spaces.addAgent(s.id)).rejects.toThrow("unknown agent ultra");
    await expect(spaces.createSpace({ dir: project, agent: "ultra" })).rejects.toThrow("unknown agent ultra");
    await spaces.removeSpace(s.id);
  });

  test("a terminal placed by hand is an agent tile when it runs any of the box's entries: an other kind, a wrapper; else a shell tile", async () => {
    write({
      agents: [
        { name: "aider", kind: "other", command: ["fake-agent", "--no-auto-commits"] },
        { name: "wrapped", kind: "claude", command: ["sh", "-c", "exec sleep 601"] },
      ],
    });
    const a = agents();
    await a.ready;
    const spaces = await BoxSpaces.open(rt, { entries: a, viewer: false, settleMs: 0 });
    open.push(spaces);
    const s = await spaces.createSpace({ dir: project, agent: "shell" });
    const started = async (argv: string[]) => (await rt.run({ argv, cwd: project, loginShell: true })).address;
    const aider = await started(["fake-agent", "--no-auto-commits", "x.py"]);
    const wrapped = await started(["sh", "-c", "exec sleep 601"]);
    const plain = await started(["sleep", "600"]);
    await expect.poll(() => spaces.unplaced().length, { timeout: 5_000 }).toBe(3);
    const types = [];
    for (const t of [aider, wrapped, plain]) types.push((await spaces.placeTerminal(t, s.id)).type);
    expect(types).toEqual(["agent", "agent", "shell"]);
    await spaces.removeSpace(s.id);
  });
});
