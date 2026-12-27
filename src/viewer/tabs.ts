// The viewer shell's tab rules, kept out of its page so they can be tested on their own. The shell
// (shell.ts) writes each function's source into its page's script (`${fn.toString()}`), so these
// are the only copy. That is why each one stands alone: no imports, no calls to anything else in
// this file, and nothing but its own parameters, since the release build renames whatever else it
// could reach.

/** What a tab shows, as far as choosing which tab leaves is concerned. */
export type TabKind = "answered" | "plain" | "pending";

/**
 * The tab that goes to history to make room for a new one. An answered review goes first, then a
 * plain artifact, then a pending review (the one thing you still owe an answer); within each, the
 * least recently used first.
 *
 * `keep` is never the one that goes. The shell passes the selected tab when the new tab opens in
 * the background (you are using the page), so what you are looking at never disappears under you;
 * when the new tab is selected instead, it passes null, and the selected tab may go like any other.
 */
export function tabToClose<T extends { used: number }>(tabs: readonly T[], keep: T | null, kindOf: (t: T) => TabKind): T | undefined {
  const order = { answered: 0, plain: 1, pending: 2 };
  return tabs.filter((t) => t !== keep).sort((x, y) => order[kindOf(x)] - order[kindOf(y)] || x.used - y.used)[0];
}

/** The most recently used tab; on a tie, the later one in the strip. */
export function mostRecentlyUsed<T extends { used: number }>(tabs: readonly T[]): T | undefined {
  return tabs.reduce<T | undefined>((m, t) => (!m || t.used >= m.used ? t : m), undefined);
}

/** An artifact version's page on the gateway. */
export function artifactUrl(a: { project: string; slug: string; versions: number }): string {
  return "/a/" + encodeURIComponent(a.project) + "/" + encodeURIComponent(a.slug) + "/v" + a.versions + "/";
}

/**
 * The artifact a `#open=<value>` asks for, from what follows `#open=`: a gateway artifact path
 * (/a/<project>/<slug>/v<N>/...), as is or URI-encoded, or a full URL on the gateway at `here` (the
 * page's own URL). Null for anything else, another site's URL included.
 */
export function openTarget(value: string, here: string): { project: string; id: string } | null {
  let v = value;
  if (!v.startsWith("/")) { try { v = decodeURIComponent(v); } catch { return null; } }
  let u;
  try { u = new URL(v, here); } catch { return null; }
  const parts = u.pathname.split("/");
  if (u.origin !== new URL(here).origin || parts[1] !== "a" || !parts[2] || !parts[3] || !/^v[0-9]+$/.test(parts[4] || "")) return null;
  try {
    const project = decodeURIComponent(parts[2]);
    return { project, id: project + "/" + decodeURIComponent(parts[3]) };
  } catch { return null; }
}

/**
 * The box server a `#server=<value>` asks for, from what follows `#server=`:
 * `<port>&path=<path+query>&label=<box>&url=<original link>`, each part but the port URI-encoded.
 * Only the port (1-65535) is required; the path defaults to "/" and must start with one "/", the label
 * (64 characters) and url (2048) are cut to length. Null for anything else.
 */
export function serverTarget(value: string): { port: number; path: string; label: string; url: string } | null {
  const [portPart, ...rest] = value.split("&");
  if (!/^[0-9]{1,5}$/.test(portPart || "")) return null;
  const port = Number(portPart);
  if (port < 1 || port > 65535) return null;
  const parts: Record<string, string> = {};
  for (const p of rest) {
    const i = p.indexOf("=");
    const k = i < 0 ? p : p.slice(0, i);
    if (k !== "path" && k !== "label" && k !== "url") continue;
    try { parts[k] = decodeURIComponent(i < 0 ? "" : p.slice(i + 1)); } catch { return null; }
  }
  const path = parts.path ?? "/";
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  return { port, path, label: (parts.label || "localhost").slice(0, 64), url: (parts.url || "http://localhost:" + port + path).slice(0, 2048) };
}
