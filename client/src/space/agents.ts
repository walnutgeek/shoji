// Agent entries (ticket 27): the agents a box offers, from its `~/.config/shoji/box.json`, else
// the kinds whose program the box's login shell finds. A space remembers an entry's name; a new
// agent tile starts that entry's command with its env. Pure: no hc, DOM or Electron
// (`box-agents.ts` reads the file and detects, through the runtime adapter).
//
//   { "agents": [
//       { "name": "claude", "kind": "claude" },
//       { "name": "claude-ultra", "kind": "claude", "env": { "CLAUDE_CONFIG_DIR": "~/.claude-ultra" }, "note": "renews 12 Dec" },
//       { "name": "aider", "kind": "other", "command": ["aider", "--no-auto-commits"] } ] }

import { accountLine, type AccountReading } from "./claude-account";

/** Which status integration applies: claude's hooks and its own OSC 7501, pi's extension, or none. */
export type EntryKind = "claude" | "pi" | "other";
export const ENTRY_KINDS: readonly EntryKind[] = ["claude", "pi", "other"];
/** The kinds a box without a list is checked for, in the order offered. */
export const DETECTED_KINDS = ["claude", "pi"] as const;
export type DetectedKind = (typeof DETECTED_KINDS)[number];
/** The program each detectable kind runs when an entry gives no command (`SHOJI_AGENTS` overrides it). */
export type KindPrograms = Record<DetectedKind, string[]>;
export const DEFAULT_PROGRAMS: KindPrograms = { claude: ["claude"], pi: ["pi"] };

/** Where the file is, under the box's home. */
export const BOX_CONFIG_PATH = ".config/shoji/box.json";
/** What a space runs when it has no agent: not an entry name. */
export const SHELL = "shell";

export interface AgentEntry {
  /** Unique on the box; what the picker, the sidebar and a space's doc call it. */
  name: string;
  kind: EntryKind;
  /** Program and arguments; null: the kind's program. */
  command: string[] | null;
  /** Set for the agent's process only; a value starting `~` is the box's home. Never logged. */
  env: Record<string, string>;
  /** Free text shown in the picker. */
  note: string | null;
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
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { agents: null, problem: `box.json is not valid JSON (${(e as Error).message})` };
  }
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
    const env: Record<string, string> = {};
    if (raw.env !== undefined) {
      if (!isRecord(raw.env)) problems.push(`${where}: env: expected an object`);
      else
        for (const [k, val] of Object.entries(raw.env)) {
          if (!VAR.test(k)) problems.push(`${where}: env: ${k} is not a variable name`);
          else if (k.startsWith("HC_") || k.startsWith("HERDR_")) problems.push(`${where}: env: ${k} is hc's own`);
          else if (typeof val !== "string") problems.push(`${where}: env.${k}: expected a string`);
          else env[k] = val;
        }
    }
    if (raw.note !== undefined && typeof raw.note !== "string") problems.push(`${where}: note: expected a string`);
    if (problems.length === before && kind) agents.push({ name, kind, command, env, note: typeof raw.note === "string" && raw.note ? raw.note : null });
  });
  if (problems.length) return { agents: null, problem: problems.map((p) => `box.json: ${p}`).join("; ") };
  return { agents, problem: null };
}

/** The entries for the kinds whose programs were found on the box (`found`: kind names), in `DETECTED_KINDS` order. */
export function detectedEntries(found: readonly string[]): AgentEntry[] {
  return DETECTED_KINDS.filter((k) => found.includes(k)).map((k) => ({ name: k, kind: k, command: null, env: {}, note: null }));
}

/** What the box offers: the file's list when it has a good one, else what was detected. Shell is always offered besides. */
export function offeredEntries(config: BoxConfig, detected: AgentEntry[]): AgentEntry[] {
  return config.agents ?? detected;
}

/** `~` or `~/…` at the start of a value is the box's home; anything else as it is. */
export function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  return value.startsWith("~/") ? home + value.slice(1) : value;
}

/** How an entry starts (through the login shell, by the adapter): its argv and the env for its process alone. */
export interface AgentStart {
  argv: string[];
  env: Record<string, string>;
}

export function startOf(entry: AgentEntry, home: string, programs: KindPrograms): AgentStart {
  const argv = entry.command ?? (entry.kind === "other" ? [] : programs[entry.kind]);
  return {
    argv: argv.map((a) => expandHome(a, home)),
    env: Object.fromEntries(Object.entries(entry.env).map(([k, v]) => [k, expandHome(v, home)])),
  };
}

/** What the window learns of an entry: never its command or env. */
export interface AgentChoice {
  name: string;
  kind: EntryKind;
  note: string | null;
  /**
   * A claude entry's latest account check (ticket 28; null until the first), for the picker and
   * the tile badge. It holds the account's email: shown in the picker, never logged or sent on.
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

/** The entry an agent tile runs: its own (`entry`, the picker's choice), else its space's; null for a shell or viewer tile. */
export function tileEntry(tile: { type: string; entry?: string }, space: { agent: string }): string | null {
  if (tile.type !== "agent") return null;
  return tile.entry ?? (space.agent === SHELL ? null : space.agent);
}

/** One row of the agent picker: the one place an entry becomes what the picker shows. */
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
