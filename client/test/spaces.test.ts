// Spaces and tiles shared through the `shoji` doc, against a real hc at the pinned version.
// Agents are stand-in commands, never a real claude or pi.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { BoxRuntime, TerminalInfo } from "../src/runtime/runtime";
import { DOC_NAME, isNewerDoc, isTerminalTile, parseDoc } from "../src/space/doc";
import { kindOfArgv, type EntryKind } from "../src/space/agents";
import { BoxSpaces, type SpacesOptions, type TileView } from "../src/space/spaces";
import { findHc, scratchHc, shortTempDir } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping spaces tests: ${hc.missing}`);

/** Prints where it started, then waits like an agent would. */
const STAND_IN = ["sh", "-c", "echo agent-in-$(pwd); exec sleep 600"];
const agents: SpacesOptions["agents"] = { claude: STAND_IN, pi: STAND_IN };

describe.skipIf("missing" in hc)("spaces in the shoji doc", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let projects: string;
  const open: { close(): void }[] = [];

  beforeAll(() => {
    scratch = scratchHc(path);
    projects = realpathSync(shortTempDir("shoji-proj-"));
  });
  afterEach(async () => {
    for (const c of open.splice(0).reverse()) c.close();
    // Every test starts from an empty doc and no terminals (a live one left over would be unplaced).
    const rt = await client();
    const left = await new Promise<TerminalInfo[]>((resolve) => {
      const stop = rt.watch({ onSnapshot: (ts) => (stop(), resolve(ts)), onEvent: () => {} });
    });
    for (const t of left) {
      if (t.state === "live") await rt.kill(t.address).catch(() => {});
      await rt.remove(t.address).catch(() => {});
    }
    const { version } = await rt.getDoc(DOC_NAME);
    await rt.setDoc(DOC_NAME, null, version);
    rt.close();
    open.length = 0;
  });
  afterAll(() => {
    scratch?.stop();
    if (projects) rmSync(projects, { recursive: true, force: true });
  });

  async function client(): Promise<BoxRuntime> {
    const rt = await connectBox("local", { kind: "local", command: path, env: scratch.env });
    open.push(rt);
    return rt;
  }

  async function spaces(rt?: BoxRuntime, opts: SpacesOptions = {}): Promise<BoxSpaces> {
    // No viewer tile with each new space, unless a test asks: most count the agent's tiles.
    const s = await BoxSpaces.open(rt ?? (await client()), { agents, viewer: false, ...opts });
    open.push(s);
    return s;
  }

  function project(name: string, opts: { git?: boolean; sub?: string } = {}): string {
    const dir = join(projects, name);
    mkdirSync(join(dir, opts.sub ?? ""), { recursive: true });
    if (opts.git) execFileSync("git", ["init", "-q", dir], { env: { ...scratch.env, GIT_CONFIG_NOSYSTEM: "1" } });
    return join(dir, opts.sub ?? "");
  }

  test("creating a space starts its agent in the project directory as a pinned tile", async () => {
    const rt = await client();
    const box = await spaces(rt);
    const dir = project("alpha");
    const space = await box.createSpace({ dir, agent: "claude" });
    expect(space).toMatchObject({ dir, project: "alpha", agent: "claude" });
    expect(space.tiles).toEqual([expect.objectContaining({ type: "agent", pinned: true, order: 0, terminal: expect.stringMatching(/^t\d+$/) })]);
    const tile = space.tiles[0]!;
    expect(tile.address).toBe(`local/${tile.terminal}`);
    await expect.poll(() => rt.read(tile.address!)).toContain(`agent-in-${dir}`);
    // The tile's program follows the box: the stand-in's `exec sleep` may already show, or not yet.
    const withoutProgram = (s: typeof space) => ({ ...s, tiles: s.tiles.map(({ program: _, ...t }) => t) });
    expect(box.spaces().map(withoutProgram)).toEqual([withoutProgram(space)]);
  });

  test("the space's project is the gateway's: git top-level basename, slugified, else the directory's", async () => {
    const box = await spaces();
    const inRepo = project("My Repo", { git: true, sub: "src/deep" });
    expect((await box.createSpace({ dir: inRepo, agent: "pi" })).project).toBe("my-repo");
    expect((await box.createSpace({ dir: project("Plain_Dir"), agent: "pi" })).project).toBe("plain-dir");
    await expect(box.createSpace({ dir: join(projects, "nowhere"), agent: "pi" })).rejects.toThrow(/nowhere/);
  });

  test("directory completion lists the box's directories under what was typed, hidden ones only when asked", async () => {
    const box = await spaces();
    const root = project("complete");
    for (const d of ["alpha", "also here", "beta", ".hidden"]) mkdirSync(join(root, d));
    writeFileSync(join(root, "alpine.txt"), "a file, not a directory");
    expect(await box.completeDir(`${root}/al`)).toEqual([`${root}/alpha/`, `${root}/also here/`]);
    expect(await box.completeDir(`${root}/`)).toEqual([`${root}/alpha/`, `${root}/also here/`, `${root}/beta/`]);
    expect(await box.completeDir(`${root}/.h`)).toEqual([`${root}/.hidden/`]);
    expect(await box.completeDir(`${root}/zzz`)).toEqual([]);
    expect(await box.completeDir(join(projects, "nowhere", "x"))).toEqual([]);
  });

  test("directory completion expands ~ on the box and keeps it as typed", async () => {
    const box = await spaces();
    // The scratch core's HOME is the scratch dir.
    mkdirSync(join(scratch.dir, "home-project"), { recursive: true });
    expect(await box.completeDir("~/home-pr")).toEqual(["~/home-project/"]);
  });

  test("tiles round-trip through the shoji doc: id, type, terminal, order, pinned", async () => {
    const rt = await client();
    const box = await spaces(rt);
    const space = await box.createSpace({ dir: project("beta"), agent: "pi" });
    const shell = await box.addShell(space.id);
    const stored = parseDoc((await rt.getDoc(DOC_NAME)).value);
    expect(stored.spaces).toEqual([
      {
        id: space.id,
        dir: space.dir,
        project: "beta",
        agent: "pi",
        tiles: [
          { id: space.tiles[0]!.id, type: "agent", terminal: space.tiles[0]!.terminal, order: 0, pinned: true },
          { id: shell.id, type: "shell", terminal: shell.terminal, order: 1, pinned: false },
        ],
      },
    ]);
  });

  test("a shell tile added after the focused tile takes the id it is given and goes right after it", async () => {
    const box = await spaces();
    const space = await box.createSpace({ dir: project("after"), agent: "pi" });
    const last = await box.addShell(space.id);
    const agentId = space.tiles[0]!.id;
    const added = await box.addShell(space.id, { id: "mine-1", after: agentId });
    expect(added.id).toBe("mine-1");
    expect(box.spaces()[0]!.tiles.map((t) => t.id)).toEqual([agentId, "mine-1", last.id]);
  });

  test("a new agent tile runs the space's agent in its directory, unpinned, right after the tile it is given", async () => {
    const rt = await client();
    const box = await spaces(rt, { agents: { pi: ["sh", "-c", "echo second-agent-in-$(pwd); exec sleep 600"] } });
    const dir = project("agents");
    const space = await box.createSpace({ dir, agent: "pi" });
    const shell = await box.addShell(space.id);
    const agentId = space.tiles[0]!.id;
    const added = await box.addAgent(space.id, { id: "agent-2", after: agentId });
    expect(added).toMatchObject({ id: "agent-2", type: "agent", pinned: false, status: { state: "live" } });
    expect(box.spaces()[0]!.tiles.map((t) => t.id)).toEqual([agentId, "agent-2", shell.id]);
    await expect.poll(() => rt.read(added.address!)).toContain(`second-agent-in-${dir}`);
    // It closes like the space's own agent: it asks first.
    expect(await box.closeCheck("agent-2")).toMatchObject({ ask: true });
  });

  test("a shell space opens one pinned shell tile and no agent, then its viewer; the doc becomes schema 2", async () => {
    const rt = await client();
    const box = await spaces(rt, { viewer: true });
    const dir = project("shell-space");
    const space = await box.createSpace({ dir, agent: "shell" });
    expect(space).toMatchObject({ dir, agent: "shell" });
    expect(space.tiles.map((t) => [t.type, t.pinned])).toEqual([["shell", true], ["viewer", false]]);
    const shell = space.tiles[0]!;
    expect(shell.agentStatus).toBeNull();
    // The login shell, as for any shell tile: no program of an agent kind.
    expect(kindOfArgv((await rt.get(shell.address!))?.argv ?? null, [])).toBeNull();
    // A shell at its prompt closes without asking, as any shell tile.
    await expect.poll(async () => (await box.closeCheck(shell.id)).ask).toBe(false);
    const stored = (await rt.getDoc(DOC_NAME)).value as { schema: number };
    expect(stored.schema).toBe(2);
    // `a` there has no agent of its own to open: the picker gives one.
    await expect(box.addAgent(space.id)).rejects.toThrow(/no agent of its own/);
    // Removing the last shell space lets older clients write the doc again.
    await box.removeSpace(space.id);
    expect(((await rt.getDoc(DOC_NAME)).value as { schema: number }).schema).toBe(1);
  });

  test("a doc saved by a newer Shoji: this client says so, still shows its spaces, and writes nothing", async () => {
    const rt = await client();
    const box = await spaces(rt);
    expect(box.newerDoc()).toBe(false);
    let changes = 0;
    box.onChange(() => changes++);
    const { version } = await rt.getDoc(DOC_NAME);
    const future = { schema: 4, spaces: [{ id: "s9", dir: project("future"), project: "future", agent: "codex", tiles: [] }], unplaced: [], more: 1 };
    await rt.setDoc(DOC_NAME, future, version);
    await expect.poll(() => box.newerDoc()).toBe(true);
    expect(changes).toBeGreaterThan(0);
    expect(box.spaces().map((s) => [s.id, s.agent])).toEqual([["s9", "codex"]]);
    await expect(box.renameSpace("s9", "mine")).rejects.toThrow(/newer/);
    expect((await rt.getDoc(DOC_NAME)).value).toEqual(future);
  });

  test("a new agent tile of another kind than the space's: the kind it is given", async () => {
    const rt = await client();
    const box = await spaces(rt, { agents: { claude: STAND_IN, pi: ["sh", "-c", "echo pi-in-$(pwd); exec sleep 600"] } });
    const dir = project("other-kind");
    const space = await box.createSpace({ dir, agent: "claude" });
    const added = await box.addAgent(space.id, { agent: "pi", id: "pi-1" });
    expect(added).toMatchObject({ id: "pi-1", type: "agent", pinned: false });
    await expect.poll(() => rt.read(added.address!)).toContain(`pi-in-${dir}`);
    const shellSpace = await box.createSpace({ dir, agent: "shell" });
    const inShell = await box.addAgent(shellSpace.id, { agent: "pi" });
    await expect.poll(() => rt.read(inShell.address!)).toContain(`pi-in-${dir}`);
  });

  test("pinning and unpinning a tile is shared: another client sees the flag change", async () => {
    const a = await spaces();
    const b = await spaces();
    const space = await a.createSpace({ dir: project("pins"), agent: "claude" });
    const shell = await a.addShell(space.id);
    await a.setPinned(shell.id, true);
    expect(a.spaces()[0]!.tiles.find((t) => t.id === shell.id)!.pinned).toBe(true);
    await expect.poll(() => b.spaces()[0]?.tiles.find((t) => t.id === shell.id)?.pinned).toBe(true);
    await b.setPinned(space.tiles[0]!.id, false);
    await expect.poll(() => a.spaces()[0]?.tiles.map((t) => t.pinned)).toEqual([false, true]);
    await expect(a.setPinned("nope", true)).rejects.toThrow(/no tile/);
  });

  test("a second client on the box sees spaces and tiles change live", async () => {
    const a = await spaces();
    const b = await spaces();
    const space = await a.createSpace({ dir: project("gamma"), agent: "claude" });
    await expect.poll(() => b.spaces().map((s) => s.id)).toEqual([space.id]);
    const shell = await a.addShell(space.id);
    await expect.poll(() => b.spaces()[0]?.tiles.map((t) => t.id)).toEqual([space.tiles[0]!.id, shell.id]);
    await b.closeTile(shell.id);
    await expect.poll(() => a.spaces()[0]?.tiles.map((t) => t.id)).toEqual([space.tiles[0]!.id]);
  });

  test("a new space opens a viewer tile after its agent; viewer tiles are added, closed and removed with no terminal", async () => {
    const rt = await client();
    const box = await spaces(rt, { viewer: true });
    const other = await spaces();
    const space = await box.createSpace({ dir: project("viewer"), agent: "claude" });
    const [agent, viewer] = space.tiles;
    expect(space.tiles).toHaveLength(2);
    expect(viewer).toEqual({ id: expect.any(String), type: "viewer", terminal: null, order: 1, pinned: false, address: null, status: { state: "live" }, agentStatus: null, program: null, parent: null, agentEntry: null });
    // A viewer of its own, next to the shell: nothing runs on the box for it.
    const shell = await box.addShell(space.id, { after: agent!.id });
    const before = box.spaces()[0]!.tiles.length;
    const mine = await other.addViewer(space.id, { id: "v-2", after: shell.id });
    expect(mine).toMatchObject({ id: "v-2", type: "viewer", terminal: null });
    await expect.poll(() => box.spaces()[0]!.tiles.map((t) => t.id)).toEqual([agent!.id, shell.id, "v-2", viewer!.id]);
    expect(before).toBe(3);
    // Placing the box's terminals (every client, every change) keeps both viewers, once each.
    await new Promise((r) => setTimeout(r, 200));
    const stored = parseDoc((await rt.getDoc(DOC_NAME)).value).spaces[0]!.tiles;
    expect(stored.map((t) => [t.id, t.type])).toEqual([[agent!.id, "agent"], [shell.id, "shell"], ["v-2", "viewer"], [viewer!.id, "viewer"]]);
    expect(stored[2]).not.toHaveProperty("terminal");
    expect(box.unplaced()).toEqual([]);

    expect(await box.closeCheck("v-2")).toEqual({ ask: false });
    await box.closeTile("v-2");
    await expect.poll(() => other.spaces()[0]!.tiles.map((t) => t.id)).toEqual([agent!.id, shell.id, viewer!.id]);
    expect(await rt.get(shell.address!)).toMatchObject({ state: "live" });
    await expect(box.addViewer("nope")).rejects.toThrow(/no space/);

    await box.removeSpace(space.id);
    expect(box.spaces()).toEqual([]);
    expect(await rt.get(agent!.address!)).toBeNull();
  });

  test("a viewer reopened for a review (ticket 22) is added only while the space has none, so two clients reopen one", async () => {
    const a = await spaces();
    const b = await spaces();
    const space = await a.createSpace({ dir: project("reopen"), agent: "claude" });
    const agent = space.tiles[0]!;
    await expect.poll(() => b.spaces().map((s) => s.id)).toEqual([space.id]);
    const shell = await a.addShell(space.id, { after: agent.id });
    // Both clients show the space and hear the review at once.
    const [ra, rb] = await Promise.all([a.addViewer(space.id, { id: "va", after: agent.id, unlessOne: true }), b.addViewer(space.id, { id: "vb", after: agent.id, unlessOne: true })]);
    const viewers = a.spaces()[0]!.tiles.filter((t) => t.type === "viewer");
    expect(viewers).toHaveLength(1);
    expect([ra.id, rb.id]).toEqual([viewers[0]!.id, viewers[0]!.id]);
    await expect.poll(() => b.spaces()[0]!.tiles.map((t) => t.id)).toEqual([agent.id, viewers[0]!.id, shell.id]);
    // Without `unlessOne`, a viewer is added as before.
    await a.addViewer(space.id, { id: "vc" });
    expect(a.spaces()[0]!.tiles.filter((t) => t.type === "viewer")).toHaveLength(2);
    await a.removeSpace(space.id);
  });

  test("renaming a space is shared; removing one ends its terminals and drops it for every client", async () => {
    const rt = await client();
    const a = await spaces(rt);
    const b = await spaces();
    const keep = await a.createSpace({ dir: project("keep-me"), agent: "claude" });
    const gone = await a.createSpace({ dir: project("remove-me"), agent: "claude" });
    const shell = await a.addShell(gone.id);
    const sleeping = await rt.attach(shell.address!, { cols: 80, rows: 24 }, { onData() {}, onEnd() {} });
    sleeping.input("sleep 300\r");

    await b.renameSpace(keep.id, "Kept one");
    await expect.poll(() => a.spaces().find((s) => s.id === keep.id)?.name).toBe("Kept one");

    await b.removeSpace(gone.id);
    expect(b.spaces().map((s) => s.id)).toEqual([keep.id]);
    await expect.poll(() => a.spaces().map((s) => s.id)).toEqual([keep.id]);
    expect(await rt.get(gone.tiles[0]!.address!)).toBeNull();
    expect(await rt.get(shell.address!)).toBeNull();
    // The other space's terminals are untouched.
    expect(await rt.get(keep.tiles[0]!.address!)).toMatchObject({ state: "live" });
    await expect(b.removeSpace("nope")).rejects.toThrow(/no space/);
  });

  test("a write that loses a version race re-reads, reapplies its change and retries", async () => {
    const other = await spaces();
    const space = await other.createSpace({ dir: project("delta"), agent: "claude" });
    // This client's first write is made stale on purpose: just before it goes out, the other
    // client writes, so hc must refuse it with a conflict.
    const rt = await client();
    let conflicts = 0;
    let raced = false;
    const racing: BoxRuntime = Object.create(rt);
    racing.setDoc = async (name, value, version) => {
      if (!raced) {
        raced = true;
        await other.addShell(space.id);
      }
      try {
        return await rt.setDoc(name, value, version);
      } catch (e) {
        conflicts++;
        throw e;
      }
    };
    const box = await spaces(racing);
    await expect.poll(() => box.spaces().length).toBe(1);
    const mine = await box.addShell(space.id);
    expect(conflicts).toBe(1);
    const stored = parseDoc((await rt.getDoc(DOC_NAME)).value);
    expect(stored.spaces[0]!.tiles.map((t) => t.type)).toEqual(["agent", "shell", "shell"]);
    expect(stored.spaces[0]!.tiles.at(-1)).toMatchObject({ id: mine.id, order: 2 });
  });

  describe("columns (predictable layout ticket 02)", () => {
    const cell = { width: 10 };
    const storedSpace = async (rt: BoxRuntime) => parseDoc((await rt.getDoc(DOC_NAME)).value).spaces[0]!;

    test("a space reads as one column per tile until a client adopts its columns; that write makes the doc schema 3, which a schema 2 client refuses", async () => {
      const rt = await client();
      const box = await spaces(rt, { viewer: true });
      const space = await box.createSpace({ dir: project("cols"), agent: "claude" });
      const [agent, viewer] = space.tiles.map((t) => t.id);
      expect(space.columns.map((c) => c.tiles)).toEqual([[agent], [viewer]]);
      expect(space.sharedColumns).toBe(false);
      expect(await storedSpace(rt)).not.toHaveProperty("columns");
      expect(((await rt.getDoc(DOC_NAME)).value as { schema: number }).schema).toBe(1);

      await box.adoptColumns(space.id, [{ id: "c1", tiles: [agent!, viewer!], heights: [0.5, 0.5], min: null, max: null }]);
      expect(box.spaces()[0]).toMatchObject({ sharedColumns: true, columns: [{ id: "c1", tiles: [agent, viewer] }] });
      const stored = parseDoc((await rt.getDoc(DOC_NAME)).value);
      expect(stored.schema).toBe(3);
      expect(stored.spaces[0]!.columns!.map((c) => c.id)).toEqual(["c1"]);
      // A schema 2 client (ticket 21's rule) refuses to write it; this one doesn't.
      expect(isNewerDoc(stored, 2)).toBe(true);
      expect(box.newerDoc()).toBe(false);
      // A second adoption (another client's, later) changes nothing.
      await box.adoptColumns(space.id, [{ id: "other", tiles: [agent!], heights: [1], min: null, max: null }]);
      expect((await storedSpace(rt)).columns!.map((c) => c.id)).toEqual(["c1"]);
    });

    test("tiles move, columns move, heights and width limits are set, and every client sees it", async () => {
      const rt = await client();
      const box = await spaces(rt, { viewer: true });
      const other = await spaces();
      const space = await box.createSpace({ dir: project("cols-move"), agent: "claude" });
      const [agent, viewer] = space.tiles.map((t) => t.id);
      const shell = await box.addShell(space.id, { id: "sh", afterColumn: space.columns[0]!.id });
      const cols = () => box.spaces()[0]!.columns;
      // A tile for a given column: a column of its own right of it.
      expect(cols().map((c) => c.tiles)).toEqual([[agent], ["sh"], [viewer]]);

      await box.moveTile(shell.id, { kind: "stack", column: cols()[0]!.id, index: 1 });
      expect(cols().map((c) => c.tiles)).toEqual([[agent, "sh"], [viewer]]);
      const stack = cols()[0]!.id;
      await box.setHeights(space.id, stack, [0.7, 0.3]);
      await box.setWidthLimits(space.id, stack, { min: 100 });
      await box.moveColumn(space.id, stack, 2);
      expect(cols()).toEqual([expect.objectContaining({ tiles: [viewer] }), { id: stack, tiles: [agent, "sh"], heights: [0.7, 0.3], min: { value: 100, unit: "cells" }, max: null }]);
      expect(box.spaces()[0]!.tiles.map((t) => [t.id, t.order])).toEqual([[viewer, 0], [agent, 1], ["sh", 2]]);
      await expect.poll(() => other.spaces()[0]?.columns).toEqual(cols());

      await box.clearWidthLimits(space.id, stack);
      expect(cols()[1]).toMatchObject({ min: null, max: null });
      // Swapped: the stack's limits stay with the stack, converted when it loses its terminals.
      await box.setWidthLimits(space.id, stack, { max: 120 });
      await box.moveTile(viewer!, { kind: "stack", column: stack, index: 0 }, { cell });
      await box.closeTile(agent!, { cell });
      await box.closeTile("sh", { cell });
      expect(cols()).toEqual([{ id: stack, tiles: [viewer], heights: [1], min: null, max: { value: 1218, unit: "px" } }]);
      expect((await storedSpace(rt)).columns).toEqual(cols());
      await expect(box.moveColumn(space.id, "gone", 0)).rejects.toThrow(/no column gone/);
      await expect(box.moveTile("gone", { kind: "column", index: 0 })).rejects.toThrow(/no tile gone/);
    });

    test("two clients changing columns at once both land: a write that loses the race re-reads and retries", async () => {
      const a = await spaces();
      const b = await spaces();
      const space = await a.createSpace({ dir: project("cols-race"), agent: "claude" });
      const s1 = await a.addShell(space.id);
      const s2 = await a.addShell(space.id);
      await a.adoptColumns(space.id, a.spaces()[0]!.columns);
      await expect.poll(() => b.spaces()[0]?.sharedColumns).toBe(true);
      const [c0, , c2] = b.spaces()[0]!.columns.map((c) => c.id);
      await Promise.all([a.moveTile(s1.id, { kind: "stack", column: c0!, index: 1 }), b.setWidthLimits(space.id, c2!, { min: 90 })]);
      const rt = await client();
      const stored = (await storedSpace(rt)).columns!;
      expect(stored.map((c) => c.tiles)).toEqual([[space.tiles[0]!.id, s1.id], [s2.id]]);
      expect(stored[1]).toMatchObject({ id: c2, min: { value: 90, unit: "cells" } });
    });
  });

  test("two clients adding tiles at once lose none of them", async () => {
    const a = await spaces();
    const b = await spaces();
    const space = await a.createSpace({ dir: project("epsilon"), agent: "claude" });
    await expect.poll(() => b.spaces().length).toBe(1);
    const added = await Promise.all([...Array(4)].flatMap(() => [a.addShell(space.id), b.addShell(space.id)]));
    const rt = await client();
    const tiles = parseDoc((await rt.getDoc(DOC_NAME)).value).spaces[0]!.tiles;
    expect(tiles.map((t) => t.id).sort()).toEqual([space.tiles[0]!.id, ...added.map((t) => t.id)].sort());
    expect(new Set(tiles.map((t) => t.order)).size).toBe(tiles.length);
  });

  test("close asks first only while a program other than the shell runs, then ends the terminal", async () => {
    const rt = await client();
    const box = await spaces(rt);
    const space = await box.createSpace({ dir: project("zeta"), agent: "claude" });
    const shell = await box.addShell(space.id);
    await expect.poll(async () => (await rt.get(shell.address!))?.foreground?.name).toBeTruthy();
    expect(await box.closeCheck(shell.id)).toEqual({ ask: false });
    // The agent's login shell `exec`s it: until then its foreground is that shell.
    await expect.poll(() => box.closeCheck(space.tiles[0]!.id)).toEqual({ ask: true, program: "sleep" });

    const a = await rt.attach(shell.address!, { cols: 80, rows: 24 }, { onData() {}, onEnd() {} });
    a.input("sleep 300\r");
    await expect.poll(() => box.closeCheck(shell.id)).toEqual({ ask: true, program: "sleep" });
    // The tile names it too, kept current from the box's events (its label: `shell · sleep`).
    const program = () => box.spaces()[0]!.tiles.find((t) => t.id === shell.id)?.program;
    await expect.poll(program).toBe("sleep");
    a.input("\x03");
    await expect.poll(program).toBeNull();
    a.input("sleep 300\r");
    await expect.poll(program).toBe("sleep");

    await box.closeTile(shell.id);
    expect(await rt.get(shell.address!)).toBeNull();
    expect(box.spaces()[0]!.tiles.map((t) => t.id)).toEqual([space.tiles[0]!.id]);
  });

  test("a finished terminal stays as a tile with its exit status until closed, also after reopening", async () => {
    const rt = await client();
    const box = await spaces(rt, { agents: { claude: ["sh", "-c", "echo bye; exit 7"] } });
    const space = await box.createSpace({ dir: project("eta"), agent: "claude" });
    const id = space.tiles[0]!.id;
    await expect.poll(() => box.spaces()[0]!.tiles[0]!.status).toEqual({ state: "finished", reason: "exited", exitCode: 7 });

    const again = await spaces();
    expect(again.spaces()[0]!.tiles[0]).toMatchObject({ id, status: { state: "finished", exitCode: 7 } });
    expect(await again.closeCheck(id)).toEqual({ ask: false });
    await again.closeTile(id);
    expect(again.spaces()[0]!.tiles).toEqual([]);
    expect(await rt.get(space.tiles[0]!.address!)).toBeNull();
  });

  test("an agent added by hand from the unplaced list is the entry its argv says; one that could be two is not known, and never started again", async () => {
    const rt = await client();
    const standIn = { claude: ["sh", "-c", "exec sleep 601"], pi: ["sh", "-c", "exec sleep 602"] };
    const box = await spaces(rt, { settleMs: 50, agents: standIn });
    const same = await spaces(undefined, { settleMs: 50, agents: { claude: standIn.claude, pi: standIn.claude } });
    const space = await box.createSpace({ dir: project("by-hand"), agent: "claude" });
    const [own, other, unsure] = await Promise.all([standIn.claude, standIn.pi, standIn.claude].map((argv) => rt.run({ argv })));
    await expect.poll(() => same.unplaced().length).toBe(3);
    expect((await box.placeTerminal(own!.address, space.id)).agentEntry).toBe("claude");
    expect((await box.placeTerminal(other!.address, space.id)).agentEntry).toBe("pi");
    const tile = await same.placeTerminal(unsure!.address, space.id);
    expect(tile).toMatchObject({ type: "agent", agentEntry: null });
    await rt.kill(unsure!.address);
    await rt.remove(unsure!.address);
    await expect.poll(() => same.spaces()[0]!.tiles.find((t) => t.id === tile.id)?.status.state).toBe("missing");
    await expect(same.restartTile(tile.id)).rejects.toThrow(/isn't known/);
  });

  describe("starting a finished tile again", () => {
    /** Every terminal on the box now, by its box-relative address. */
    const onBox = (rt: BoxRuntime) =>
      new Promise<string[]>((resolve) => {
        const stop = rt.watch({ onSnapshot: (ts) => (queueMicrotask(() => stop()), resolve(ts.map((t) => t.address.split("/")[1]!).sort())), onEvent: () => {} });
      });
    /** Ends at once while the file is there; runs on without it. */
    const flagged = (flag: string) => ["sh", "-c", `echo ran-$SHOJI_WHO; [ -e '${flag}' ] && exit 3; exec sleep 600`];

    test("the tile keeps its id, place, width and pin for every client; the new terminal runs its entry there, the old one is removed", async () => {
      const rt = await client();
      const flag = join(projects, "again.flag");
      writeFileSync(flag, "");
      const entries: SpacesOptions["entries"] = {
        start: async (name) => (name === "ultra" || name === "plain" ? { argv: flagged(flag), env: { SHOJI_WHO: name } } : null),
        entryKind: () => "claude",
        kindOf: () => null,
        entryOf: () => null,
      };
      const a = await spaces(rt, { entries });
      const b = await spaces(undefined, { entries });
      const dir = project("again");
      const space = await a.createSpace({ dir, agent: "plain" });
      const other = await a.addAgent(space.id, { agent: "ultra" });
      await a.adoptColumns(space.id, [{ id: "c", tiles: [space.tiles[0]!.id, other.id], heights: [0.4, 0.6], min: { value: 90, unit: "cells" }, max: null }]);
      await a.setPinned(other.id, true);
      const at = (s: BoxSpaces, id: string) => s.spaces()[0]?.tiles.find((t) => t.id === id);
      await expect.poll(() => at(b, other.id)).toMatchObject({ status: { state: "finished", exitCode: 3 }, pinned: true });
      const before = a.spaces()[0]!;

      rmSync(flag);
      const again = await a.restartTile(other.id, { finished: other.terminal! });
      expect(again).toMatchObject({ id: other.id, type: "agent", pinned: true, order: 1, entry: "ultra", agentEntry: "ultra", status: { state: "live" } });
      expect(again.terminal).not.toBe(other.terminal);
      await expect.poll(() => at(b, other.id)).toMatchObject({ terminal: again.terminal, status: { state: "live" }, pinned: true });
      expect(a.spaces()[0]!.columns).toEqual(before.columns);
      expect(b.spaces()[0]!.columns).toEqual(before.columns);
      await expect.poll(() => rt.read(again.address!)).toContain("ran-ultra");
      expect(await onBox(rt)).toEqual([space.tiles[0]!.terminal, again.terminal].sort());
      expect(a.unplaced()).toEqual([]);
      // Asked again about the terminal that is gone (a second press): nothing more starts.
      expect((await b.restartTile(other.id, { finished: other.terminal! })).terminal).toBe(again.terminal);
      await expect(a.restartTile(other.id, {})).rejects.toThrow(/still running/);
      expect((await onBox(rt)).length).toBe(2);
    });

    test("a shell tile gets the box's shell in the space's directory, also when its terminal was killed or is gone from the box", async () => {
      const rt = await client();
      const box = await spaces(rt);
      const dir = project("shell-again");
      const space = await box.createSpace({ dir, agent: "shell" });
      const id = space.tiles[0]!.id;
      const status = () => box.spaces()[0]!.tiles[0]!.status;
      await rt.kill(space.tiles[0]!.address!);
      await expect.poll(status).toEqual({ state: "finished", reason: "killed", exitCode: null });
      const second = await box.restartTile(id);
      await rt.kill(second.address!);
      await rt.remove(second.address!);
      await expect.poll(status).toEqual({ state: "missing" });
      const third = await box.restartTile(id);
      expect(third).toMatchObject({ id, type: "shell", pinned: true, status: { state: "live" } });
      const line = await rt.attach(third.address!, { cols: 200, rows: 24 }, { onData() {}, onEnd() {} });
      line.input("pwd\r");
      await expect.poll(() => rt.read(third.address!), { timeout: 10_000 }).toMatch(new RegExp(`^${dir}$`, "m"));
      expect(await onBox(rt)).toEqual([third.terminal]);
    });

    test("resumes the session its own agent left on the finished terminal, else opens the agent's list; the new terminal has the id too", async () => {
      const rt = await client();
      // Stand-ins: each says how it was started, and ends.
      const say = (who: string) => ["sh", "-c", 'echo "$0:$*:"', who];
      const kinds: Record<string, EntryKind> = { claude: "claude", ultra: "claude", pi: "pi", aider: "other" };
      const box = await spaces(rt, {
        entries: { start: async (n) => (kinds[n] ? { argv: say(n), env: {} } : null), entryKind: (n) => kinds[n] ?? null, kindOf: () => null, entryOf: () => null },
      });
      const space = await box.createSpace({ dir: project("resume"), agent: "claude" });
      const first = space.tiles[0]!;
      const at = (id: string) => box.spaces()[0]!.tiles.find((t) => t.id === id)!;
      const ended = (id: string) => expect.poll(() => at(id).status.state).toBe("finished");
      const label = (id: string, value: string) => execFileSync((hc as { path: string }).path, ["label", at(id).terminal!, `shoji-session=${value}`], { env: scratch.env });
      const labelOf = async (id: string) => (await rt.get(at(id).address!))?.labels["shoji-session"];
      const resume = async (id: string) => {
        await ended(id);
        await box.restartTile(id, { resume: true });
        await ended(id);
        return (await rt.read(at(id).address!)).trim();
      };
      const others: Record<string, TileView> = {};
      for (const n of ["ultra", "pi", "aider"]) others[n] = await box.addAgent(space.id, { agent: n });

      // Two of claude's in one project: each its own. The stand-in reports nothing, so what carries over is the client's.
      label(first.id, "claude:id-1");
      label(others.ultra!.id, "claude:id-2");
      expect(await resume(first.id)).toBe("claude:--resume id-1:");
      expect(await resume(others.ultra!.id)).toBe("ultra:--resume id-2:");
      expect(await labelOf(first.id)).toBe("claude:id-1");
      expect(await resume(first.id)).toBe("claude:--resume id-1:");
      label(others.pi!.id, "pi:0199-a");
      expect(await resume(others.pi!.id)).toBe("pi:--session 0199-a:");

      // No id of its own: another kind's, one that isn't an id, none, or no terminal.
      label(others.pi!.id, "claude:id-1");
      expect(await resume(others.pi!.id)).toBe("pi:--resume:");
      expect(await labelOf(others.pi!.id)).toBeUndefined();
      label(first.id, "claude:--dangerously-skip-permissions");
      expect(await resume(first.id)).toBe("claude:--resume:");
      await box.restartTile(others.ultra!.id);
      expect(await resume(others.ultra!.id)).toBe("ultra:--resume:");
      await rt.remove(at(first.id).address!);
      await expect.poll(() => at(first.id).status.state).toBe("missing");
      await box.restartTile(first.id, { resume: true });
      await ended(first.id);
      expect(await rt.read(at(first.id).address!)).toContain("claude:--resume:");

      await ended(others.aider!.id);
      const { terminal } = at(others.aider!.id);
      await expect(box.restartTile(others.aider!.id, { resume: true })).rejects.toThrow("aider has no session to resume");
      expect(at(others.aider!.id).terminal).toBe(terminal);
    });

    test("two clients at once leave one new terminal, and both get it", async () => {
      const flag = join(projects, "race.flag");
      writeFileSync(flag, "");
      const [ra, rb] = [await client(), await client()];
      // Each client's write waits until both have started a terminal, so they really race.
      let started = 0;
      const racing = (rt: BoxRuntime): BoxRuntime => {
        const r: BoxRuntime = Object.create(rt);
        r.run = async (o) => {
          const t = await rt.run(o);
          started++;
          await expect.poll(() => started, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
          return t;
        };
        return r;
      };
      const agents = { claude: flagged(flag) };
      const setup = await spaces(undefined, { agents });
      const space = await setup.createSpace({ dir: project("race"), agent: "claude" });
      const id = space.tiles[0]!.id;
      const a = await spaces(racing(ra), { agents });
      const b = await spaces(racing(rb), { agents });
      for (const s of [a, b]) await expect.poll(() => s.spaces()[0]?.tiles[0]?.status.state).toBe("finished");
      rmSync(flag);
      const [ta, tb] = await Promise.all([a.restartTile(id), b.restartTile(id)]);
      expect(started).toBe(2);
      expect(ta.terminal).toBe(tb.terminal);
      expect(await onBox(ra)).toEqual([ta.terminal]);
      await new Promise((r) => setTimeout(r, 200));
      for (const s of [a, b, setup]) {
        expect(s.spaces()[0]!.tiles.map((t) => [t.id, t.terminal])).toEqual([[id, ta.terminal]]);
        expect(s.unplaced()).toEqual([]);
      }
    });

    test("a start that fails says why, and leaves the finished terminal and its screen: entry or program or directory gone, or a refused write", async () => {
      const rt = await client();
      const programs: Record<string, string[] | null> = { a: ["sh", "-c", "echo last-words; exit 1"] };
      const entries: SpacesOptions["entries"] = { start: async (n) => (programs[n] ? { argv: programs[n], env: {} } : null), entryKind: () => "claude", kindOf: () => null, entryOf: () => null };
      let refuse = false;
      const flaky: BoxRuntime = Object.create(rt);
      flaky.setDoc = (...args) => (refuse ? Promise.reject(new Error("disk full")) : rt.setDoc(...args));
      const box = await spaces(flaky, { entries });
      const dir = project("fails");
      const space = await box.createSpace({ dir, agent: "a" });
      const [tile] = space.tiles;
      await expect.poll(() => box.spaces()[0]!.tiles[0]!.status.state).toBe("finished");
      programs.a = null;
      await expect(box.restartTile(tile!.id)).rejects.toThrow("unknown agent a");
      programs.a = ["shoji-no-such-agent"];
      await expect(box.restartTile(tile!.id)).rejects.toThrow("shoji-no-such-agent isn't found on the box");
      programs.a = ["sleep", "600"];
      refuse = true;
      await expect(box.restartTile(tile!.id)).rejects.toThrow("disk full");
      refuse = false;
      rmSync(dir, { recursive: true });
      await expect(box.restartTile(tile!.id)).rejects.toThrow(`no directory ${dir} on the box`);
      expect(box.spaces()[0]!.tiles[0]).toMatchObject({ terminal: tile!.terminal, status: { state: "finished", exitCode: 1 } });
      expect(await rt.read(tile!.address!)).toContain("last-words");
      expect(await onBox(rt)).toEqual([tile!.terminal]);
    });

    /** `rt` with every `get` held back until `go()`, once `hold()` was called: an action that has begun but not landed. */
    const held = (rt: BoxRuntime) => {
      let go = () => {};
      let gate: Promise<void> = Promise.resolve();
      const slow: BoxRuntime = Object.create(rt);
      slow.get = async (t) => (await gate, rt.get(t));
      return { slow, hold: () => void (gate = new Promise((r) => (go = r))), go: () => go() };
    };

    test("a close that lands after another client started the tile again leaves the new terminal alone", async () => {
      const rt = await client();
      const a = await spaces(rt);
      const { slow, hold, go } = held(await client());
      const b = await spaces(slow);
      const space = await a.createSpace({ dir: project("late-close"), agent: "claude" });
      const { id, terminal, address } = space.tiles[0]!;
      await rt.kill(address!);
      await expect.poll(() => b.spaces()[0]?.tiles[0]?.status.state).toBe("finished");
      hold();
      const closing = b.closeTile(id, { terminal: terminal! });
      const again = await a.restartTile(id);
      go();
      await closing;
      // Asked once the doc says so too.
      await expect.poll(() => b.spaces()[0]!.tiles[0]?.terminal).toBe(again.terminal);
      await b.closeTile(id, { terminal: terminal! });
      expect(a.spaces()[0]!.tiles.map((t) => t.terminal)).toEqual([again.terminal]);
      expect(await rt.get(again.address!)).toMatchObject({ state: "live" });
    });

    test("a space removed while another client starts its tile again leaves nothing running", async () => {
      const rt = await client();
      const a = await spaces(rt);
      const { slow, hold, go } = held(await client());
      const b = await spaces(slow);
      const space = await a.createSpace({ dir: project("late-remove"), agent: "claude" });
      const { id, address } = space.tiles[0]!;
      await rt.kill(address!);
      await expect.poll(() => b.spaces()[0]?.tiles[0]?.status.state).toBe("finished");
      hold();
      const removing = b.removeSpace(space.id);
      await a.restartTile(id);
      go();
      await removing;
      await expect.poll(() => a.spaces()).toEqual([]);
      expect(await onBox(rt)).toEqual([]);
    });

    test("closed and started again at once: the first wins, and nothing else is left running", async () => {
      const rt = await client();
      const box = await spaces(rt, { agents: { claude: ["true"] } });
      const other = await spaces();
      const space = await box.createSpace({ dir: project("closed"), agent: "shell" });
      const { id, address } = space.tiles[0]!;
      await rt.kill(address!);
      await expect.poll(() => other.spaces()[0]?.tiles[0]?.status.state).toBe("finished");
      await Promise.allSettled([box.restartTile(id), other.closeTile(id)]);
      const left = parseDoc((await rt.getDoc(DOC_NAME)).value).spaces[0]!.tiles.filter(isTerminalTile).map((t) => t.terminal);
      expect(left).not.toContain(space.tiles[0]!.terminal);
      expect(await onBox(rt)).toEqual(left);
    });
  });

  test("a program that ends before the box answers `run` still shows as finished", async () => {
    // On a slow line, hc's created and finished events can beat run's reply: hold the reply back.
    const rt = await client();
    const slow: BoxRuntime = Object.create(rt);
    slow.run = async (opts) => {
      const t = await rt.run(opts);
      await new Promise((r) => setTimeout(r, 500));
      return t;
    };
    const box = await spaces(slow, { agents: { claude: ["sh", "-c", "exit 5"] } });
    const space = await box.createSpace({ dir: project("iota"), agent: "claude" });
    expect(space.tiles[0]!.status).toEqual({ state: "finished", reason: "exited", exitCode: 5 });
  });

  test("each tile carries its agent's own status report, live and for a client opened later; none once it ends", async () => {
    // A stand-in agent: says idle, then reports each state typed into it (one per line).
    const reporter = ["sh", "-c", `stty -echo; printf '\\033]7501;state=idle:app=claude-code\\033\\\\'; while read -r s; do [ "$s" = quit ] && exit 0; printf '\\033]7501;state=%s:app=claude-code\\033\\\\' "$s"; done`];
    const rt = await client();
    const box = await spaces(rt, { agents: { claude: reporter } });
    const space = await box.createSpace({ dir: project("kappa"), agent: "claude" });
    const shell = await box.addShell(space.id);
    const agent = () => box.spaces()[0]!.tiles[0]!;
    await expect.poll(() => agent().agentStatus).toEqual({ state: "idle", app: "claude-code", kind: null, message: null });
    expect(box.spaces()[0]!.tiles[1]).toMatchObject({ id: shell.id, agentStatus: null });

    let changes = 0;
    box.onChange(() => changes++);
    const a = await rt.attach(agent().address!, { cols: 80, rows: 24 }, { onData: () => {}, onEnd: () => {} });
    a.input("working\r");
    await expect.poll(() => agent().agentStatus?.state).toBe("working");
    expect(changes).toBeGreaterThan(0);
    a.input("blocked\r");
    await expect.poll(() => agent().agentStatus?.state).toBe("blocked");

    const later = await spaces();
    expect(later.spaces()[0]!.tiles[0]!.agentStatus?.state).toBe("blocked");
    a.input("quit\r");
    await expect.poll(() => agent().status.state).toBe("finished");
    await expect.poll(() => later.spaces()[0]!.tiles[0]!.agentStatus).toBeNull();
    expect(agent().agentStatus).toBeNull();
  });

  test("quitting a client ends no terminal, and the next one restores the space", async () => {
    const first = await client();
    const box = await spaces(first);
    const space = await box.createSpace({ dir: project("theta"), agent: "claude" });
    const shell = await box.addShell(space.id);
    box.close();
    first.close();

    const next = await spaces();
    expect(next.spaces()).toEqual([
      expect.objectContaining({
        id: space.id,
        tiles: [
          expect.objectContaining({ id: space.tiles[0]!.id, status: { state: "live" } }),
          expect.objectContaining({ id: shell.id, status: { state: "live" } }),
        ],
      }),
    ]);
  });

  describe("terminals agents start, and the unplaced list", () => {
    /** An agent stand-in that runs each line typed into it as a shell command (as an agent's tool would). */
    const RUNNER = ["sh", "-c", "stty -echo; echo runner-ready; while read -r cmd; do eval \"$cmd\"; done"];

    async function runner(name: string, opts: SpacesOptions = {}) {
      const rt = await client();
      const box = await spaces(rt, { agents: { claude: RUNNER }, ...opts });
      const space = await box.createSpace({ dir: project(name), agent: "claude" });
      const agent = space.tiles[0]!;
      await expect.poll(() => rt.read(agent.address!)).toContain("runner-ready");
      const line = await rt.attach(agent.address!, { cols: 120, rows: 30 }, { onData() {}, onEnd() {} });
      return { rt, box, space, agent, type: (cmd: string) => line.input(`${cmd}\r`) };
    }
    const tilesOf = (box: BoxSpaces, spaceId: string) => box.spaces().find((s) => s.id === spaceId)!.tiles;

    test("an `hc run` from an agent tile adds a tile right after it in its space, for every client", async () => {
      const { rt, box, space, agent, type } = await runner("sub-agents");
      const shell = await box.addShell(space.id);
      const other = await spaces();
      type(`'${path}' run --bg -- sh -c 'echo dev-server-up; exec sleep 600'`);
      await expect.poll(() => tilesOf(box, space.id).length).toBe(3);
      const [first, child, last] = tilesOf(box, space.id);
      expect([first!.id, last!.id]).toEqual([agent.id, shell.id]);
      expect(child).toMatchObject({ type: "shell", pinned: false, parent: agent.id, status: { state: "live" } });
      await expect.poll(() => rt.read(child!.address!)).toContain("dev-server-up");
      // Its program runs directly, not under a shell: closing it asks first.
      await expect.poll(() => box.closeCheck(child!.id), { timeout: 5000 }).toMatchObject({ ask: true });
      await expect.poll(() => tilesOf(other, space.id).map((t) => t.id)).toEqual([agent.id, child!.id, shell.id]);
      expect(tilesOf(other, space.id)[1]!.parent).toBe(agent.id);
      // A second child goes after the first: siblings keep their order. Only one tile each, though two clients placed it.
      type(`'${path}' run --bg -- sleep 601`);
      await expect.poll(() => tilesOf(box, space.id).length).toBe(4);
      await new Promise((r) => setTimeout(r, 300));
      const stored = parseDoc((await rt.getDoc(DOC_NAME)).value);
      expect(stored.spaces[0]!.tiles.map((t) => t.id)).toEqual([agent.id, child!.id, tilesOf(box, space.id)[2]!.id, shell.id]);
      expect(stored.unplaced).toEqual([]);
    });

    test("with columns stored, an `hc run` from an agent tile is a new column right of the agent's column", async () => {
      const { box, space, agent, type } = await runner("cols-child", { viewer: true });
      const viewer = space.tiles[1]!;
      await box.adoptColumns(space.id, [{ id: "stack", tiles: [agent.id, viewer.id], heights: [0.5, 0.5], min: null, max: null }]);
      type(`'${path}' run --bg -- sleep 602`);
      await expect.poll(() => tilesOf(box, space.id).length).toBe(3);
      const child = tilesOf(box, space.id).find((t) => t.id !== agent.id && t.id !== viewer.id)!;
      expect(box.spaces()[0]!.columns.map((c) => c.tiles)).toEqual([[agent.id, viewer.id], [child.id]]);
    });

    test("a pi started with `hc run` is an agent tile, and reports its status on its own tile", async () => {
      const { box, space, agent, type } = await runner("pi-child");
      // A stand-in pi (a script named pi): loads Shoji's pi extension and fires session_start, agent_start.
      const bin = join(projects, "pi-bin");
      mkdirSync(bin, { recursive: true });
      const standIn = join(bin, "stand-in.mjs");
      writeFileSync(
        standIn,
        `const h = {}; (await import(process.argv[2])).default({ on: (n, f) => (h[n] ??= []).push(f) });
for (const n of ["session_start", "agent_start"]) { for (const f of h[n] ?? []) await f({ type: n }, { mode: "tui" }); await new Promise((r) => setTimeout(r, 300)); }
setInterval(() => {}, 1 << 30);`,
      );
      const extension = pathToFileURL(join(import.meta.dirname, "..", "..", "src", "pi", "shoji-status.ts")).href;
      writeFileSync(join(bin, "pi"), `#!/bin/sh\nexec env SHOJI_HC='${path}' '${process.execPath}' '${standIn}' '${extension}'\n`);
      chmodSync(join(bin, "pi"), 0o755);
      type(`'${path}' run --bg -- '${join(bin, "pi")}'`);
      await expect.poll(() => tilesOf(box, space.id).length).toBe(2);
      const child = () => tilesOf(box, space.id)[1]!;
      expect(child()).toMatchObject({ type: "agent", pinned: false, parent: agent.id, agentEntry: null });
      expect(tilesOf(box, space.id).find((t) => t.id === agent.id)!.agentEntry).toBe(space.agent);
      await expect.poll(() => child().agentStatus?.state, { timeout: 10_000 }).toBe("working");
      expect(child().agentStatus?.app).toBe("pi");
      expect(tilesOf(box, space.id)[0]!.agentStatus).toBeNull();
    });

    test("a terminal with no parent in any space goes into the unplaced list; you add it to a space from there", async () => {
      const rt = await client();
      const box = await spaces(rt, { settleMs: 200 });
      const other = await spaces(undefined, { settleMs: 200 });
      const space = await box.createSpace({ dir: project("unplaced"), agent: "claude" });
      // Started from outside Shoji, with a child of its own.
      const outside = await rt.run({ argv: ["sh", "-c", `'${path}' run --bg -- sleep 602; exec sleep 600`] });
      const local = outside.address.split("/")[1]!;
      await expect.poll(() => box.unplaced().length).toBe(2);
      expect(box.unplaced()[0]).toMatchObject({ terminal: local, address: outside.address, status: { state: "live" } });
      expect(box.unplaced()[0]!.label).toMatch(/^sh -c .*exec sleep 600$/);
      await expect.poll(() => other.unplaced().map((u) => u.terminal)).toEqual(box.unplaced().map((u) => u.terminal));
      expect(parseDoc((await rt.getDoc(DOC_NAME)).value).unplaced).toEqual(box.unplaced().map((u) => u.terminal));
      expect(tilesOf(box, space.id)).toHaveLength(1);

      // Added by hand after the agent: its child follows it, next to it.
      const tile = await box.placeTerminal(local, space.id, { id: "placed", after: space.tiles[0]!.id });
      expect(tile).toMatchObject({ id: "placed", type: "shell", terminal: local, pinned: false });
      await expect.poll(() => tilesOf(box, space.id).map((t) => t.id).slice(0, 2)).toEqual([space.tiles[0]!.id, "placed"]);
      await expect.poll(() => tilesOf(box, space.id).length).toBe(3);
      expect(tilesOf(box, space.id)[2]!.parent).toBe("placed");
      await expect.poll(() => other.unplaced()).toEqual([]);
      expect(box.unplaced()).toEqual([]);
      await expect(other.placeTerminal(local, space.id)).rejects.toThrow(/already in a space/);

      // One that finishes leaves the list.
      const brief = await rt.run({ argv: ["sh", "-c", "read -r x"] });
      await expect.poll(() => box.unplaced().map((u) => u.address)).toEqual([brief.address]);
      await rt.kill(brief.address);
      await expect.poll(() => box.unplaced()).toEqual([]);
    });

    test("a tile a client is adding never shows up as unplaced meanwhile, for any client", async () => {
      // The adding client is slow between `run` and its doc write; the other sees the terminal start.
      const rt = await client();
      const slow: BoxRuntime = Object.create(rt);
      slow.run = async (opts) => {
        const t = await rt.run(opts);
        await new Promise((r) => setTimeout(r, 1000));
        return t;
      };
      const box = await spaces(slow);
      const other = await spaces();
      const space = await box.createSpace({ dir: project("never-unplaced"), agent: "claude" });
      const seen = new Set<string>();
      for (const c of [box, other]) c.onChange(() => c.unplaced().forEach((u) => seen.add(u.terminal)));
      const shell = await box.addShell(space.id);
      await expect.poll(() => tilesOf(other, space.id).map((t) => t.id)).toContain(shell.id);
      await new Promise((r) => setTimeout(r, 3500));
      expect(seen).toEqual(new Set());
    });

    test("Shoji's own gateway terminal is neither a tile nor unplaced", async () => {
      const rt = await client();
      const box = await spaces(rt, { settleMs: 100 });
      await rt.run({ name: "shoji-gateway", argv: ["sleep", "600"] });
      const marker = await rt.run({ argv: ["sleep", "603"] });
      await expect.poll(() => box.unplaced().map((u) => u.address)).toEqual([marker.address]);
    });
  });
});
