// Terminal links to box servers (ticket 49, ADR 0007): which clicked links are a server an agent
// started on the terminal's box, so they open as a box server tab in a viewer, and what the main
// process takes as the target to open there. Pure, so the renderer, main and tests share it.
//
// A terminal's http(s) link is one of three, checked in this order, on every box, `local` included:
// - artifact: a link to an artifact of the box (`artifactPath`);
// - box server: `http://` on `localhost`, `127.0.0.1` or `[::1]`, at any port but the gateway's
//   own two (`ports`, see artifact.ts). The gateway proxies it to the box's loopback over plain
//   http, so an `https://` link goes outside;
// - outside: everything else, for the everyday browser.
// A box whose gateway ports aren't known yet counts its loopback links as box servers: a link that
// can't be placed counts as box-local.
import { artifactPath } from "./artifact";

export type TerminalLink = { kind: "artifact"; path: string } | { kind: "server"; port: number; path: string } | { kind: "outside" };

/** What the viewer's `#server=` opens: the box's `port`, at `path` (with its query), labelled `label`; `url` is the link as clicked. */
export interface ServerTarget {
  port: number;
  path: string;
  label: string;
  url: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** As the viewer cuts them (`serverTarget` in the gateway's viewer). */
export const LABEL_MAX = 64;
export const URL_MAX = 2048;

/** Where a terminal link of a box whose gateway is on `ports` goes. */
export function classifyLink(url: string, ports: readonly (number | null)[]): TerminalLink {
  const path = artifactPath(url, ports);
  if (path) return { kind: "artifact", path };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: "outside" };
  }
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname) || u.username || u.password) return { kind: "outside" };
  // The URL drops a protocol's default port.
  const port = u.port ? Number(u.port) : 80;
  if (ports.includes(port)) return { kind: "outside" };
  // `//host/…` is a path on the box server, but would name another host once put after the proxy's.
  return { kind: "server", port, path: u.pathname.replace(/^\/+/, "/") + u.search };
}

/** Whether `t` is a box server target, and only one: the main process takes nothing else from the renderer to put in a viewer's `#server=`. */
export function isServerTarget(t: unknown): t is ServerTarget {
  if (typeof t !== "object" || t === null) return false;
  const { port, path, label, url } = t as Record<string, unknown>;
  return (
    Number.isInteger(port) && (port as number) >= 1 && (port as number) <= 65535 &&
    typeof path === "string" && path.startsWith("/") && !path.startsWith("//") &&
    typeof label === "string" && label.length <= LABEL_MAX &&
    typeof url === "string" && url.length <= URL_MAX
  );
}

/** The viewer fragment that opens `t`: `server=<port>&path=…&label=…&url=…`, each part but the port URI-encoded. */
export function serverFragment(t: ServerTarget): string {
  return `server=${t.port}&path=${encodeURIComponent(t.path)}&label=${encodeURIComponent(t.label)}&url=${encodeURIComponent(t.url)}`;
}
