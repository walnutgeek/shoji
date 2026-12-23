// Agent entries (ticket 27): the agents a box offers, from its `~/.config/shoji/box.json`, else
// the kinds whose program the box's login shell finds. A space remembers an entry's name; a new
// agent tile starts that entry's command with its env. Pure: no hc, DOM or Electron
// (`box-agents.ts` reads the file and detects, through the runtime adapter).
//
//   { "agents": [
//       { "name": "claude", "kind": "claude" },
//       { "name": "claude-ultra", "kind": "claude", "env": { "CLAUDE_CONFIG_DIR": "~/.claude-ultra" }, "note": "renews 12 Dec" },
//       { "name": "aider", "kind": "other", "command": ["aider", "--no-auto-commits"] } ] }

import { isHcVar } from "../runtime/runtime";
import type { BoxState, TileView } from "../shared/api";
import { expandHome, jsonWhere, readJson } from "./box-json";
import { accountLine, type AccountReading } from "./claude-account";
import { SHELL } from "./doc";

export { BOX_CONFIG_PATH, expandHome } from "./box-json";
export { SHELL } from "./doc";

/** Which status integration applies: claude's hooks and its own OSC 7501, pi's extension, or none. */
export type EntryKind = "claude" | "pi" | "other";
export const ENTRY_KINDS: readonly EntryKind[] = ["claude", "pi", "other"];
/** The kinds a box without a list is checked for, in the order offered. */
export const DETECTED_KINDS = ["claude", "pi"] as const;
export type DetectedKind = (typeof DETECTED_KINDS)[number];
/** The program each detectable kind runs when an entry gives no command (`SHOJI_AGENTS` overrides it). */
export type KindPrograms = Record<DetectedKind, string[]>;
export const DEFAULT_PROGRAMS: KindPrograms = { claude: ["claude"], pi: ["pi"] };


export interface AgentEntry {
  /** Unique on the box; what the + tile dialog, the sidebar and a space's doc call it. */
  name: string;
  kind: EntryKind;
  /** Program and arguments; null: the kind's program. */
  command: string[] | null;
  /** Set for the agent's process only; a value starting `~` is the box's home. Never logged. */
  env: Record<string, string>;
  /** Free text shown in the + tile dialog. */
  note: string | null;
  /**
   * A claude entry's account check (ticket 28) runs `<check> auth status` and `<check> -p /usage`
   * with the entry's env. Absent: its program (`checkOf`). Set it when `command` is a wrapper.
   */
  check?: string[];
}

/**
 * The file as read: its list (null when there is no file, it lists none, or it has a problem: the
 * box then offers what is detected), and what is wrong with it, for the sidebar.
 */
export interface BoxConfig {
  agents: AgentEntry[] | null;
  problem: string | null;
}

const NAME = /^[A-Za-z0-9._-]{1,32}$/;
const VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAME_RULE = "expected 1-32 of letters, digits, . _ -";

/** Reads `box.json`'s text (null: no file). Any bad entry drops the whole list; every problem is named, never an env value. */
export function parseBoxConfig(text: string | null): BoxConfig {
  if (text === null) return { agents: null, problem: null };
  // Where it goes wrong, never JSON.parse's message: that quotes the text, and an env value may be a secret.
  const read = readJson(text);
  if (!read.ok) return { agents: null, problem: `box.json is not valid JSON (${jsonWhere(read)})` };
  const v = read.value;
  if (!isRecord(v)) return { agents: null, problem: "box.json: expected an object" };
  if (v.agents === undefined) return { agents: null, problem: null };
  if (!Array.isArray(v.agents)) return { agents: null, problem: "box.json: agents: expected a list" };
  const problems: string[] = [];
  const agents: AgentEntry[] = [];
  const seen = new Set<string>();
  v.agents.forEach((raw: unknown, i: number) => {
    const at = `agents[${i}]`;
    if (!isRecord(raw)) return problems.push(`${at}: expected an object`);
    const name = raw.name;
    if (typeof name !== "string" || !NAME.test(name)) {
      return problems.push(typeof name === "string" ? `${at}: name ${JSON.stringify(name)}: ${NAME_RULE}` : `${at}: name: ${NAME_RULE}`);
    }
    if (name === SHELL) return problems.push(`${at}: name "${SHELL}" is taken by the shell`);
    if (seen.has(name)) return problems.push(`${at}: name ${JSON.stringify(name)} is used twice`);
    seen.add(name);
    const where = JSON.stringify(name);
    const before = problems.length;
    const kind = ENTRY_KINDS.find((k) => k === raw.kind);
    if (!kind) problems.push(`${where}: kind: expected claude, pi or other`);
    let command: string[] | null = null;
    if (raw.command !== undefined) {
      if (Array.isArray(raw.command) && raw.command.length > 0 && raw.command.every((a) => typeof a === "string" && a !== "")) command = raw.command as string[];
      else problems.push(`${where}: command: expected a non-empty list of strings`);
    } else if (kind === "other") problems.push(`${where}: kind other needs a command`);
    const isArgv = (a: unknown): a is string[] => Array.isArray(a) && a.length > 0 && a.every((w) => typeof w === "string" && w !== "");
    if (raw.check !== undefined && kind !== "claude") problems.push(`${where}: check: only a claude entry has an account check`);
    else if (raw.check !== undefined && !isArgv(raw.check)) problems.push(`${where}: check: expected a non-empty list of strings`);
    const env: Record<string, string> = {};
    if (raw.env !== undefined) {
      if (!isRecord(raw.env)) problems.push(`${where}: env: expected an object`);
      else
        for (const [k, val] of Object.entries(raw.env)) {
          if (!VAR.test(k)) problems.push(`${where}: env: ${k} is not a variable name`);
          else if (isHcVar(k)) problems.push(`${where}: env: ${k} is hc's own`);
          else if (typeof val !== "string") problems.push(`${where}: env.${k}: expected a string`);
          else env[k] = val;
        }
    }
    if (raw.note !== undefined && typeof raw.note !== "string") problems.push(`${where}: note: expected a string`);
    if (problems.length === before && kind) {
      agents.push({ name, kind, command, env, note: typeof raw.note === "string" && raw.note ? raw.note : null, ...(isArgv(raw.check) ? { check: raw.check } : {}) });
    }
  });
  if (problems.length) return { agents: null, problem: problems.map((p) => `box.json: ${p}`).join("; ") };
  return { agents, problem: null };
}

/** The entries for the kinds whose programs were found on the box (`found`: kind names), in `DETECTED_KINDS` order. */
export function detectedEntries(found: readonly string[]): AgentEntry[] {
  return DETECTED_KINDS.filter((k) => found.includes(k)).map((k) => ({ name: k, kind: k, command: null, env: {}, note: null }));
}

/** How an entry starts (through the login shell, by the adapter): its argv and the env for its process alone. */
export interface AgentStart {
  argv: string[];
  env: Record<string, string>;
}

/** An entry's start, by the entry's name. */
export interface NamedStart {
  name: string;
  start: AgentStart;
}

export function startOf(entry: AgentEntry, home: string, programs: KindPrograms): AgentStart {
  const argv = entry.command ?? (entry.kind === "other" ? [] : programs[entry.kind]);
  return { argv: argv.map((a) => expandHome(a, home)), env: envOf(entry, home) };
}

/**
 * How a claude entry's account is checked (ticket 28): the argv that `auth status` and
 * `-p /usage` follow, with the entry's env. Its `check` when given (a wrapper `command`, such as
 * `sh -c …`, needs one), else its program: the command's first word, else the kind's program.
 */
export function checkOf(entry: AgentEntry, home: string, programs: KindPrograms): AgentStart {
  const argv = entry.check ?? [startOf(entry, home, programs).argv[0] ?? "claude"];
  return { argv: argv.map((a) => expandHome(a, home)), env: envOf(entry, home) };
}

function envOf(entry: AgentEntry, home: string): Record<string, string> {
  return Object.fromEntries(Object.entries(entry.env).map(([k, v]) => [k, expandHome(v, home)]));
}

/** What a terminal's argv is matched against to tell its kind: an entry's start, or a kind's program. */
export interface KindStart {
  kind: EntryKind;
  argv: readonly string[];
}

/**
 * The kind of agent a terminal runs, from the argv it was started with, for a terminal no entry
 * was started for here (an agent's `hc run`, an unplaced one added by hand): the first of `starts`
 * (the box's entries, then the kinds' programs) whose argv it is or begins with, the program
 * compared by basename and behind `env`; else claude or pi by the program's name. Null: not an
 * agent, so a shell tile. An `other` entry (aider) or a wrapper command (`sh -c …`) is found by its
 * own start, so its tile is an agent tile wherever it is placed.
 */
export function kindOfArgv(argv: readonly string[] | null, starts: readonly KindStart[]): EntryKind | null {
  if (!argv) return null;
  const run = behindEnv(argv);
  if (!run.length) return null;
  for (const s of starts) {
    const want = behindEnv(s.argv);
    if (!want.length || want.length > run.length || basename(want[0]!) !== basename(run[0]!)) continue;
    if (want.every((w, i) => i === 0 || w === run[i])) return s.kind;
  }
  const program = basename(run[0]!);
  return DETECTED_KINDS.find((k) => DEFAULT_PROGRAMS[k][0] === program) ?? null;
}

/**
 * The entry a terminal added by hand runs: the only one of `starts` whose argv its own is or begins
 * with, the program compared by basename. Null when none is, or several are (two accounts of one
 * program differ by env, which a terminal doesn't show), or it sets variables of its own (`env …`).
 */
export function entryOfArgv(argv: readonly string[] | null, starts: readonly NamedStart[]): string | null {
  if (!argv?.length) return null;
  const could = starts.filter(({ start }) => start.argv.length > 0 && start.argv.every((w, i) => (i === 0 ? basename(w) === basename(argv[0]!) : w === argv[i])));
  return could.length === 1 ? could[0]!.name : null;
}

/** `argv` past a leading `env [-u X] [-C dir] [VAR=…]`. */
function behindEnv(argv: readonly string[]): readonly string[] {
  if (basename(argv[0] ?? "") !== "env") return argv;
  let i = 1;
  while (i < argv.length && (argv[i]!.startsWith("-") || argv[i]!.includes("="))) i += argv[i] === "-u" || argv[i] === "-C" ? 2 : 1;
  return argv.slice(i);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** What the window learns of an entry: never its command or env. */
export interface AgentChoice {
  name: string;
  kind: EntryKind;
  note: string | null;
  /**
   * A claude entry's latest account check (ticket 28; null until the first), for the + tile dialog and
   * the tile badge. It holds the account's email: shown in the + tile dialog, never logged or sent on.
   * Absent for other kinds.
   */
  account?: AccountReading | null;
}

export function choiceOf(entry: AgentEntry, account: AccountReading | null = null): AgentChoice {
  return { name: entry.name, kind: entry.kind, note: entry.note, ...(entry.kind === "claude" ? { account } : {}) };
}

/**
 * A space whose agent is an entry the box doesn't list (any more): it still opens, and says
 * "unknown agent <name>" where its agent would start. `choices` null: not read yet, so nothing is.
 */
export function isUnknownAgent(space: { agent: string }, choices: readonly AgentChoice[] | null): boolean {
  return choices !== null && space.agent !== SHELL && !choices.some((c) => c.name === space.agent);
}

/**
 * The entry an agent tile runs: its own (`entry`, your choice in the + tile dialog), else its space's;
 * null for a shell or viewer tile. Also null when it can't be known: the doc says so (`entry` null),
 * or, in a doc from before it did, a tile whose terminal another one started (`started`, an agent's
 * `hc run`) may run any entry, or none.
 */
export function tileEntry(tile: { type: string; entry?: string | null }, space: { agent: string }, started = false): string | null {
  if (tile.type !== "agent") return null;
  if (tile.entry !== undefined) return tile.entry;
  return started || space.agent === SHELL ? null : space.agent;
}

/** The account reading of the entry a tile runs (`tileEntry`), from its box's state; null for none or not read yet. Never logged. */
export function accountOfTile(state: Pick<BoxState, "spaces" | "agents"> | undefined, tile: TileView): AccountReading | null {
  const space = state?.spaces.find((s) => s.tiles.some((t) => t.id === tile.id));
  const entry = space ? tileEntry(tile, space) : null;
  return (entry && state?.agents?.find((c) => c.name === entry)?.account) || null;
}

/** One row of the + tile dialog: the one place an entry becomes what it shows. */
export interface AgentRow {
  name: string;
  /** Shown beside the name when it differs from it (`ultra` is claude); null otherwise. */
  kind: EntryKind | null;
  /** Further lines of text: a claude entry's account and usage (`accountLine`), then the note. */
  details: string[];
}

export function agentRow(choice: AgentChoice, now: number = Date.now()): AgentRow {
  const account = choice.kind === "claude" ? [accountLine(choice.account ?? null, now)] : [];
  return { name: choice.name, kind: choice.kind === choice.name ? null : choice.kind, details: [...account, ...(choice.note ? [choice.note] : [])] };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
