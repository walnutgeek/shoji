// The boxes one client is connected to (ticket 18), and the window's state across them. Pure: no
// Electron, DOM or hc. Each box keeps its own connection, doc, gateway and per-client layout; a
// space belongs to one box, so spaces and tiles are addressed by box and id (`refKey`).
import { SHELL, type Space, type SpaceAgent } from "./doc";

/** The box a client reaches when nothing else is asked for: hc on this machine. */
export const DEFAULT_BOX = "local";

/** Whether the box is hc on this machine rather than an ssh host. */
export function isLocal(box: string): boolean {
  return box === DEFAULT_BOX;
}

/**
 * A space or tile anywhere in the window: `box/id`. A box name never holds a `/`
 * (`checkBoxName`), so the first one splits it.
 */
export function refKey(box: string, id: string): string {
  return `${box}/${id}`;
}

export function splitRef(key: string): { box: string; id: string } {
  const i = key.indexOf("/");
  return { box: key.slice(0, i), id: key.slice(i + 1) };
}

/** `SHOJI_BOX`: a comma list of boxes (dev and tests), or null when unset or blank. */
export function parseBoxList(v: string | undefined): string[] | null {
  const list = [...new Set((v ?? "").split(",").map((b) => b.trim()).filter(Boolean))];
  return list.length > 0 ? list : null;
}

/** The boxes a client starts with: `SHOJI_BOX` if set, else those remembered, else `local`. */
export function startingBoxes(env: string | undefined, remembered: string[] | null): string[] {
  return parseBoxList(env) ?? remembered ?? [DEFAULT_BOX];
}

/**
 * A box name as typed in "+ box" (GLOSSARY: Box): a host from your ssh config (`oma`,
 * `me@oma.lan`, an alias) or `local`. Refuses what can't be a host: blanks, `/` and `,` (the address and list separators),
 * and a leading `-`, which ssh would read as an option.
 */
export function checkBoxName(name: string): string {
  const n = name.trim();
  if (!n) throw new Error("a box needs a name: a host from your ssh config, or local");
  if (/[\s/,]/.test(n)) throw new Error(`${JSON.stringify(n)} isn't a box name: a host from your ssh config, or local`);
  if (n.startsWith("-")) throw new Error(`a box can't start with -: ${n}`);
  return n;
}

/** The list with `name` added at the end (the order added is the sidebar's). */
export function addBox(list: readonly string[], name: string): string[] {
  const n = checkBoxName(name);
  if (list.includes(n)) throw new Error(`${n} is already here`);
  return [...list, n];
}

export function removeBox(list: readonly string[], name: string): string[] {
  return list.filter((b) => b !== name);
}

/**
 * What a client remembers across runs, beside each box's layout file: the boxes in the order
 * added (null: never set, so `local`), which are collapsed, and per box the directory the new
 * space form starts at (the parent of the last space made there) and its last known spaces.
 */
export interface ClientPrefs {
  boxes: string[] | null;
  collapsed: string[];
  lastDir: Record<string, string>;
  /** Per box: the agent choice of the last space made there from here (ticket 21), where the form starts. */
  lastAgent: Record<string, SpaceAgent>;
  /** Per box: its spaces as last seen, listed greyed while it can't be reached (at startup too). */
  known: Record<string, KnownSpace[]>;
}

/** A space as last seen on its box: enough for its sidebar row, no tiles. */
export type KnownSpace = Pick<Space, "id" | "dir" | "project" | "agent" | "name">;

export function knownSpaces(spaces: readonly KnownSpace[]): KnownSpace[] {
  return spaces.map((s) => ({ id: s.id, dir: s.dir, project: s.project, agent: s.agent, ...(s.name ? { name: s.name } : {}) }));
}

function parseKnown(v: unknown): KnownSpace[] | null {
  if (!Array.isArray(v)) return null;
  const str = (x: unknown) => typeof x === "string";
  const ok = (s: Record<string, unknown>) => str(s.id) && str(s.dir) && str(s.project) && str(s.agent) && (s.name === undefined || str(s.name));
  return knownSpaces(v.filter((s): s is KnownSpace => typeof s === "object" && s !== null && ok(s as Record<string, unknown>)));
}

export function parsePrefs(raw: unknown): ClientPrefs {
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null);
  const lastDir: Record<string, string> = {};
  if (typeof o.lastDir === "object" && o.lastDir !== null) for (const [k, v] of Object.entries(o.lastDir)) if (typeof v === "string") lastDir[k] = v;
  const lastAgent: Record<string, SpaceAgent> = {};
  if (typeof o.lastAgent === "object" && o.lastAgent !== null) for (const [k, v] of Object.entries(o.lastAgent)) if (typeof v === "string" && v) lastAgent[k] = v;
  const known: Record<string, KnownSpace[]> = {};
  if (typeof o.known === "object" && o.known !== null) {
    for (const [k, v] of Object.entries(o.known)) {
      const list = parseKnown(v);
      if (list) known[k] = list;
    }
  }
  return { boxes: strings(o.boxes), collapsed: strings(o.collapsed) ?? [], lastDir, lastAgent, known };
}

/**
 * What the new space form's agent choice starts at on a box, of what it `offered` (its entries,
 * then shell): its last choice there while still offered, else the first entry.
 */
export function defaultAgent(remembered: SpaceAgent | undefined, offered: readonly SpaceAgent[]): SpaceAgent {
  return remembered && offered.includes(remembered) ? remembered : (offered[0] ?? SHELL);
}

/** The directory holding `dir`, with a trailing `/` so completion carries on from it. */
export function parentDir(dir: string): string {
  const d = dir.replace(/\/+$/, "");
  const i = d.lastIndexOf("/");
  return i <= 0 ? "/" : `${d.slice(0, i)}/`;
}

/** Where the new space form starts on a box: as remembered, else beside its last space, else `~/`. */
export function defaultDir(remembered: string | undefined, spaces: readonly { dir: string }[]): string {
  if (remembered) return remembered;
  const last = spaces[spaces.length - 1];
  return last ? parentDir(last.dir) : "~/";
}

/** A box as the window lists it. */
export interface BoxSpaces {
  box: string;
  collapsed: boolean;
  spaces: readonly { id: string }[];
}

/** The spaces you can see, top to bottom (collapsed boxes skipped): what `Ctrl+B 1–9` and `n`/`p` count. */
export function visibleSpaces(boxes: readonly BoxSpaces[]): string[] {
  return boxes.flatMap((b) => (b.collapsed ? [] : b.spaces.map((s) => refKey(b.box, s.id))));
}

/** The space to show: the one chosen while it exists (in a collapsed box too), else the first you can see, else any. */
export function pickShown(boxes: readonly BoxSpaces[], chosen: string | null): string | null {
  const all = boxes.flatMap((b) => b.spaces.map((s) => refKey(b.box, s.id)));
  if (chosen && all.includes(chosen)) return chosen;
  return visibleSpaces(boxes)[0] ?? all[0] ?? null;
}
