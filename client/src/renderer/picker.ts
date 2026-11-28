// The agent picker (ticket 21; Ctrl+B A, and `a` in a shell space): which agent kind a new tile
// runs. The keys are `keys/picker.ts`; this is its popup over the tiles. main.ts opens it for the
// shown space and, while it is open, feeds it every key.
import type { KeyPress } from "../keys/keymap";
import { openPicker, pickerKey, type PickerState } from "../keys/picker";
import { AGENT_KINDS, type AgentKind } from "../space/doc";
import { popup } from "./popups";
import { el } from "./sidebar";

export interface AgentPickerHooks {
  /** A kind was chosen for the space (key) the picker was opened for. */
  chosen(kind: AgentKind, space: string): void;
  /** It closed, chosen or not: the keyboard goes back to the tiles. */
  closed(): void;
}

export class AgentPicker {
  /** While open: its state, the space (key) it adds the tile to, and that space's own kind. */
  private now: { state: PickerState<AgentKind>; space: string; own: AgentKind | null } | null = null;

  constructor(
    private readonly root: HTMLElement,
    private readonly hooks: AgentPickerHooks,
  ) {}

  get open(): boolean {
    return this.now !== null;
  }

  /** Opens it for `space` (key), whose own kind is `own`, on the first kind other than that. */
  show(space: string, own: AgentKind | null): void {
    this.now = { state: openPicker(AGENT_KINDS, AGENT_KINDS.find((k) => k !== own)), space, own };
    this.render();
    this.root.hidden = false;
    // Like the help: viewer views under it step aside.
    popup(this.root, true);
  }

  close(): void {
    if (!this.now) return;
    this.now = null;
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

  private pick(kind: AgentKind): void {
    const space = this.now?.space;
    this.close();
    if (space !== undefined) this.hooks.chosen(kind, space);
  }

  private render(): void {
    const now = this.now;
    if (!now) return;
    const items = now.state.items.map((kind, i) => {
      const selected = String(i === now.state.index);
      const item = el(
        "li",
        { "data-testid": "agent-picker-item", "data-kind": kind, "data-selected": selected, role: "option", "aria-selected": selected },
        el("span", { class: "key" }, kind[0]!),
        kind,
        ...(kind === now.own ? [el("span", { class: "own" }, "this space's")] : []),
      );
      item.onclick = () => this.pick(kind);
      return item;
    });
    this.root.replaceChildren(el("h2", {}, "New agent tile"), el("ul", { role: "listbox" }, ...items), el("p", {}, "↑↓ or a first letter, Enter to start, Esc to cancel"));
  }
}
