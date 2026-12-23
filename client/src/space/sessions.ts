// The session an agent's terminal ran, and starting an agent in it again (#42). Claude's hook
// (src/hooks/claude-status.sh) and pi's extension (src/pi/shoji-status.ts) keep the id on their
// terminal as the hc label `shoji-session=<kind>:<id>`, which is still there once the agent has
// ended. Pure: no hc.
import type { AgentStart, EntryKind } from "./agents";

const SESSION_LABEL = "shoji-session";
/** Claude's ids are UUIDs, pi's these characters. Anything on the box can set the label, and the id goes into an argv: never an option, a path or a search. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** How each kind that keeps sessions takes one, and opens its list of them. */
const RESUME: Record<Exclude<EntryKind, "other">, { session: string; list: string }> = {
  claude: { session: "--resume", list: "--resume" },
  pi: { session: "--session", list: "--resume" },
};

/** Whether an entry of this kind has sessions to resume. */
export function resumes(kind: EntryKind | null): kind is Exclude<EntryKind, "other"> {
  return kind !== null && kind !== "other";
}

/** The session an agent of `kind` had in the terminal with these labels; null when unknown, not an id, or another kind's. */
export function sessionOf(labels: Readonly<Record<string, string>> | undefined, kind: EntryKind): string | null {
  const said = labels?.[SESSION_LABEL];
  if (!said?.startsWith(`${kind}:`)) return null;
  const id = said.slice(kind.length + 1);
  return ID.test(id) && !id.endsWith(".jsonl") ? id : null; // pi takes `x.jsonl` as a file
}

/** What to put on a terminal that resumes this session: the agent may end before it reports the id itself. */
export function sessionLabels(kind: EntryKind, id: string): Record<string, string> {
  return { [SESSION_LABEL]: `${kind}:${id}` };
}

/** An entry's start, resuming the session `id`, or opening the agent's own list of sessions when there is none. */
export function resumeStart(start: AgentStart, kind: Exclude<EntryKind, "other">, id: string | null): AgentStart {
  const how = RESUME[kind];
  return { ...start, argv: [...start.argv, ...(id === null ? [how.list] : [how.session, id])] };
}
