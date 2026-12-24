// The sidebar (ticket 18): a section per box, in the order added. Its header has a collapse
// chevron, the box's name, its line's dot, its most urgent agent status (shown collapsed too),
// and "+ new space", which opens the new space form under it (one form at a time; completion
// runs on that box). A collapsed box shows "N spaces"; a box that's down says "reconnecting…" and
// greys its spaces, which stay listed with their last known names (remembered across runs, so
// also for a box that is down at startup). Under the header: the box's
// spaces (numbered across the spaces you can see, as Ctrl+B 1–9 counts them), then its unplaced
// terminals. The footer: "+ box" adds a box, "+ tile" opens the + tile dialog for the shown space, ?
// the key help, the gear the settings. The × on a box's header forgets it on this client.
import { spaceName } from "../space/doc";
import { isUnknownAgent, SHELL } from "../space/agents";
import { defaultAgent, defaultDir, refKey } from "../space/box-set";
import { mostUrgent, type Shown } from "../space/attention";
import { popup } from "./popups";
import type { BoxApi, SpaceAgent, BoxLink, BoxState, SpacesApi, SpaceView, TileStatus, UnplacedView } from "../shared/api";

/**
 * A box as the sidebar shows it. `state` is its last known one (kept while it's down); null before
 * it first answered this run. `spaces`: the state's, else those known from an earlier run (no tiles).
 */
export interface SidebarBox {
  box: string;
  link: BoxLink | null;
  state: BoxState | null;
  spaces: readonly SpaceView[];
  collapsed: boolean;
  /** Not reached until this machine is set up (`BoxList.notSetUp`): shown so, with Set up…. */
  notSetUp?: boolean;
}

export interface SidebarModel {
  boxes: SidebarBox[];
  /** The shown space's key (`box/id`). */
  shown: string | null;
  /** The number (1–9) of each space you can see, by key. */
  numbers: ReadonlyMap<string, number>;
  /** Per box: where its new space form starts (see `defaultDir`). */
  lastDir: Record<string, string>;
  /** Per box: where its new space form's agent choice starts (see `defaultAgent`). */
  lastAgent: Record<string, SpaceAgent>;
}

/** What the sidebar asks of the window. */
export interface SidebarHost {
  spaces: SpacesApi;
  boxes: BoxApi;
  /** Show this space (by key), as Ctrl+B n/p/1–9 do. */
  select(key: string): void;
  /** You add one of a box's unplaced terminals to the shown space. */
  placeTerminal(box: string, terminal: string): void;
  /** What a space's dot and badge show here. */
  spaceStatus(box: string, s: SpaceView): { shown: Shown | null; badged: boolean };
  /** The footer's "+ tile" (disabled while no space is shown) and "?". */
  newTile(): void;
  /** A box's Set up…: the setup screen. */
  setUp(): void;
  help(): void;
  report(e: Error): void;
}

interface EntryUi {
  li: HTMLElement;
  root: HTMLElement;
  dot: HTMLElement;
  flag: HTMLElement;
  name: HTMLElement;
  num: HTMLElement;
  sub: HTMLElement;
}

interface BoxUi {
  section: HTMLElement;
  chev: HTMLButtonElement;
  conn: HTMLElement;
  agg: HTMLElement;
  note: HTMLElement;
  unsetNote: HTMLElement;
  unset: HTMLElement;
  newer: HTMLElement;
  agentsProblem: HTMLElement;
  /** Where other components put their notices about the box (box-cli-notice.ts). */
  extra: HTMLElement;
  plus: HTMLButtonElement;
  count: HTMLElement;
  list: HTMLElement;
  unplaced: HTMLElement;
  unplacedTitle: HTMLElement;
  unplacedList: HTMLElement;
}

export class Sidebar {
  private readonly boxList: HTMLElement;
  private readonly boxUis = new Map<string, BoxUi>();
  private readonly entries = new Map<string, EntryUi>();
  private model: SidebarModel = { boxes: [], shown: null, numbers: new Map(), lastDir: {}, lastAgent: {} };
  /** The space (key) whose name is being edited, and the one whose removal is being asked about. */
  private renaming: string | null = null;
  private removing: string | null = null;
  /** The box whose new space form is open, if any. */
  private formBox: string | null = null;
  private readonly form: NewSpaceForm;
  private readonly addTile: HTMLButtonElement;

  constructor(nav: HTMLElement, private readonly host: SidebarHost) {
    this.boxList = nav.querySelector<HTMLElement>("#boxes")!;
    this.form = new NewSpaceForm(nav.querySelector<HTMLFormElement>("#new-space")!, host, {
      created: (box, id) => {
        this.closeForm();
        host.select(refKey(box, id));
      },
      cancelled: () => this.closeForm(),
    });
    this.addBoxUi(nav.querySelector<HTMLElement>("#add-box")!);
    this.addTile = nav.querySelector<HTMLButtonElement>("[data-testid=add-tile]")!;
    this.addTile.onclick = () => host.newTile();
    nav.querySelector<HTMLElement>("[data-testid=help-open]")!.onclick = () => host.help();
  }

  /** The box's place for notices under its header (null until it has a section). */
  slot(box: string): HTMLElement | null {
    return this.boxUis.get(box)?.extra ?? null;
  }

  /** Whether the new space form is open (on `box`, if given). */
  formOpen(box?: string): boolean {
    return this.formBox !== null && (box === undefined || this.formBox === box);
  }

  render(model: SidebarModel): void {
    this.model = model;
    this.addTile.disabled = model.shown === null;
    const goneBoxes = new Set(this.boxUis.keys());
    const goneEntries = new Set(this.entries.keys());
    model.boxes.forEach((b, i) => {
      goneBoxes.delete(b.box);
      const ui = this.boxUis.get(b.box) ?? this.makeBox(b.box);
      if (this.boxList.children[i] !== ui.section) this.boxList.insertBefore(ui.section, this.boxList.children[i] ?? null);
      this.renderBox(b, ui);
      for (const s of b.spaces) goneEntries.delete(refKey(b.box, s.id));
    });
    for (const box of goneBoxes) {
      if (this.formBox === box) this.closeForm();
      this.boxUis.get(box)!.section.remove();
      this.boxUis.delete(box);
    }
    for (const key of goneEntries) {
      this.entries.get(key)!.li.remove();
      this.entries.delete(key);
      if (this.renaming === key) this.renaming = null;
      if (this.removing === key) this.removing = null;
    }
    this.renderStatus();
  }

  /** Every space's dot and badge, and each box's status, again (after a state, or after you looked at a tile). */
  renderStatus(): void {
    for (const b of this.model.boxes) {
      const shown: (Shown | null)[] = [];
      for (const s of b.spaces) {
        const st = this.host.spaceStatus(b.box, s);
        shown.push(st.shown);
        const e = this.entries.get(refKey(b.box, s.id));
        if (!e) continue;
        e.dot.dataset.status = st.shown ?? "";
        e.dot.title = st.shown ? `${st.shown}${st.shown === "done" ? " (finished while you weren't looking)" : ""}` : "";
        e.flag.dataset.badged = String(st.badged);
        e.flag.textContent = st.badged ? "⚑" : "";
      }
      const ui = this.boxUis.get(b.box);
      if (!ui) continue;
      const agg = mostUrgent(shown);
      ui.agg.dataset.status = agg ?? "";
      ui.agg.title = agg ? `Most urgent on ${b.box}: ${agg}` : "";
    }
  }

  /** Opens the new space form under the box's header, closing one open elsewhere. */
  openForm(box: string): void {
    const ui = this.boxUis.get(box);
    const b = this.model.boxes.find((x) => x.box === box);
    if (!ui || !b) return;
    this.formBox = box;
    ui.plus.setAttribute("aria-expanded", "true");
    for (const [other, o] of this.boxUis) if (other !== box) o.plus.setAttribute("aria-expanded", "false");
    ui.section.querySelector(".box")!.after(this.form.el);
    const offered = offeredAgents(b);
    this.form.open(box, defaultDir(this.model.lastDir[box], b.spaces), offered, defaultAgent(this.model.lastAgent[box], offered));
  }

  closeForm(): void {
    if (this.formBox) this.boxUis.get(this.formBox)?.plus.setAttribute("aria-expanded", "false");
    this.formBox = null;
    this.form.close();
  }

  private renderBox(b: SidebarBox, ui: BoxUi): void {
    const unset = b.notSetUp === true;
    const down = !unset && b.link?.link === "reconnecting";
    const spaces = b.spaces;
    // Greyed while down, not set up, and while only known from an earlier run (not reached yet).
    const offline = down || unset || !b.state;
    const link = unset ? "not-set-up" : (b.link?.link ?? "");
    ui.section.dataset.collapsed = String(b.collapsed);
    ui.section.dataset.link = link;
    ui.chev.textContent = b.collapsed ? "▸" : "▾";
    ui.chev.setAttribute("aria-expanded", String(!b.collapsed));
    ui.chev.title = b.collapsed ? `Show ${b.box}'s spaces` : `Hide ${b.box}'s spaces`;
    ui.conn.dataset.link = link;
    ui.conn.title = unset ? "Not set up on this machine" : down ? `Reconnecting to ${b.box}${b.link?.problem ? ` (${b.link.problem})` : ""}` : b.link?.link === "connected" ? "Connected" : "";
    ui.note.hidden = !down;
    ui.unsetNote.hidden = !unset;
    ui.unset.hidden = !unset;
    // While down, its statuses are stale: the note says what matters.
    ui.agg.hidden = down;
    ui.note.title = b.link?.problem ?? "";
    // A doc saved by a newer Shoji: this client writes nothing to it (ticket 21), so it says why.
    const newer = b.state?.newerDoc === true;
    ui.newer.hidden = !newer;
    // A box.json that can't be used (ticket 27): what's wrong with it; its agents are detected meanwhile.
    const problem = b.state?.agentsProblem ?? null;
    ui.agentsProblem.hidden = !problem;
    ui.agentsProblem.textContent = problem ? `${problem} (using the agents found on ${b.box} instead)` : "";
    if (this.form.openOn === b.box) {
      const offered = offeredAgents(b);
      this.form.reoffer(offered, defaultAgent(this.model.lastAgent[b.box], offered));
    }
    ui.plus.hidden = b.collapsed || down || unset || newer;
    ui.count.hidden = !b.collapsed;
    ui.count.textContent = `${spaces.length} space${spaces.length === 1 ? "" : "s"}`;
    ui.list.hidden = b.collapsed;
    if ((b.collapsed || down || unset) && this.formBox === b.box) this.closeForm();

    spaces.forEach((s, i) => {
      const key = refKey(b.box, s.id);
      const e = this.entries.get(key) ?? this.makeEntry(b.box, s.id);
      const n = this.model.numbers.get(key);
      e.num.textContent = n ? String(n) : "";
      if (this.renaming !== key) e.name.textContent = spaceName(s);
      const agent = unknownAgent(b, s) ? `unknown agent ${s.agent}` : s.agent;
      e.sub.textContent = s.name ? `${agent} · ${s.project}` : agent;
      e.root.title = s.dir;
      e.root.dataset.offline = String(offline);
      e.root.dataset.selected = String(key === this.model.shown);
      if (key === this.model.shown) e.root.setAttribute("aria-current", "true");
      else e.root.removeAttribute("aria-current");
      this.renderRemoval(b.box, s, e);
      // Moved only when out of place: moving a node takes the keyboard focus away from it.
      if (ui.list.children[i] !== e.li) ui.list.insertBefore(e.li, ui.list.children[i] ?? null);
    });
    ui.list.querySelector(".empty")?.remove();
    // Not set up: its notice says it all.
    if (spaces.length === 0 && !unset) ui.list.append(el("li", { class: "empty" }, b.state ? "No spaces yet." : down ? "Not reached yet." : "Connecting…"));
    this.renderUnplaced(b, ui);
  }

  private makeBox(box: string): BoxUi {
    const chev = el("button", { type: "button", class: "chev", "data-testid": "box-collapse" }) as HTMLButtonElement;
    const conn = el("span", { class: "conn", "data-testid": "box-link", "data-link": "" });
    const agg = el("span", { class: "dot agg", "data-testid": "box-status", "data-status": "" });
    const note = el("span", { class: "note", "data-testid": "box-reconnecting-note" }, "reconnecting…");
    const unsetNote = el("span", { class: "note unset", "data-testid": "box-not-set-up-note" }, "not set up");
    unsetNote.hidden = true;
    const name = el("span", { class: "bname" }, conn, el("span", { class: "label", "data-testid": "box-name" }, box), agg, note, unsetNote);
    const plus = el("button", { type: "button", class: "plus", "data-testid": "new-space-open", title: `New space on ${box}`, "aria-expanded": "false" }, "+ new space") as HTMLButtonElement;
    const count = el("span", { class: "count", "data-testid": "box-count" });
    const forget = el("button", { type: "button", class: "forget", "data-testid": "box-forget", title: `Forget ${box} on this client (nothing on it is touched)` }, "×");
    const header = el("div", { class: "box", "data-testid": "box-header" }, chev, name, plus, count, forget);
    const list = el("ol", { class: "space-list", "data-testid": "space-list" });
    const unplacedTitle = el("h2", {});
    const unplacedList = el("ul", {});
    const unplaced = el("section", { class: "unplaced", "data-testid": "unplaced" }, unplacedTitle, unplacedList);
    unplaced.hidden = true;
    const newer = el("div", { class: "box-notice", "data-testid": "box-newer-doc", role: "status" }, "This box's spaces were saved by a newer Shoji: update this client");
    newer.hidden = true;
    const agentsProblem = el("div", { class: "box-notice", "data-testid": "box-agents-problem", role: "status" });
    agentsProblem.hidden = true;
    // This machine isn't set up (a first run, after Not now): the box isn't reached, and says why.
    const setUp = el("button", { type: "button", "data-testid": "box-setup", title: "Open the setup screen" }, "Set up…") as HTMLButtonElement;
    setUp.onclick = () => this.host.setUp();
    const unset = el("div", { class: "box-notice box-unset", "data-testid": "box-not-set-up", role: "status" }, el("span", {}, "Shoji isn't set up on this machine yet."), setUp);
    unset.hidden = true;
    const extra = el("div", { class: "box-extra" });
    const section = el("section", { class: "box-section", "data-testid": "box", "data-box": box }, header, unset, newer, agentsProblem, extra, list, unplaced);
    chev.onclick = () => {
      const b = this.model.boxes.find((x) => x.box === box);
      if (b) this.host.boxes.setCollapsed(box, !b.collapsed);
    };
    plus.onclick = () => (this.formBox === box ? this.closeForm() : this.openForm(box));
    forget.onclick = () => void this.host.boxes.remove(box).catch((e: Error) => this.host.report(e));
    const ui: BoxUi = { section, chev, conn, agg, note, unsetNote, unset, newer, agentsProblem, extra, plus, count, list, unplaced, unplacedTitle, unplacedList };
    this.boxUis.set(box, ui);
    return ui;
  }

  // --- Unplaced: the box's terminals in no space and with no parent in one (its doc's list) ------

  /** One row per unplaced terminal; + adds it to the shown space (if that is on this box), next to the focused tile, as yours. */
  private renderUnplaced(b: SidebarBox, ui: BoxUi): void {
    const list: UnplacedView[] = b.state?.unplaced ?? [];
    ui.unplaced.hidden = list.length === 0 || b.collapsed;
    ui.unplacedTitle.textContent = this.model.boxes.length > 1 ? `Unplaced on ${b.box}` : "Unplaced";
    const shown = this.model.shown && this.model.shown.startsWith(`${b.box}/`) ? b.state?.spaces.find((s) => refKey(b.box, s.id) === this.model.shown) : undefined;
    const into = shown ? spaceName(shown) : null;
    const rows = list.map((u) => {
      const add = el("button", { type: "button", class: "place", "data-testid": "place-terminal", title: into ? `Add to ${into}` : `Show a space on ${b.box} first` }, "+") as HTMLButtonElement;
      add.disabled = !into;
      add.onclick = () => this.host.placeTerminal(b.box, u.terminal);
      const status = statusText(u.status);
      return el(
        "li",
        { class: "unplaced", "data-testid": "unplaced-terminal", "data-terminal": u.terminal, title: `${u.label}\n${u.address}${status ? ` · ${status}` : ""}` },
        el("span", { class: "label" }, u.label),
        el("span", { class: "num" }, u.terminal),
        add,
      );
    });
    ui.unplacedList.replaceChildren(...rows);
  }

  // --- A space's entry ---------------------------------------------------------------------------

  private makeEntry(box: string, id: string): EntryUi {
    const key = refKey(box, id);
    const name = el("span", { class: "name", "data-testid": "space-name" });
    const num = el("span", { class: "num", title: "Ctrl+B and this number" });
    const remove = el("button", { class: "remove", "data-testid": "space-remove", title: "Remove space", type: "button" }, "×");
    const sub = el("span", { class: "sub" });
    // The space's most urgent agent status.
    const dot = el("span", { class: "dot", "data-testid": "space-status", "data-status": "" });
    // An agent's tile there landed folded (or will, once you look): a badge (rule 6).
    const flag = el("span", { class: "flag", "data-testid": "space-badge", "data-badged": "false", title: "An agent started a tile here" });
    const root = el("div", { class: "space", "data-testid": "space", "data-space-id": id, "data-box": box, role: "button", tabindex: "0" }, dot, name, flag, num, remove, sub);
    root.onclick = () => this.host.select(key);
    root.onkeydown = (e) => {
      if (e.target === root && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        this.host.select(key);
      }
    };
    name.ondblclick = (e) => {
      e.stopPropagation();
      this.startRename(box, id);
    };
    remove.onclick = (e) => {
      e.stopPropagation();
      this.removing = key;
      this.render(this.model);
      this.entries.get(key)?.root.querySelector<HTMLElement>("[data-testid=cancel-remove-space]")?.focus();
    };
    const e: EntryUi = { li: el("li", {}, root), root, dot, flag, name, num, sub };
    this.entries.set(key, e);
    return e;
  }

  private startRename(box: string, id: string): void {
    const key = refKey(box, id);
    const e = this.entries.get(key);
    const s = this.model.boxes.find((b) => b.box === box)?.state?.spaces.find((x) => x.id === id);
    if (!e || !s || this.renaming === key) return;
    this.renaming = key;
    const input = el("input", { "data-testid": "space-rename", value: s.name ?? s.project, spellcheck: "false", "aria-label": "Space name" }) as HTMLInputElement;
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      this.renaming = null;
      const name = input.value;
      e.name.textContent = save && name.trim() ? name.trim() : spaceName(s);
      if (save) void this.host.spaces.rename(box, id, name).catch((x: Error) => this.host.report(x));
      this.render(this.model);
    };
    input.onkeydown = (k) => {
      if (k.key === "Enter") {
        k.preventDefault();
        finish(true);
      } else if (k.key === "Escape") {
        k.preventDefault();
        finish(false);
      }
    };
    input.onblur = () => finish(true);
    input.onclick = (k) => k.stopPropagation();
    e.name.replaceChildren(input);
    input.focus();
    input.select();
  }

  /** Removing a space asks first, in its entry: it ends the space's terminals. */
  private renderRemoval(box: string, s: SpaceView, e: EntryUi): void {
    const key = refKey(box, s.id);
    const shown = e.root.querySelector(".confirm");
    if (this.removing !== key) return shown?.remove();
    const live = s.tiles.filter((t) => t.status.state === "live").length;
    const text = live === 0 ? "Remove this space?" : `End ${live} terminal${live === 1 ? "" : "s"} and remove this space?`;
    if (shown) {
      shown.querySelector("span")!.textContent = text;
      return;
    }
    const yes = el("button", { type: "button" }, "Remove");
    const no = el("button", { type: "button", "data-testid": "cancel-remove-space" }, "Keep");
    const ask = el("div", { class: "confirm", "data-testid": "confirm-remove-space" }, el("span", {}, text), yes, no);
    ask.onclick = (c) => c.stopPropagation();
    yes.onclick = () => {
      this.removing = null;
      ask.remove();
      void this.host.spaces.remove(box, s.id).catch((x: Error) => this.host.report(x));
    };
    no.onclick = () => {
      this.removing = null;
      ask.remove();
    };
    e.root.append(ask);
  }

  // --- + box ---------------------------------------------------------------------------------------

  private addBoxUi(root: HTMLElement): void {
    const open = root.querySelector<HTMLButtonElement>("[data-testid=add-box]")!;
    const form = root.querySelector<HTMLFormElement>("form")!;
    const input = form.querySelector<HTMLInputElement>("input")!;
    const error = form.querySelector<HTMLElement>(".error")!;
    const close = () => {
      form.hidden = true;
      open.hidden = false;
      input.value = "";
      error.hidden = true;
    };
    open.onclick = () => {
      open.hidden = true;
      form.hidden = false;
      input.focus();
    };
    input.onkeydown = (k) => {
      if (k.key === "Escape") {
        k.preventDefault();
        close();
      }
    };
    form.querySelector<HTMLButtonElement>("[data-testid=add-box-cancel]")!.onclick = close;
    form.onsubmit = (e) => {
      e.preventDefault();
      error.hidden = true;
      void this.host.boxes.add(input.value).then(close, (err: Error) => {
        error.textContent = remoteMessage(err);
        error.hidden = false;
      });
    };
  }
}

/** The new space form: a directory on its box (completed from there) and the agent kind. One, moved under the box it's opened for. */
class NewSpaceForm {
  private readonly dirInput: HTMLInputElement;
  private readonly dirOptions: HTMLElement;
  private readonly agentSelect: HTMLSelectElement;
  /** Whether you picked an agent since the form opened: until then, new choices bring back the box's default. */
  private picked = false;
  private readonly createButton: HTMLButtonElement;
  private readonly error: HTMLElement;
  private readonly label: HTMLElement;
  private box: string | null = null;
  /** The latest completions, and what was typed (on which box) when they were asked for. */
  private completion = { for: "\0", dirs: [] as string[] };
  private completing = 0;
  private completeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly el: HTMLFormElement,
    private readonly host: SidebarHost,
    private readonly on: { created(box: string, id: string): void; cancelled(): void },
  ) {
    this.dirInput = el.querySelector<HTMLInputElement>("#space-dir")!;
    this.dirOptions = el.querySelector<HTMLElement>("#space-dir-options")!;
    this.agentSelect = el.querySelector<HTMLSelectElement>("#space-agent")!;
    this.agentSelect.addEventListener("change", () => (this.picked = true));
    this.createButton = el.querySelector<HTMLButtonElement>("[data-testid=create-space]")!;
    this.error = el.querySelector<HTMLElement>("[data-testid=space-error]")!;
    this.label = el.querySelector<HTMLElement>("[data-testid=space-dir-label]")!;
    el.querySelector<HTMLButtonElement>("[data-testid=cancel-space]")!.onclick = () => on.cancelled();
    this.dirInput.oninput = () => {
      this.error.hidden = true;
      if (this.completeTimer) clearTimeout(this.completeTimer);
      this.completeTimer = setTimeout(() => void this.complete(this.dirInput.value), 120);
    };
    // Tab completes like a shell: as far as the choices agree. It moves on only when nothing is left to complete.
    this.dirInput.onkeydown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        return on.cancelled();
      }
      if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      const typed = this.dirInput.value;
      if (!typed) return;
      const known = this.completion.for === this.keyOf(typed);
      const dirs = this.completion.dirs;
      if (known && (dirs.length === 0 || (dirs.length === 1 && dirs[0] === typed))) return;
      e.preventDefault();
      void this.complete(typed).then((dirs) => {
        if (this.dirInput.value !== typed) return;
        const common = commonPrefix(dirs);
        if (common.length <= typed.length) return;
        this.dirInput.value = common;
        void this.complete(common);
      });
    };
    el.onsubmit = (e) => {
      e.preventDefault();
      const box = this.box;
      const dir = this.dirInput.value.trim();
      if (!box) return;
      if (!dir) return this.dirInput.focus();
      this.createButton.disabled = true;
      this.error.hidden = true;
      void host.spaces.create(box, { dir, agent: this.agentSelect.value as SpaceAgent }).then(
        (id) => {
          this.createButton.disabled = false;
          on.created(box, id);
        },
        (err: Error) => {
          this.createButton.disabled = false;
          this.error.textContent = remoteMessage(err);
          this.error.hidden = false;
        },
      );
    };
  }

  /** The agent choices: the box's entries, then shell (ticket 27); the choice is kept while still offered. */
  offer(offered: readonly SpaceAgent[], agent?: SpaceAgent): void {
    const keep = agent ?? this.agentSelect.value;
    const now = [...this.agentSelect.options].map((o) => o.value);
    if (now.length !== offered.length || now.some((v, i) => v !== offered[i])) this.agentSelect.replaceChildren(...offered.map((a) => elem("option", { value: a }, a)));
    this.agentSelect.value = offered.includes(keep) ? keep : (offered[0] ?? SHELL);
  }

  /**
   * New choices while it is open: the box's agents may arrive after the form opened with shell
   * only. Your pick is kept; with none, `fallback` (the box's default among the new choices) is.
   */
  reoffer(offered: readonly SpaceAgent[], fallback: SpaceAgent): void {
    this.offer(offered, this.picked ? undefined : fallback);
  }

  /** Whether it is open, and for which box. */
  get openOn(): string | null {
    return this.el.hidden ? null : this.box;
  }

  open(box: string, dir: string, offered: readonly SpaceAgent[], agent: SpaceAgent): void {
    if (this.box !== box) {
      this.completion = { for: "\0", dirs: [] };
      this.dirOptions.replaceChildren();
    }
    this.box = box;
    this.el.dataset.box = box;
    this.label.textContent = `Directory on ${box}`;
    this.dirInput.value = dir;
    this.picked = false;
    this.offer(offered, agent);
    this.error.hidden = true;
    this.el.hidden = false;
    popup(this.el, true);
    this.dirInput.focus();
    this.dirInput.setSelectionRange(dir.length, dir.length);
  }

  close(): void {
    this.box = null;
    this.el.hidden = true;
    popup(this.el, false);
    this.createButton.disabled = false;
  }

  private keyOf(typed: string): string {
    return `${this.box}\n${typed}`;
  }

  private complete(typed: string): Promise<string[]> {
    const box = this.box;
    if (!box) return Promise.resolve([]);
    const key = this.keyOf(typed);
    if (this.completion.for === key) return Promise.resolve(this.completion.dirs);
    const n = ++this.completing;
    return this.host.spaces.completeDir(box, typed).then(
      (dirs) => {
        if (n === this.completing && this.box === box) {
          this.completion = { for: key, dirs };
          this.dirOptions.replaceChildren(...dirs.map((d) => elem("option", { value: d })));
        }
        return dirs;
      },
      () => [],
    );
  }
}

/** Electron prefixes errors thrown in the main process; keep only what went wrong. */
export function remoteMessage(err: Error): string {
  return err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

/** The new space form's agent choices on a box: its entries, then shell (ticket 27). */
function offeredAgents(b: SidebarBox): SpaceAgent[] {
  return [...(b.state?.agents ?? []).map((a) => a.name), SHELL];
}

/** The space's agent is an entry its box no longer lists (said only once the box's entries are known). */
function unknownAgent(b: SidebarBox, s: SpaceView): boolean {
  return isUnknownAgent(s, b.state?.agents ?? null);
}

function commonPrefix(xs: string[]): string {
  if (xs.length === 0) return "";
  let p = xs[0]!;
  for (const x of xs) while (!x.startsWith(p)) p = p.slice(0, -1);
  return p;
}

export function statusText(s: TileStatus): string {
  if (s.state === "live") return "";
  if (s.state === "missing") return "gone";
  return s.exitCode === null ? (s.reason ?? "finished") : `exited ${s.exitCode}`;
}

export function el(tag: string, attrs: Record<string, string>, ...children: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}
const elem = el;
