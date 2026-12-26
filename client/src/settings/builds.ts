// What the bottom of the settings dialog says about this copy (#9): the app's build and the
// installed `shoji` CLI's, as their build ids are written (src/build.ts at the repo root). A
// packaged app's build is its release tag; a checkout's is the tag it is after, `+` the commits
// since and the commit, as a checkout's CLI build id starts (without its build time). Pure.

/** The two builds; null for a CLI that isn't installed, or gives no build id. */
export interface Builds {
  app: string;
  cli: { installed: false } | { installed: true; build: string | null };
  /** Whether this app has a shoji of its own to set this machine up with (a packaged app): Set up again shows. */
  setUp: boolean;
}

/**
 * A checkout's build, from `git describe --tags --long --match 'v*' --dirty`
 * (`v0.1.0-rc5-3-g8ea5bcd-dirty`): `v0.1.0-rc5+3-8ea5bcd-dirty`. Anything else (no tag, no git):
 * `checkout`.
 */
export function checkoutBuild(describe: string): string {
  const m = /^(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+?)?)-(\d+)-g([0-9a-f]+)(-dirty)?$/.exec(describe.trim());
  return m ? `${m[1]}+${m[2]}-${m[3]}${m[4] ?? ""}` : "checkout";
}

/** The line itself: `Shoji v0.1.0 · shoji CLI v0.1.0`. */
export function buildsLine(b: Builds): string {
  const cli = !b.cli.installed ? "not installed" : (b.cli.build ?? "(no build id)");
  return `Shoji ${b.app} · shoji CLI ${cli}`;
}
