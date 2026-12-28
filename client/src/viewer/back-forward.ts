// A box server tab's back and forward (#53), with no Electron. The tab is a cross-origin frame in
// the viewer page, so the page can't reach its history, and `history.back()` run in the frame would
// walk the page's whole session history, stepping back in another, hidden tab. So Electron main
// keeps one of these per box server tab (by port) and feeds it the frame's navigations.

/** What the viewer page is told about its selected box server tab. */
export interface BackForwardState {
  canBack: boolean;
  canForward: boolean;
  /** The page the tab is on; null before its first load. */
  url: string | null;
}

/** Pages a tab remembers; past it, the oldest goes. */
export const BACK_FORWARD_CAP = 50;

/** One box server tab's pages, on its own `p<port>.localhost:<gateway port>` host only. */
export class BackForward {
  private pages: string[] = [];
  private at = -1;

  constructor(
    private readonly host: string,
    private readonly cap = BACK_FORWARD_CAP,
  ) {}

  /**
   * The tab's frame is on `url` now: a full load or an in-page route change (pushState, a
   * #fragment). A new page drops those ahead and is pushed; the page it is on already (a reload, or
   * the load `back` and `forward` cause) changes nothing, nor does another host. True if it changed.
   */
  visit(url: string): boolean {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (u.protocol !== "http:" || u.host !== this.host || url === this.pages[this.at]) return false;
    this.pages = this.pages.slice(0, this.at + 1);
    this.pages.push(url);
    if (this.pages.length > this.cap) this.pages = this.pages.slice(this.pages.length - this.cap);
    this.at = this.pages.length - 1;
    return true;
  }

  /** Steps back: the page to load, or null with nowhere to go. */
  back(): string | null {
    if (this.at <= 0) return null;
    return this.pages[--this.at]!;
  }

  /** Steps forward: the page to load, or null with nowhere to go. */
  forward(): string | null {
    if (this.at >= this.pages.length - 1) return null;
    return this.pages[++this.at]!;
  }

  state(): BackForwardState {
    return { canBack: this.at > 0, canForward: this.at < this.pages.length - 1, url: this.pages[this.at] ?? null };
  }
}

/** The box server port a frame on `url` shows (`http://p<port>.localhost:<gatewayPort>/…`); null for anything else. */
export function serverPortOf(url: string, gatewayPort: number): number | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const m = /^p([0-9]{1,5})\.localhost$/.exec(u.hostname);
  if (u.protocol !== "http:" || !m || u.port !== String(gatewayPort)) return null;
  const port = Number(m[1]);
  return port >= 1 && port <= 65535 ? port : null;
}

/** The host a box server tab's frame is on: `p<port>.localhost:<gatewayPort>`. */
export function serverHost(port: number, gatewayPort: number): string {
  return `p${port}.localhost:${gatewayPort}`;
}

/**
 * Whether a frame on `from`, a box server tab's, is leaving its own host for `to`. It may not: on
 * the gateway's own origin it would be a page of the shell's origin in a frame with
 * `allow-same-origin`, and on another port's host it would be another tab's pages in this one.
 */
export function leavesBoxServer(from: string, to: string, gatewayPort: number): boolean {
  const port = serverPortOf(from, gatewayPort);
  return port !== null && serverPortOf(to, gatewayPort) !== port;
}
