// Terminal links to artifacts (ticket 45): which clicked links are a box's artifacts, so they open
// as a viewer tab instead of in the everyday browser, and what the main process takes as the path
// to open there. Pure, so the renderer, main and tests share it.
//
// An artifact's link is `http://127.0.0.1:<port>/a/<project>/<slug>/…`. Two ports mean the
// terminal's box: the one this machine reaches its gateway on (forwarded over ssh for a remote
// box), and the one the gateway listens on there, which is what `show` on the box prints. On the
// local box they are the same.

/** The gateway path of an artifact link of a box whose gateway is on one of `ports`; null for any other link. */
export function artifactPath(url: string, ports: readonly (number | null)[]): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1" || u.username || u.password) return null;
  // The URL drops a protocol's default port: 80 is never a gateway's anyway.
  const port = Number(u.port);
  if (!port || !ports.includes(port)) return null;
  return isArtifactPath(u.pathname) ? u.pathname : null;
}

/**
 * Whether `path` is a gateway artifact path, `/a/<project>/<slug>/…`, and only a path: the main
 * process takes nothing else from the renderer to put in a viewer's `#open=`.
 */
export function isArtifactPath(path: unknown): path is string {
  if (typeof path !== "string" || !path.startsWith("/a/")) return false;
  let u: URL;
  try {
    u = new URL(path, "http://gateway.invalid");
  } catch {
    return false;
  }
  // Nothing that resolves elsewhere (`//host`, `..`), and no query or fragment of its own.
  if (u.origin !== "http://gateway.invalid" || u.pathname !== path || u.search || u.hash) return false;
  const parts = path.split("/");
  return !!parts[2] && !!parts[3];
}

/** The viewer fragment (without its `#`) that opens the artifact at `path`. */
export function openFragment(path: string): string {
  return `open=${encodeURIComponent(path)}`;
}

/** A viewer's page URL with its fragment set to `fragment` (one of the checked ones above). */
export function withFragment(url: string, fragment: string): string {
  return `${withoutFragment(url)}#${fragment}`;
}

/** `url` without its fragment: a viewer's page is the same page whatever its fragment says. */
export function withoutFragment(url: string): string {
  const i = url.indexOf("#");
  return i < 0 ? url : url.slice(0, i);
}
