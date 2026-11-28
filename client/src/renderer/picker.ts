// The agent picker (ticket 21; Ctrl+B A, and `a` in a shell space): which of the box's agent
// entries (ticket 27) a new tile runs. The keys are `keys/picker.ts`; each row is `agentRow`
// (`space/agents.ts`, the one place an entry becomes a row); this is its popup over the tiles.
// main.ts opens it for the shown space and, while it is open, feeds it every key.
import type { KeyPress } from "../keys/keymap";
import { openPicker, pickerKey, type PickerState } from "../keys/picker";
import { agentRow, type AgentChoice } from "../space/agents";
import { popup } from "./popups";
import { el } from "./sidebar";

/** How often an open picker redraws its rows (their age text is in minutes). */
const AGE_TICK_MS = 30_000;

export interface AgentPickerHooks {
  /** An entry (by name) was chosen for the space (key) the picker was opened for. */
  chosen(agent: string, space: string): void;
  /** It closed, chosen or not: the keyboard goes back to the tiles. */
  closed(): void;
}

export class AgentPicker {
  /** While open: its state over entry names, the entries, the space (key) it adds the tile to, and that space's own entry. */
  private now: { state: PickerState<string>; choices: readonly AgentChoice[]; space: string; own: string | null } | null = null;
  /** While open: redraws the rows now and then, so an account line's "checked N min ago" keeps up. */
  private tick: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: AgentPickerHooks,
  ) {}

  get open(): boolean {
    return this.now !== null;
  }

  /** Opens it for `space` (key) over the box's entries (not empty), whose own is `own`, on the first entry other than that. */
  show(space: string, choices: readonly AgentChoice[], own: string | null): void {
    const names = choices.map((c) => c.name);
    this.now = { state: openPicker(names, names.find((n) => n !== own)), choices, space, own };
    this.render();
    if (this.tick === null) this.tick = setInterval(() => this.render(), AGE_TICK_MS);
    this.root.hidden = false;
    // Like the help: viewer views under it step aside.
    popup(this.root, true);
  }

  /**
   * The box's entries again while open (an account check came in, ticket 28): the rows are drawn
   * anew if the same entries are listed; otherwise it stays as it was opened.
   */
  refresh(choices: readonly AgentChoice[]): void {
    const now = this.now;
    if (!now || choices.map((c) => c.name).join("\n") !== now.choices.map((c) => c.name).join("\n")) return;
    now.choices = choices;
    this.render();
  }

  close(): void {
    if (!this.now) return;
    this.now = null;
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
    this.root.hidden = true;
    popup(this.root, false);
    this.hooks.closed();
  }

  press(k: KeyPress): void {
    if (!this.now) return;
    const r = pickerKey(this.now.state, k);
    this.now.state = r.state;
    if (r.outcome.type === "moved") this.render();
    else if (r.outcome.type === "cancelled") this.close();
    else if (r.outcome.type === "chosen") this.pick(r.outcome.item);
  }

  private pick(agent: string): void {
    const space = this.now?.space;
    this.close();
    if (space !== undefined) this.hooks.chosen(agent, space);
  }

  private render(): void {
    const now = this.now;
    if (!now) return;
    const items = now.choices.map((choice, i) => {
      const row = agentRow(choice);
      const selected = String(i === now.state.index);
      const item = el(
        "li",
        { "data-testid": "agent-picker-item", "data-kind": choice.kind, "data-name": row.name, "data-selected": selected, role: "option", "aria-selected": selected },
        el("span", { class: "key" }, row.name[0]!),
        el("span", { class: "name" }, row.name),
        ...(row.kind ? [el("span", { class: "kind", "data-testid": "agent-picker-kind" }, row.kind)] : []),
        ...row.details.map((d) => el("span", { class: "detail", "data-testid": "agent-picker-detail" }, d)),
        ...(row.name === now.own ? [el("span", { class: "own" }, "this space's")] : []),
      );
      item.onclick = () => this.pick(row.name);
      return item;
    });
    this.root.replaceChildren(el("h2", {}, "New agent tile"), el("ul", { role: "listbox" }, ...items), el("p", {}, "↑↓ or a first letter, Enter to start, Esc to cancel"));
  }
}
