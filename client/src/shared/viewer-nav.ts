// What the viewer page's preload (`src/preload/viewer.ts`) gives the gateway's viewer page as
// `window.shojiViewer` (#53): back, forward and refresh for its selected box server tab.
import type { BackForwardState } from "../viewer/back-forward";

export type NavAction = "back" | "forward" | "reload";

/** Main's word on one box server tab (by its port): where it is, and whether back and forward go anywhere. */
export interface ViewerNavState extends BackForwardState {
  port: number;
}

export interface ViewerNav {
  /** Back, forward or refresh in the selected box server tab. */
  nav(to: NavAction): void;
  /** The selected tab: a box server's port, or null for an artifact tab or none. */
  select(port: number | null): void;
  /** Main's word on a box server tab: on selecting it, and on each of its navigations. */
  onState(cb: (state: ViewerNavState) => void): void;
}
