// One box's spaces: the `shoji` doc kept current from hc, the box's terminals behind its tiles,
// and the actions that change both (create a space, add a shell tile, close a tile).
// Built on the runtime adapter only. Every client of the box shares the doc: writes are
// version-checked, and a write that loses a race re-reads the doc, reapplies its change, retries.
import { randomUUID } from "node:crypto";
import type { BoxRuntime, ProgramStatus, Size, TerminalAddress, TerminalInfo } from "../runtime/runtime";
import { DocConflict } from "../runtime/runtime";
import { addSpace, addTile, DOC_NAME, emptyDoc, findSpace, parseDoc, removeSpace, removeTile, renameSpace, SCHEMA, setPinned, type AgentKind, type ShojiDoc, type Space, type Tile } from "./doc";
import { completeDir, resolveProject } from "./project";

/** What a tile's terminal is doing: running, ended (shown with its exit status), or gone from the box. */
export type TileStatus = { state: "live" } | { state: "finished"; reason: string | null; exitCode: number | null } | { state: "missing" };

export interface TileView extends Tile {
  /** The box-qualified terminal address (`box/t7`), for attaching. */
  address: TerminalAddress;
  status: TileStatus;
  /**
   * What the program in the tile reports about itself (OSC 7501): an agent's status. Null for a
   * program that doesn't report (a plain shell), and once it ends. Kept for every space's tiles,
   * attached or not.
   */
  agentStatus: ProgramStatus | null;
}

export interface SpaceView extends Omit<Space, "tiles"> {
  /** In row order. */
  tiles: TileView[];
}

export interface SpacesOptions {
  /** The program each agent kind runs as; defaults `claude` and `pi`. Tests use stand-ins. */
  agents?: Partial<Record<AgentKind, string[]>>;
  /** Tile and space ids; random by default. */
  newId?: () => string;
}

export type CloseCheck = { ask: false } | { ask: true; program: string };

const DEFAULT_AGENTS: Record<AgentKind, string[]> = { claude: ["claude"], pi: ["pi"] };
/** A write retried this many times without winning gives up. */
const MAX_WRITES = 50;

export class BoxSpaces {
  private doc: ShojiDoc = emptyDoc();
  private version = 0;
  private terminals = new Map<TerminalAddress, TerminalInfo>();
  private changeCbs = new Set<() => void>();
  private stopWatch: () => void = () => {};
  private writes: Promise<unknown> = Promise.resolve();
  private reading: Promise<void> | null = null;
  private readAgain = false;
  private readonly agents: Record<AgentKind, string[]>;
  private readonly newId: () => string;

  private constructor(
    private readonly rt: BoxRuntime,
    options: SpacesOptions,
  ) {
    this.agents = { ...DEFAULT_AGENTS, ...options.agents };
    this.newId = options.newId ?? (() => randomUUID().slice(0, 8));
  }

  /** Follows the box's doc and terminals; resolves once both are read. */
  static async open(rt: BoxRuntime, options: SpacesOptions = {}): Promise<BoxSpaces> {
    const s = new BoxSpaces(rt, options);
    await new Promise<void>((resolve, reject) => {
      let first = true;
      s.stopWatch = rt.watch({
        onSnapshot: (terminals) => {
          s.terminals = new Map(terminals.map((t) => [t.address, t]));
          // A snapshot carries terminals only: doc changes are never replayed, so read it again.
          const read = s.refresh(true);
          if (first) {
            first = false;
            read.then(resolve, (e: unknown) => {
              s.stopWatch();
              reject(e);
            });
          } else {
            s.changed();
            read.catch(() => {});
          }
        },
        onEvent: (e) => {
          if (e.type === "doc") {
            if (e.name === DOC_NAME && e.version !== s.version) s.refresh(false).catch(() => {});
            return;
          }
          if (e.type === "created" || e.type === "restarted") s.terminals.set(e.terminal.address, e.terminal);
          else if (e.type === "finished") {
            const t = s.terminals.get(e.address);
            if (t) s.terminals.set(e.address, { ...t, state: "finished", reason: e.reason, exitCode: e.exitCode, foreground: null, status: null });
          } else if (e.type === "status") {
            const t = s.terminals.get(e.address);
            if (!t) return;
            s.terminals.set(e.address, { ...t, status: e.status });
          } else if (e.type === "removed") s.terminals.delete(e.address);
          else return;
          s.changed();
        },
      });
    });
    return s;
  }

  /** Every space on the box, tiles in row order with their terminals' status. */
  spaces(): SpaceView[] {
    return this.doc.spaces.map((s) => ({ ...s, tiles: s.tiles.map((t) => this.view(t)) }));
  }

  /** Called after any change, from this client or another; returns an unsubscribe. */
  onChange(cb: () => void): () => void {
    this.changeCbs.add(cb);
    return () => this.changeCbs.delete(cb);
  }

  /**
   * Writes a change to the doc. On a version conflict it re-reads the doc and applies `change`
   * again to that, so `change` must be a pure function of the doc it is given.
   */
  update(change: (doc: ShojiDoc) => ShojiDoc): Promise<ShojiDoc> {
    const run = this.writes.then(() => this.write(change));
    this.writes = run.catch(() => {});
    return run;
  }

  /** Directories on the box completing a path being typed (see `completeDir`). */
  completeDir(typed: string): Promise<string[]> {
    return completeDir(this.rt, typed);
  }

  /** Starts the space's agent in `dir` on the box and saves the space with it as a pinned tile. */
  async createSpace(opts: { dir: string; agent: AgentKind; size?: Size }): Promise<SpaceView> {
    const { dir, project } = await resolveProject(this.rt, opts.dir);
    const t = await this.rt.run({ argv: this.agents[opts.agent], cwd: dir, size: opts.size });
    this.learn(t);
    const space: Space = {
      id: this.newId(),
      dir,
      project,
      agent: opts.agent,
      tiles: [{ id: this.newId(), type: "agent", terminal: this.relative(t.address), order: 0, pinned: true }],
    };
    try {
      await this.update((doc) => addSpace(doc, space));
    } catch (e) {
      await this.end(t.address);
      throw e;
    }
    return this.spaceView(space.id);
  }

  /**
   * Runs the box's shell in the space's directory, as a new tile right after the tile `after` in
   * the row (the focused one, rule 2), or at the end. `id`: the new tile's id, so the caller can
   * tell its own new tile from one another client added when the doc changes.
   */
  addShell(spaceId: string, opts: { size?: Size; id?: string; after?: string } = {}): Promise<TileView> {
    return this.addTerminal(spaceId, "shell", opts);
  }

  /**
   * Runs another of the space's agent (its kind, in its directory) as a new tile, placed like
   * `addShell`. Unlike the space's first agent it is not pinned: you pin it if you want.
   */
  addAgent(spaceId: string, opts: { size?: Size; id?: string; after?: string } = {}): Promise<TileView> {
    return this.addTerminal(spaceId, "agent", opts);
  }

  /** Pins or unpins a tile, for every client of the box. */
  async setPinned(tileId: string, pinned: boolean): Promise<void> {
    this.tile(tileId);
    await this.update((doc) => {
      const s = doc.spaces.find((x) => x.tiles.some((t) => t.id === tileId));
      return s ? setPinned(doc, s.id, tileId, pinned) : doc;
    });
  }

  /** Names the space for every client; a blank name goes back to its project. */
  async renameSpace(spaceId: string, name: string): Promise<void> {
    if (!findSpace(this.doc, spaceId)) throw new Error(`no space ${spaceId}`);
    await this.update((doc) => renameSpace(doc, spaceId, name));
  }

  /**
   * Ends every terminal of the space's tiles and removes the space, for every client. Doesn't ask:
   * the caller asks first. A tile another client adds to the space meanwhile keeps its terminal.
   */
  async removeSpace(spaceId: string): Promise<void> {
    const space = findSpace(this.doc, spaceId);
    if (!space) throw new Error(`no space ${spaceId}`);
    await Promise.all(space.tiles.map((t) => this.end(this.address(t))));
    await this.update((doc) => removeSpace(doc, spaceId));
  }

  private async addTerminal(spaceId: string, type: "agent" | "shell", opts: { size?: Size; id?: string; after?: string }): Promise<TileView> {
    const space = findSpace(this.doc, spaceId);
    if (!space) throw new Error(`no space ${spaceId}`);
    const t = await this.rt.run({ argv: type === "agent" ? this.agents[space.agent] : undefined, cwd: space.dir, size: opts.size });
    this.learn(t);
    const id = opts.id ?? this.newId();
    const doc = await this.update((d) => addTile(d, spaceId, { id, type, terminal: this.relative(t.address), pinned: false }, opts.after)).catch(async (e) => {
      await this.end(t.address);
      throw e;
    });
    const tile = findSpace(doc, spaceId)?.tiles.find((x) => x.id === id);
    if (!tile) {
      await this.end(t.address); // the space was closed meanwhile
      throw new Error(`no space ${spaceId}`);
    }
    return this.view(tile);
  }

  /**
   * Whether closing the tile needs a yes first: while a program other than the tile's shell runs
   * in it (any running agent, or a command started from the shell).
   */
  async closeCheck(tileId: string): Promise<CloseCheck> {
    const tile = this.tile(tileId);
    const t = await this.rt.get(this.address(tile));
    if (!t || t.state === "finished") return { ask: false };
    const shellIdle = t.foreground === null || t.foreground.pid === t.pid;
    if (tile.type === "shell" && shellIdle) return { ask: false };
    return { ask: true, program: t.foreground?.name ?? tile.type };
  }

  /** Ends the tile's terminal and removes the tile. Doesn't ask: see `closeCheck`. */
  async closeTile(tileId: string): Promise<void> {
    const tile = this.tile(tileId);
    await this.end(this.address(tile));
    await this.update((doc) => {
      const s = doc.spaces.find((x) => x.tiles.some((t) => t.id === tileId));
      return s ? removeTile(doc, s.id, tileId) : doc;
    });
  }

  /** Stops following the box. Ends nothing on it. */
  close(): void {
    this.stopWatch();
    this.changeCbs.clear();
  }

  private async write(change: (doc: ShojiDoc) => ShojiDoc): Promise<ShojiDoc> {
    for (let attempt = 0; attempt < MAX_WRITES; attempt++) {
      if (this.doc.schema > SCHEMA) throw new Error(`the ${DOC_NAME} doc is schema ${this.doc.schema}; this client knows ${SCHEMA}: update it`);
      const base = this.doc;
      const next = change(base);
      if (next === base) return base;
      try {
        const version = await this.rt.setDoc(DOC_NAME, next, this.version);
        this.accept(next, version, false);
        return next;
      } catch (e) {
        if (!(e instanceof DocConflict)) throw e;
        await this.refresh(false);
      }
    }
    throw new Error(`could not write the ${DOC_NAME} doc: it kept changing`);
  }

  /**
   * Reads the doc again; reads run one at a time, and one asked for meanwhile runs after.
   * `reset`: take whatever the box has even if older (its state was wiped), as after a snapshot.
   */
  private refresh(reset: boolean): Promise<void> {
    if (this.reading) {
      this.readAgain = true;
      return this.reading;
    }
    this.reading = (async () => {
      try {
        do {
          this.readAgain = false;
          const { value, version } = await this.rt.getDoc(DOC_NAME);
          this.accept(parseDoc(value), version, reset);
        } while (this.readAgain);
      } finally {
        this.reading = null;
      }
    })();
    return this.reading;
  }

  private accept(doc: ShojiDoc, version: number, reset: boolean): void {
    if (version < this.version && !reset) return;
    if (version === this.version && !reset) return;
    this.doc = doc;
    this.version = version;
    this.changed();
  }

  private changed(): void {
    for (const cb of this.changeCbs) cb();
  }

  /**
   * A terminal just started. Its `created` (and even `finished`) events may have arrived before
   * `run` answered, and are newer than its reply: the reply only fills in what events haven't.
   */
  private learn(t: TerminalInfo): void {
    if (!this.terminals.has(t.address)) this.terminals.set(t.address, t);
  }

  /** Kills the terminal if it runs and forgets it; a terminal already gone is fine. */
  private async end(address: TerminalAddress): Promise<void> {
    const t = await this.rt.get(address);
    if (!t) return;
    if (t.state === "live") await this.rt.kill(address);
    await this.rt.remove(address).catch(async (e: unknown) => {
      if (await this.rt.get(address)) throw e;
    });
  }

  private tile(tileId: string): Tile {
    for (const s of this.doc.spaces) for (const t of s.tiles) if (t.id === tileId) return t;
    throw new Error(`no tile ${tileId}`);
  }

  private spaceView(spaceId: string): SpaceView {
    const s = this.spaces().find((x) => x.id === spaceId);
    if (!s) throw new Error(`no space ${spaceId}`);
    return s;
  }

  private view(tile: Tile): TileView {
    const address = this.address(tile);
    const t = this.terminals.get(address);
    const status: TileStatus = !t ? { state: "missing" } : t.state === "live" ? { state: "live" } : { state: "finished", reason: t.reason, exitCode: t.exitCode };
    return { ...tile, address, status, agentStatus: t?.status ?? null };
  }

  private address(tile: Tile): TerminalAddress {
    return `${this.rt.box}/${tile.terminal}`;
  }

  private relative(address: TerminalAddress): string {
    const prefix = `${this.rt.box}/`;
    return address.startsWith(prefix) ? address.slice(prefix.length) : address;
  }
}
