// What the drags (`drag.ts`, `edges.ts`) and the inspector share: a layer over the whole main area
// that counts as a popup (popups.ts), so a viewer tile's page (a native view above this page) shows
// its snapshot while it is up; and an Escape that closes something and reaches nothing else.
import { popup } from "./popups";

/** Puts `layer` over `parent` (the main area) and says it opened as a popup: the viewer tiles under it step aside. */
export function showOverlay(parent: HTMLElement, layer: HTMLElement): void {
  parent.append(layer);
  popup(layer, true);
}

/** Takes the layer down: the viewer tiles come back. */
export function hideOverlay(layer: HTMLElement): void {
  popup(layer, false);
  layer.remove();
}

/**
 * While `when` holds (always, without it), an Escape runs `run` and reaches nothing else.
 * Captured on the window, so it runs before xterm's textarea and never reaches a terminal.
 * Listens until `signal` aborts (for good, without one).
 */
export function onEscape(run: () => void, opts: { when?: () => boolean; signal?: AbortSignal } = {}): void {
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape" || (opts.when && !opts.when())) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run();
    },
    { capture: true, signal: opts.signal },
  );
}
