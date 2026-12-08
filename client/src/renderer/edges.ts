// Edge handles (predictable layout, ticket 04): a column's right edge sets its width limits, a line
// between stacked tiles their height shares (`layout/edges.ts` has the rules). While a drag is
// under way the layout follows it live on this client only (`columns` stands in for the shared
// ones); the doc is written once, when the drag ends, and Escape puts it back. A double-click on
// an edge clears the column's limits.
import { type Arrangement, type ClientState, type Column, type Row, type Screen } from "../layout/columns";
import { beginDrag, dragTo, dragWrite, handles, hitArea, reset, type Drag, type EdgeWrite, type Handle } from "../layout/edges";
import { setLimit, type LimitKind } from "../layout/width-limits";
import { hideOverlay, onEscape, showOverlay } from "./overlay";
import { el } from "./sidebar";

export interface EdgesHost {
  main: HTMLElement;
  /** The shown space's id, row, this client's state and the screen, or null with none shown. */
  space(): string | null;
  row(): Row | null;
  state(): ClientState | null;
  screen(): Screen | null;
  /** Takes this client's new state and redraws (`apply` calls `render` again). */
  show(state: ClientState): void;
  /** Lays out again from the shared row (after a drag's columns stop standing in for it). */
  refresh(): void;
  /** The one doc write a drag ends in. */
  write(space: string, w: EdgeWrite): Promise<void>;
  report(e: Error): void;
}

/** The edge and divider handles of the shown space, and the drags on them: one per window. */
export class Edges {
  private els = new Map<string, HTMLElement>();
  /** The columns shown in place of the shared ones: during a drag, and until its write is in. */
  private live: { space: string; columns: Column[] } | null = null;
  private drag: { d: Drag; space: string; columns: Column[] } | null = null;

  constructor(private host: EdgesHost) {}

  /** The columns standing in for space `id`'s shared ones while a drag shows them, else null. */
  columns(id: string): Column[] | null {
    return this.live?.space === id ? this.live.columns : null;
  }

  /** Puts a handle on each edge and divider of the arranged row; removes the rest. */
  render(arranged: Arrangement): void {
    const keep = new Set<string>();
    for (const h of handles(arranged)) {
      const key = h.kind === "edge" ? `edge:${h.column}` : `divider:${h.column}:${h.j}`;
      keep.add(key);
      let e = this.els.get(key);
      if (!e) {
        e = h.kind === "edge" ? el("div", { class: "edge", "data-testid": "edge", "data-column-id": h.column }) : el("div", { class: "divider", "data-testid": "divider", "data-column-id": h.column, "data-index": String(h.j) });
        this.els.set(key, e);
        this.host.main.append(e);
      }
      const at = hitArea(h);
      Object.assign(e.style, { left: `${at.left}px`, top: `${at.top}px`, width: `${at.width}px`, height: at.height === null ? "" : `${at.height}px` });
      const handle = h;
      e.onpointerdown = (ev) => this.begin(ev, handle, e!);
      e.ondblclick = h.kind === "edge" ? () => this.reset(handle.column) : null;
    }
    for (const [key, e] of this.els) {
      if (keep.has(key)) continue;
      e.remove();
      this.els.delete(key);
    }
  }

  private begin(ev: PointerEvent, h: Handle, handleEl: HTMLElement): void {
    if (ev.button !== 0 || this.drag) return;
    const space = this.host.space();
    const r = this.host.row();
    const s = this.host.state();
    const sc = this.host.screen();
    if (!space || !r || !s || !sc) return;
    const d = beginDrag(r, s, sc, h);
    if (!d) return;
    ev.preventDefault();
    ev.stopPropagation();
    // The handle keeps the pointer for the whole drag (so a double-click still lands on it). A
    // shield over the main area keeps the cursor, also over a viewer's page (a native view above
    // this page, which would take the pointer): it counts as a popup, so the views step aside.
    const shield = el("div", { class: `drag-shield ${h.kind === "edge" ? "col" : "row"}`, "data-testid": "drag-shield" });
    showOverlay(this.host.main, shield);
    handleEl.setPointerCapture(ev.pointerId);
    handleEl.classList.add("dragging");
    this.drag = { d, space, columns: r.columns };
    const start = h.kind === "edge" ? ev.clientX : ev.clientY;
    const listening = new AbortController();
    const done = (commit: boolean) => {
      if (listening.signal.aborted) return;
      listening.abort();
      hideOverlay(shield);
      handleEl.classList.remove("dragging");
      const drag = this.drag;
      this.drag = null;
      if (drag) this.end(drag, commit);
    };
    const on = { signal: listening.signal };
    handleEl.addEventListener(
      "pointermove",
      (m) => {
        if (!this.drag) return;
        const l = dragTo(d, (h.kind === "edge" ? m.clientX : m.clientY) - start);
        this.drag.columns = l.columns;
        this.live = { space, columns: l.columns };
        this.host.show(l.state);
      },
      on,
    );
    handleEl.addEventListener("pointerup", () => done(true), on);
    handleEl.addEventListener("pointercancel", () => done(false), on);
    handleEl.addEventListener("lostpointercapture", () => done(true), on);
    // Escape puts it back; it reaches no terminal.
    onEscape(() => done(false), on);
  }

  /** The drag ended: written once (its columns stand in until the write is in), or put back. */
  private end(drag: { d: Drag; space: string; columns: Column[] }, commit: boolean): void {
    const w = commit ? dragWrite(drag.d, drag.columns) : null;
    if (!w) {
      this.live = null;
      this.host.show(drag.d.state);
      this.host.refresh();
      return;
    }
    this.save(drag.space, drag.columns, w);
  }

  /** Clears a column's width limits (a double-click on its edge, or the inspector's reset), shown now and written to the doc. */
  reset(column: string): void {
    const space = this.host.space();
    const r = this.host.row();
    const s = this.host.state();
    const sc = this.host.screen();
    if (this.drag || !space || !r || !s || !sc) return;
    const out = reset(r, s, sc, column);
    if (!out.write) return;
    this.host.show(out.layout.state);
    this.save(space, out.layout.columns, out.write);
  }

  /**
   * Sets a column's minimum or maximum (null: clears it), typed in the inspector: shown now and
   * written to the doc, as a drag's write. One the rules refuse changes nothing (the field said why).
   */
  setLimit(column: string, which: LimitKind, value: number | null): void {
    const space = this.host.space();
    const r = this.host.row();
    const s = this.host.state();
    const sc = this.host.screen();
    if (this.drag || !space || !r || !s || !sc) return;
    const out = setLimit(r, s, sc, column, which, value);
    if ("problem" in out || !out.write) return;
    this.host.show(out.layout.state);
    this.save(space, out.layout.columns, out.write);
  }

  private save(space: string, columns: Column[], w: EdgeWrite): void {
    const live = { space, columns };
    this.live = live;
    this.host.refresh();
    const settled = () => {
      if (this.live !== live) return;
      this.live = null;
      this.host.refresh();
    };
    this.host.write(space, w).then(settled, (e: Error) => {
      settled();
      this.host.report(e);
    });
  }
}
