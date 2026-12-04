// What the window shows of a box's agent entries (tickets 27, 28) outside the picker: the shown
// space's agent by name (or "unknown agent <name>" once its box no longer lists it), the
// placeholder standing in for its agent tile then, and an agent tile's usage badge. The rules are
// `space/agents.ts` and `space/claude-account.ts`; this only draws them.
import type { BoxState, SpaceView } from "../shared/api";
import { isUnknownAgent, type AgentChoice } from "../space/agents";
import { usageBadge, type AccountReading } from "../space/claude-account";
import { el } from "./sidebar";

/** A box's agent entries (names, kinds, notes); null until its first state, or until it has read them. */
export function choicesOf(states: ReadonlyMap<string, BoxState>, box: string | null): AgentChoice[] | null {
  return box ? (states.get(box)?.agents ?? null) : null;
}

/** What the bar calls a space's agent: its entry name, or "unknown agent <name>". */
export function agentLabel(s: SpaceView, choices: readonly AgentChoice[] | null): string {
  return isUnknownAgent(s, choices) ? `unknown agent ${s.agent}` : s.agent;
}

/**
 * A space whose agent entry its box no longer lists still opens; with no agent tile left in it,
 * this stands in the main area where one would be.
 */
export class AgentMissing {
  private readonly root = el("div", { class: "reconnecting", "data-testid": "unknown-agent" }, el("span", {}, ""));

  constructor(parent: HTMLElement) {
    parent.append(this.root);
  }

  /** `space`: the shown one, on `box` with `choices`, or null while none is shown (or its box isn't read yet). */
  render(space: SpaceView | null, box: string | null, choices: readonly AgentChoice[] | null): void {
    const missing = space && !space.tiles.some((t) => t.type === "agent") && isUnknownAgent(space, choices) ? space : null;
    this.root.classList.toggle("shown", missing !== null);
    if (missing) this.root.firstElementChild!.textContent = `unknown agent ${missing.agent}: it isn't in ${box}'s box.json any more (Ctrl+B A picks another)`;
  }
}

/** An agent tile's usage badge: its entry's highest limit, while one is above 80% (`usageBadge`). Never the email. */
export function renderUsage(badgeEl: HTMLElement, account: AccountReading | null): void {
  const badge = usageBadge(account, Date.now());
  badgeEl.hidden = !badge;
  badgeEl.textContent = badge?.text ?? "";
  badgeEl.title = badge?.title ?? "";
}
