// Dragging tiles and columns (predictable layout, spec "Dragging"; ticket 05). A tile by its title,
// a column by its grip or its spine. Where it lands is `layout/drop.ts`; this is the pointer side:
// a press becomes a drag once the pointer moves a few px (else it stays a click, which does what it
// did before), a wireframe shows the result while dragging, Escape cancels, and a drop is one call
// to the window (`DragHost`), which writes it to the doc.
// A viewer tile's page is a native view above this page, so the wireframe can't draw over it: while
// a drag is on, a layer over the whole main area counts as a popup (`popup` in popups.ts), so every
// viewer tile shows its snapshot until the drag ends.
import type { Arrangement, Row, TileDrop } from "../layout/columns";
import { columnTarget, tileTarget, type Box, type Size } from "../layout/drop";
import { popup } from "./popups";

/** What is dragged: a tile (by its title) or a column (by its grip or spine). */
export type Dragged = { kind: "tile"; tile: string } | { kind: "column"; column: string };

/** What a drag asks of the window. */
export interface DragHost {
  /** The main area, where the wireframe is drawn (in its px). */
  main: HTMLElement;
  /** The shown space's row, as arranged now, and the main area's size; null when nothing is laid out. */
  layoutNow(): { row: Row; arrangement: Arrangement; size: Size } | null;
  /** A drag began (moved past the threshold): the keyboard should come to this page, for Escape. */
  started(): void;
  /** The drag ended, dropped or cancelled. */
  ended(): void;
  dropTile(tile: string, drop: TileDrop): void;
  dropColumn(column: string, index: number): void;
}

/** How far (px) the pointer moves before a press is a drag. */
const THRESHOLD = 5;

interface Drag {
  what: Dragged;
  x0: number;
  y0: number;
  active: boolean;
  target: { drop: TileDrop } | { index: number } | null;
}

export class Drags {
  private drag: Drag | null = null;
  private readonly layer: HTMLElement;
  private readonly wire: HTMLElement;

  constructor(private readonly host: DragHost) {
    this.wire = document.createElement("div");
    this.wire.className = "wireframe";
    this.wire.dataset.testid = "wireframe";
    this.layer = document.createElement("div");
    this.layer.className = "drag-layer";
    this.layer.dataset.testid = "drag-layer";
    this.layer.append(this.wire);
    window.addEventListener("pointermove", (e) => this.move(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", () => this.cancel());
    window.addEventListener("blur", () => this.cancel());
    // Capture on the window, before xterm's textarea: Escape cancels and never reaches a terminal.
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.drag?.active || e.key !== "Escape") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.cancel();
      },
      true,
    );
  }

  /** A drag is on (past the threshold). */
  get active(): boolean {
    return !!this.drag?.active;
  }

  /** A press on a title, grip or spine: it becomes a drag if the pointer moves, else stays a click. */
  press(e: PointerEvent, what: Dragged): void {
    if (e.button !== 0) return;
    // No text selection, and the keyboard stays where it is.
    e.preventDefault();
    this.drag = { what, x0: e.clientX, y0: e.clientY, active: false, target: null };
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < THRESHOLD) return;
      d.active = true;
      this.wire.hidden = true;
      this.host.main.append(this.layer);
      document.body.classList.add("dragging");
      popup(this.layer, true);
      this.host.started();
    }
    const at = this.host.layoutNow();
    const m = this.host.main.getBoundingClientRect();
    const p = { x: e.clientX - m.left, y: e.clientY - m.top };
    let wire: Box | null = null;
    let refused = false;
    d.target = null;
    if (at && d.what.kind === "tile") {
      const t = tileTarget(at.row, at.arrangement, at.size, p, d.what.tile);
      if (t) {
        wire = t.wire;
        refused = t.refused;
        if (t.drop) d.target = { drop: t.drop };
      }
    } else if (at && d.what.kind === "column") {
      const t = columnTarget(at.row, at.arrangement, at.size, p, d.what.column);
      if (t) {
        wire = t.wire;
        d.target = { index: t.index };
      }
    }
    this.wire.hidden = !wire;
    this.wire.dataset.refused = String(refused);
    if (wire) Object.assign(this.wire.style, { left: `${wire.x}px`, top: `${wire.y}px`, width: `${wire.width}px`, height: `${wire.height}px` });
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.button !== 0) return;
    if (!d.active) {
      this.drag = null;
      return;
    }
    this.end();
    // The click that follows a drag's release is no click on what is under it.
    const swallow = (c: MouseEvent) => {
      c.stopPropagation();
      c.preventDefault();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    const t = d.target;
    if (t && "drop" in t && d.what.kind === "tile") this.host.dropTile(d.what.tile, t.drop);
    else if (t && "index" in t && d.what.kind === "column") this.host.dropColumn(d.what.column, t.index);
  }

  /** Escape, a lost pointer or the window losing focus: the drag ends with nothing changed. */
  cancel(): void {
    if (!this.drag) return;
    const was = this.drag.active;
    this.drag = null;
    if (was) this.finish();
  }

  private end(): void {
    this.drag = null;
    this.finish();
  }

  private finish(): void {
    this.layer.remove();
    document.body.classList.remove("dragging");
    popup(this.layer, false);
    this.host.ended();
  }
}
