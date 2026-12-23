// One box's spaces: the `shoji` doc kept current from hc, the box's terminals behind its tiles,
// and the actions that change both (create a space, add a shell tile, close a tile). It also keeps
// the doc in line with the box's terminals (`placeTerminals`): a terminal an agent starts with
// `hc run` joins its parent's space, and one with no parent in any space goes into the unplaced list.
// Built on the runtime adapter only. Every client of the box shares the doc: writes are
// version-checked, and a write that loses a race re-reads the doc, reapplies its change, retries.
import { randomUUID } from "node:crypto";
import type { BoxRuntime, ProgramStatus, Size, TerminalAddress, TerminalInfo } from "../runtime/runtime";
import { DocConflict } from "../runtime/runtime";
import {
  addSpace,
  addTile,
  addTileColumn,
  adoptColumns,
  AGENT_KINDS,
  clearWidthLimits,
  DOC_NAME,
  emptyDoc,
  findSpace,
  isNewerDoc,
  isTerminalTile,
  moveColumn,
  moveTile,
  parseDoc,
  placeTerminals,
  placeUnplaced,
  removeSpace,
  removeTile,
  renameSpace,
  restartTile,
  SCHEMA,
  setHeights,
  setPinned,
  setWidthLimits,
  spaceColumns,
  spaceEntry,
  spaceName,
  type AgentKind,
  type BoxTerminal,
  type Cell,
  type Column,
  type NewTile,
  type ShojiDoc,
  type Space,
  type SpaceAgent,
  type TerminalTile,
  type Tile,
  type TileDrop,
  type TileType,
} from "./doc";
import { entryOfArgv, kindOfArgv, tileEntry, type AgentStart } from "./agents";
import type { AgentStarter } from "./box-agents";
import { GATEWAY_TERMINAL } from "./gateway";
import { programOf } from "./label";
import { completeDir, resolveProject } from "./project";
import { resumes, resumeStart, sessionLabels, sessionOf } from "./sessions";

/** What a tile's terminal is doing: running, ended (shown with its exit status), or gone from the box. */
export type TileStatus = { state: "live" } | { state: "finished"; reason: string | null; exitCode: number | null } | { state: "missing" };

export interface TileView {
  id: string;
  type: TileType;
  /** Box-relative terminal address (`t7`); null for a viewer tile, which has no terminal. */
  terminal: string | null;
  order: number;
  pinned: boolean;
  /** The box-qualified terminal address (`box/t7`), for attaching; null for a viewer tile. */
  address: TerminalAddress | null;
  /** A viewer tile is always live. */
  status: TileStatus;
  /**
   * What the program in the tile reports about itself (OSC 7501): an agent's status. Null for a
   * program that doesn't report (a plain shell), and once it ends. Kept for every space's tiles,
   * attached or not.
   */
  agentStatus: ProgramStatus | null;
  /** What runs in its terminal's foreground, unless that is its own shell at the prompt (`programOf`); kept current from the box's events. */
  program: string | null;
  /** The tile whose terminal started this one's (an agent's sub-agent, dev server, ...), in any space; null for none. */
  parent: string | null;
  /** An agent tile of an entry other than its space's, or null for one not known (`TerminalTile.entry`); absent otherwise. */
  entry?: string | null;
  /** The entry an agent tile runs, for its title (`tileEntry`); null when that can't be known, and for other tiles. */
  agentEntry: string | null;
}

/** A terminal in the box's unplaced list: in no space, and with no parent in one. */
export interface UnplacedView {
  /** Box-relative (`t9`), as the doc keeps it. */
  terminal: string;
  address: TerminalAddress;
  /** What to call it: its hc name, else the command it was started with (`npm run dev`). */
  label: string;
  status: TileStatus;
  agentStatus: ProgramStatus | null;
}

export interface SpaceView extends Omit<Space, "tiles" | "columns"> {
  /** In row order. */
  tiles: TileView[];
  /** The space's columns, left to right: as shared, or one per tile while none are (`spaceColumns`). */
  columns: Column[];
  /** Whether the columns are stored in the doc; false until a client adopts them (`adoptColumns`). */
  sharedColumns: boolean;
}

export interface SpacesOptions {
  /**
   * How a space's agent entry starts, by name (the box's `BoxAgents`, ticket 27). Without it, the
   * entries are `claude` and `pi`, running `agents`' programs.
   */
  entries?: AgentStarter;
  /** Without `entries`: the program each agent kind runs as; defaults `claude` and `pi`. Tests use stand-ins. */
  agents?: Partial<Record<AgentKind, string[]>>;
  /** Tile and space ids; random by default. */
  newId?: () => string;
  /**
   * How long a terminal that just started stays out of the unplaced list (ms, default 3000): the
   * client that started it may be about to add it as a tile, between `run` and its doc write.
   */
  settleMs?: number;
  /** Whether a new space opens a viewer tile after its agent (default true, as the spec says). */
  viewer?: boolean;
}

/**
 * Where a new tile goes and its size: `id` for the new tile, `after` the tile it follows (with
 * columns stored: a new column right of that tile's), or `afterColumn` the column it goes right of,
 * as a column of its own (this writes the space's columns).
 */
export type TileOpts = { size?: Size; id?: string; after?: string; afterColumn?: string };
/** A new agent tile's: `agent`, an entry name, when it isn't the space's own (your choice in the + tile dialog). */
export type AgentTileOpts = TileOpts & { agent?: string };

/** How a finished tile is started again (`restartTile`). */
export type RestartOpts = { size?: Size; finished?: string; resume?: boolean };

export type CloseCheck = { ask: false } | { ask: true; program: string };

const DEFAULT_AGENTS: Record<AgentKind, string[]> = { claude: ["claude"], pi: ["pi"] };
/** Terminals Shoji runs for itself, never tiles nor unplaced: the gateway (`gateway.ts`). */
export const OWN_TERMINALS: ReadonlySet<string> = new Set([GATEWAY_TERMINAL]);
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
  private readonly entries: AgentStarter;
  private readonly newId: () => string;
  private readonly settleMs: number;
  private readonly withViewer: boolean;
  /** Terminals that just started, kept out of the unplaced list until they settle. */
  private settling = new Map<TerminalAddress, ReturnType<typeof setTimeout>>();
  /** Tiles being started again by this client, by tile id: asked again meanwhile, it is the same start. */
  private restarting = new Map<string, Promise<TileView>>();
  private placeTimer: ReturnType<typeof setTimeout> | null = null;
  private opened = false;
  private closed = false;

  private constructor(
    private readonly rt: BoxRuntime,
    options: SpacesOptions,
  ) {
    const programs = { ...DEFAULT_AGENTS, ...options.agents };
    this.entries = options.entries ?? {
      start: async (name) => (AGENT_KINDS.find((k) => k === name) ? { argv: programs[name as AgentKind], env: {} } : null),
      entryKind: (name) => AGENT_KINDS.find((k) => k === name) ?? null,
      kindOf: (argv) => kindOfArgv(argv, AGENT_KINDS.map((kind) => ({ kind, argv: programs[kind] }))),
      entryOf: (argv) => entryOfArgv(argv, AGENT_KINDS.map((name) => ({ name, start: { argv: programs[name], env: {} } }))),
    };
    this.newId = options.newId ?? (() => randomUUID().slice(0, 8));
    this.settleMs = options.settleMs ?? 3000;
    this.withViewer = options.viewer ?? true;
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
            read.then(() => {
              s.opened = true;
              s.schedulePlacing();
              resolve();
            }, (e: unknown) => {
              s.stopWatch();
              reject(e);
            });
          } else {
            // Told once the doc is read too: a tile started again elsewhere meanwhile would look gone.
            read.catch(() => {}).then(() => s.changed());
          }
        },
        onEvent: (e) => {
          if (e.type === "doc") {
            if (e.name === DOC_NAME && e.version !== s.version) s.refresh(false).catch(() => {});
            return;
          }
          if (e.type === "created") {
            s.terminals.set(e.terminal.address, e.terminal);
            s.settle(e.terminal.address);
          } else if (e.type === "restarted") s.terminals.set(e.terminal.address, e.terminal);
          else if (e.type === "finished") {
            const t = s.terminals.get(e.address);
            if (t) s.terminals.set(e.address, { ...t, state: "finished", reason: e.reason, exitCode: e.exitCode, foreground: null, status: null });
          } else if (e.type === "status") {
            const t = s.terminals.get(e.address);
            if (!t) return;
            s.terminals.set(e.address, { ...t, status: e.status });
          } else if (e.type === "foreground") {
            const t = s.terminals.get(e.address);
            if (!t || t.state === "finished") return;
            const next = { ...t, foreground: e.foreground };
            s.terminals.set(e.address, next);
            if (programOf(next) === programOf(t)) return; // nothing a tile shows changed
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
    const byTerminal = this.tilesByTerminal();
    return this.doc.spaces.map((s) => ({ ...s, tiles: s.tiles.map((t) => this.view(t, byTerminal)), columns: spaceColumns(s), sharedColumns: s.columns !== undefined }));
  }

  /** The box's unplaced list, oldest first: terminals in no space and with no parent in one. */
  unplaced(): UnplacedView[] {
    return this.doc.unplaced.map((terminal) => {
      const address = `${this.rt.box}/${terminal}`;
      const t = this.terminals.get(address);
      const command = t?.argv?.length ? [t.argv[0]!.slice(t.argv[0]!.lastIndexOf("/") + 1), ...t.argv.slice(1)].join(" ") : null;
      return { terminal, address, label: t?.name ?? command ?? "terminal", status: statusOf(t), agentStatus: t?.status ?? null };
    });
  }

  /**
   * Adds an unplaced terminal to a space by hand, as a tile right after the tile `after` (the
   * focused one), or at the end. `id`: the new tile's id, as for `addShell`. Its unplaced children
   * then follow it into the space.
   */
  async placeTerminal(terminal: string, spaceId: string, opts: { id?: string; after?: string } = {}): Promise<TileView> {
    const space = findSpace(this.doc, spaceId);
    if (!space) throw new Error(`no space ${spaceId}`);
    const address = `${this.rt.box}/${this.relative(terminal)}`;
    const info = this.terminals.get(address) ?? (await this.rt.get(address));
    if (!info) throw new Error(`no terminal ${terminal} on the box`);
    const id = opts.id ?? this.newId();
    // An agent tile when it runs one of the box's entries (any kind, wrappers too), else a shell tile.
    const type = this.entries.kindOf(info.argv) ? "agent" : "shell";
    // Its entry as the doc keeps it: left out when it is the space's (which a parent's child never is taken for).
    const ran = type === "agent" ? this.entries.entryOf(info.argv) : undefined;
    const entry = ran === undefined || (ran !== null && ran === spaceEntry(space) && !info.parent) ? {} : { entry: ran };
    const doc = await this.update((d) => placeUnplaced(d, this.relative(address), spaceId, { id, type, ...entry }, opts.after));
    const tile = findSpace(doc, spaceId)?.tiles.find((x) => x.id === id);
    if (!tile) throw new Error(`${terminal} is already in a space`);
    return this.view(tile);
  }

  /** The box's doc was saved by a newer Shoji: its spaces are shown, but this client writes nothing to it. */
  newerDoc(): boolean {
    return isNewerDoc(this.doc);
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

  /**
   * Starts the space's agent in `dir` on the box and saves the space with it as a pinned tile, and a
   * viewer tile after it. `agent` is one of the box's entry names (its command and env), and the
   * space remembers it. A shell space (`agent: "shell"`) gets a pinned shell tile there instead.
   */
  async createSpace(opts: { dir: string; agent: SpaceAgent; size?: Size }): Promise<SpaceView> {
    if (!opts.agent) throw new Error("no agent given");
    const entry = spaceEntry(opts);
    const start = entry ? await this.startOf(entry) : null;
    const { dir, project } = await resolveProject(this.rt, opts.dir);
    const t = await this.rt.run({ argv: start?.argv, env: start?.env, cwd: dir, size: opts.size, loginShell: true });
    this.learn(t);
    const space: Space = {
      id: this.newId(),
      dir,
      project,
      agent: opts.agent,
      tiles: [
        { id: this.newId(), type: entry ? "agent" : "shell", terminal: this.relative(t.address), order: 0, pinned: true },
        ...(this.withViewer ? [{ id: this.newId(), type: "viewer" as const, order: 1, pinned: false }] : []),
      ],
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
  addShell(spaceId: string, opts: TileOpts = {}): Promise<TileView> {
    return this.addTerminal(spaceId, "shell", opts);
  }

  /**
   * Runs another agent in the space's directory as a new tile, placed like `addShell`: the entry
   * `agent` (your choice in the + tile dialog), else the space's own (a shell space has none, so it needs one).
   * Unlike the space's first agent it is not pinned: you pin it if you want.
   */
  addAgent(spaceId: string, opts: AgentTileOpts = {}): Promise<TileView> {
    return this.addTerminal(spaceId, "agent", opts);
  }

  /**
   * A viewer tile (the gateway's viewer page for the space's project), placed like `addShell`.
   * Nothing runs on the box for it: the client shows the page.
   */
  async addViewer(spaceId: string, opts: { id?: string; after?: string; afterColumn?: string; unlessOne?: boolean } = {}): Promise<TileView> {
    if (!findSpace(this.doc, spaceId)) throw new Error(`no space ${spaceId}`);
    const id = opts.id ?? this.newId();
    // `unlessOne` (a viewer reopened for a review, ticket 22): checked against the doc each write
    // is made on, so clients reopening it at once add one between them, and get that one back.
    const doc = await this.update((d) =>
      opts.unlessOne && findSpace(d, spaceId)?.tiles.some((t) => t.type === "viewer") ? d : placeTile(d, spaceId, { id, type: "viewer", pinned: false }, opts),
    );
    const tiles = findSpace(doc, spaceId)?.tiles;
    const tile = tiles?.find((x) => x.id === id) ?? (opts.unlessOne ? tiles?.find((x) => x.type === "viewer") : undefined);
    if (!tile) throw new Error(`no space ${spaceId}`);
    return this.view(tile);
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
    const ended = new Map(space.tiles.filter(isTerminalTile).map((t) => [t.id, t.terminal]));
    await Promise.all(space.tiles.filter(isTerminalTile).map((t) => this.end(this.address(t))));
    let last: Tile[] = [];
    await this.update((doc) => {
      last = findSpace(doc, spaceId)?.tiles ?? [];
      return removeSpace(doc, spaceId);
    });
    // Tiles another client started again meanwhile: their new terminals go with the space too.
    await Promise.all(last.filter(isTerminalTile).filter((t) => ended.has(t.id) && ended.get(t.id) !== t.terminal).map((t) => this.end(this.address(t))));
  }

  /** How the box's entry `name` starts; it throws "unknown agent" when the box doesn't list it (any more). */
  private async startOf(name: string): Promise<AgentStart> {
    const start = await this.entries.start(name);
    if (!start) throw new Error(`unknown agent ${name}`);
    return start;
  }

  private async addTerminal(spaceId: string, type: "agent" | "shell", opts: AgentTileOpts): Promise<TileView> {
    const space = findSpace(this.doc, spaceId);
    if (!space) throw new Error(`no space ${spaceId}`);
    const entry = type === "agent" ? (opts.agent ?? spaceEntry(space)) : null;
    if (type === "agent" && !entry) throw new Error(`${spaceName(space)} has no agent of its own: pick one (Ctrl+B A)`);
    // Only an agent gets its entry's env; a shell tile never does.
    const start = entry ? await this.startOf(entry) : null;
    const t = await this.rt.run({ argv: start?.argv, env: start?.env, cwd: space.dir, size: opts.size, loginShell: true });
    this.learn(t);
    const id = opts.id ?? this.newId();
    const other = type === "agent" && entry !== spaceEntry(space) ? { entry: entry! } : {};
    const doc = await this.update((d) => placeTile(d, spaceId, { id, type, terminal: this.relative(t.address), pinned: false, ...other }, opts)).catch(async (e) => {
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
   * Starts a finished tile again (its terminal finished, or is gone from the box) under the same
   * tile: its own entry's agent, or the box's shell, in the space's directory. The old terminal is
   * removed once the new one is in the doc; when anything fails, it stays as it was and this throws
   * why. The first client wins: another's terminal is ended, and both get the winner's tile.
   * `finished`: the terminal the caller saw finish; if the tile is on another by now, nothing starts.
   * `resume`: the agent goes on with the session that ran there, by the id it left on the finished
   * terminal (`sessions.ts`); not knowing it, it opens its own list of sessions.
   */
  restartTile(tileId: string, opts: RestartOpts = {}): Promise<TileView> {
    const running = this.restarting.get(tileId);
    if (running) return running;
    const run = this.restart(tileId, opts).finally(() => this.restarting.delete(tileId));
    this.restarting.set(tileId, run);
    return run;
  }

  private async restart(tileId: string, opts: RestartOpts): Promise<TileView> {
    const tile = this.tile(tileId);
    if (!isTerminalTile(tile)) throw new Error("a viewer has nothing to start again");
    const finished = tile.terminal;
    if (opts.finished !== undefined && opts.finished !== finished) return this.view(tile);
    const { dir } = this.doc.spaces.find((s) => s.tiles.includes(tile))!;
    const { agentEntry } = this.view(tile);
    const old = await this.rt.get(this.address(tile));
    if (old?.state === "live") throw new Error("it is still running");
    if (tile.type === "agent" && !agentEntry) throw new Error("which agent ran here isn't known");
    let start = agentEntry ? await this.startOf(agentEntry) : null;
    let labels: Record<string, string> | undefined;
    if (opts.resume) {
      const kind = agentEntry ? this.entries.entryKind(agentEntry) : null;
      if (!start || !resumes(kind)) throw new Error(`${agentEntry ?? "a shell"} has no session to resume`);
      const id = sessionOf(old?.labels, kind);
      start = resumeStart(start, kind, id);
      if (id !== null) labels = sessionLabels(kind, id);
    }
    // The login shell starts whether or not it finds the program: asked first, so a missing one leaves the old screen.
    if (start && !(await this.finds(start.argv[0]!))) throw new Error(`${start.argv[0]} isn't found on the box`);
    const t = await this.rt.run({ argv: start?.argv, env: start?.env, labels, cwd: dir, size: opts.size, loginShell: true }).catch(async (e) => {
      await resolveProject(this.rt, dir); // a directory that is gone reads as the shell not found: this says which
      throw e;
    });
    this.learn(t);
    const terminal = this.relative(t.address);
    const doc = await this.update((d) => restartTile(d, tileId, finished, terminal)).catch(async (e) => {
      await this.end(t.address);
      throw e;
    });
    const now = doc.spaces.flatMap((s) => s.tiles).find((x) => x.id === tileId);
    if (!now || !isTerminalTile(now) || now.terminal !== terminal) {
      await this.end(t.address); // another client was first, or closed the tile
      if (!now) throw new Error("the tile was closed meanwhile");
      return this.view(now);
    }
    // Left on the box if this fails: the doc says it was replaced, so it never comes back as a tile.
    await this.end(this.address(tile)).catch(() => {});
    return this.view(now);
  }

  /** Whether the box's login shell finds the program; true when it can't be asked (`sh`, asked too, isn't found either). */
  private async finds(program: string): Promise<boolean> {
    if (program.includes("/") && !program.startsWith("/")) return true; // relative to the space's directory
    const found = await this.rt.findPrograms([program, "sh"]).catch((): string[] => []);
    return found.includes(program) || !found.includes("sh");
  }

  /**
   * Whether closing the tile needs a yes first: while a program other than the tile's shell runs
   * in it (any running agent, or a command started from the shell).
   */
  async closeCheck(tileId: string): Promise<CloseCheck> {
    const tile = this.tile(tileId);
    if (!isTerminalTile(tile)) return { ask: false };
    const t = await this.rt.get(this.address(tile));
    if (!t || t.state === "finished") return { ask: false };
    // A shell at its prompt is its own foreground. A tile an agent started may run its program
    // directly (a dev server): that is its own foreground too, but not a shell.
    const program = programOf(t);
    if (tile.type === "shell" && !program) return { ask: false };
    return { ask: true, program: program ?? t.foreground?.name ?? tile.type };
  }

  /**
   * Ends the tile's terminal (a viewer tile has none) and removes the tile, and from its column. Doesn't
   * ask: see `closeCheck`. `cell`: this client's cell size, to convert its column's width limits
   * if the column is left with only viewers. `terminal`: the one the caller saw in the tile. A tile
   * another client has started again since is on another one, which nobody asked to end: it stays.
   */
  async closeTile(tileId: string, opts: { cell?: Cell; terminal?: string } = {}): Promise<void> {
    const tile = this.tile(tileId);
    const seen = isTerminalTile(tile) ? (opts.terminal ?? tile.terminal) : null;
    if (isTerminalTile(tile)) {
      if (tile.terminal !== seen) return;
      await this.end(this.address(tile));
    }
    await this.update((doc) => {
      const s = doc.spaces.find((x) => x.tiles.some((t) => t.id === tileId));
      const now = s?.tiles.find((t) => t.id === tileId);
      return s && now && (!isTerminalTile(now) || now.terminal === seen) ? removeTile(doc, s.id, tileId, opts.cell) : doc;
    });
  }

  /**
   * The first upgraded client to open a space writes its columns as the shared ones (schema 3);
   * once a space has them, this changes nothing (the first writer wins).
   */
  async adoptColumns(spaceId: string, columns: Column[]): Promise<void> {
    if (!findSpace(this.doc, spaceId)) throw new Error(`no space ${spaceId}`);
    await this.update((doc) => adoptColumns(doc, spaceId, columns));
  }

  /**
   * Moves a tile (a drag): into a new column, into a stack, or swapped with another (`TileDrop`),
   * for every client. `cell`: this client's cell size, to convert the width limits of a column that
   * gains or loses its only terminal.
   */
  async moveTile(tileId: string, drop: TileDrop, opts: { cell?: Cell } = {}): Promise<void> {
    this.tile(tileId);
    await this.update((doc) => {
      const s = doc.spaces.find((x) => x.tiles.some((t) => t.id === tileId));
      return s ? moveTile(doc, s.id, tileId, drop, opts.cell) : doc;
    });
  }

  /** Moves a column to `index`, a place between columns counted before the move, for every client. */
  async moveColumn(spaceId: string, columnId: string, index: number): Promise<void> {
    this.column(spaceId, columnId);
    await this.update((doc) => moveColumn(doc, spaceId, columnId, index));
  }

  /** Sets the height shares of a column's tiles, top to bottom, for every client. */
  async setHeights(spaceId: string, columnId: string, heights: number[]): Promise<void> {
    this.column(spaceId, columnId);
    await this.update((doc) => setHeights(doc, spaceId, columnId, heights));
  }

  /**
   * Sets a column's width minimum and/or maximum in its unit (cells with a terminal, px with only
   * viewers: `columnUnit`), for every client; null clears one, a field not given is kept.
   */
  async setWidthLimits(spaceId: string, columnId: string, limits: { min?: number | null; max?: number | null }): Promise<void> {
    this.column(spaceId, columnId);
    await this.update((doc) => setWidthLimits(doc, spaceId, columnId, limits));
  }

  /** Clears a column's width minimum and maximum, for every client. */
  async clearWidthLimits(spaceId: string, columnId: string): Promise<void> {
    this.column(spaceId, columnId);
    await this.update((doc) => clearWidthLimits(doc, spaceId, columnId));
  }

  /** Stops following the box. Ends nothing on it. */
  close(): void {
    this.closed = true;
    this.stopWatch();
    this.changeCbs.clear();
    if (this.placeTimer) clearTimeout(this.placeTimer);
    for (const t of this.settling.values()) clearTimeout(t);
    this.settling.clear();
  }

  /** The box's terminals as placing sees them; Shoji's own (the gateway) are left out. */
  private boxTerminals(): BoxTerminal[] {
    return [...this.terminals.values()]
      .filter((t) => !t.name || !OWN_TERMINALS.has(t.name))
      .map((t) => ({
        terminal: this.relative(t.address),
        parent: t.parent ? this.relative(t.parent) : null,
        live: t.state === "live",
        agent: this.entries.kindOf(t.argv) !== null,
        settling: this.settling.has(t.address),
      }));
  }

  /** Brings the doc in line with the box's terminals soon (changes come in bursts). Every client does; the change is idempotent. */
  private schedulePlacing(): void {
    if (!this.opened || this.closed || this.placeTimer) return;
    this.placeTimer = setTimeout(() => {
      this.placeTimer = null;
      if (this.closed) return;
      this.update((doc) => placeTerminals(doc, this.boxTerminals(), this.newId)).catch(() => {});
    }, 30);
  }

  /** A terminal just started: it isn't offered as unplaced until it settles. */
  private settle(address: TerminalAddress): void {
    if (this.closed) return;
    const old = this.settling.get(address);
    if (old) clearTimeout(old);
    this.settling.set(
      address,
      setTimeout(() => {
        this.settling.delete(address);
        this.schedulePlacing();
      }, this.settleMs),
    );
  }

  private async write(change: (doc: ShojiDoc) => ShojiDoc): Promise<ShojiDoc> {
    for (let attempt = 0; attempt < MAX_WRITES; attempt++) {
      if (isNewerDoc(this.doc)) throw new Error(`the ${DOC_NAME} doc was saved by a newer Shoji (schema ${this.doc.schema}; this client knows ${SCHEMA}): update this client`);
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
    this.schedulePlacing();
  }

  /**
   * A terminal just started. Its `created` (and even `finished`) events may have arrived before
   * `run` answered, and are newer than its reply: the reply only fills in what events haven't.
   */
  private learn(t: TerminalInfo): void {
    if (!this.terminals.has(t.address)) {
      this.terminals.set(t.address, t);
      this.settle(t.address);
    }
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

  private column(spaceId: string, columnId: string): Column {
    const space = findSpace(this.doc, spaceId);
    if (!space) throw new Error(`no space ${spaceId}`);
    const column = spaceColumns(space).find((c) => c.id === columnId);
    if (!column) throw new Error(`no column ${columnId}`);
    return column;
  }

  private spaceView(spaceId: string): SpaceView {
    const s = this.spaces().find((x) => x.id === spaceId);
    if (!s) throw new Error(`no space ${spaceId}`);
    return s;
  }

  private view(tile: Tile, byTerminal?: Map<TerminalAddress, string>): TileView {
    if (!isTerminalTile(tile)) return { ...tile, terminal: null, address: null, status: { state: "live" }, agentStatus: null, program: null, parent: null, agentEntry: null };
    const address = this.address(tile);
    const t = this.terminals.get(address);
    const tiles = byTerminal ?? this.tilesByTerminal();
    const space = this.doc.spaces.find((s) => s.tiles.some((x) => x.id === tile.id));
    return {
      ...tile,
      address,
      status: statusOf(t),
      agentStatus: t?.status ?? null,
      program: programOf(t),
      parent: (t?.parent && tiles.get(t.parent)) || null,
      agentEntry: space ? tileEntry(tile, space, !!t?.parent) : null,
    };
  }

  /** Each terminal tile's id, by its terminal's address. */
  private tilesByTerminal(): Map<TerminalAddress, string> {
    return new Map(this.doc.spaces.flatMap((s) => s.tiles.filter(isTerminalTile).map((t) => [this.address(t), t.id] as const)));
  }

  private address(tile: TerminalTile): TerminalAddress {
    return `${this.rt.box}/${tile.terminal}`;
  }

  private relative(address: TerminalAddress): string {
    const prefix = `${this.rt.box}/`;
    return address.startsWith(prefix) ? address.slice(prefix.length) : address;
  }
}

/** A new tile where `TileOpts` says: a column of its own right of `afterColumn`, else after the tile `after`. */
function placeTile(doc: ShojiDoc, spaceId: string, tile: NewTile, opts: { after?: string; afterColumn?: string }): ShojiDoc {
  return opts.afterColumn !== undefined ? addTileColumn(doc, spaceId, tile, opts.afterColumn) : addTile(doc, spaceId, tile, opts.after);
}

function statusOf(t: TerminalInfo | undefined): TileStatus {
  return !t ? { state: "missing" } : t.state === "live" ? { state: "live" } : { state: "finished", reason: t.reason, exitCode: t.exitCode };
}
