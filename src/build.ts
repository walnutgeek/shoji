// Which build of shoji this is, and what a gateway does about another build's gateway.
//
// The build id is baked in by `scripts/build.ts` (`--define SHOJI_BUILD=...`): the release tag the
// commit is on or after, `+` the commits since it and the commit, a `-dirty` mark for uncommitted
// changes, and the build time, e.g. `v0.1.0-rc5+3-c052275-dirty-20261125T101500Z`
// (`checkoutBuildId`). The `+` keeps it from reading as a release (client/src/shared/version.ts).
// `scripts/install.sh` always rebuilds, so every install gets a new id (a rebuild of the same commit
// too: a needless gateway restart is cheap, a stale gateway isn't). A release binary's id is its tag
// (`SHOJI_BUILD` set at build time). Run from source it is `dev`.
// `SHOJI_BUILD_ID` overrides it, so tests can run gateways of different builds from one source.

declare const SHOJI_BUILD: string | undefined;

/**
 * A checkout build's id, from `git describe --tags --long --match 'v*'` (`v0.1.0-rc5-3-g8ea5bcd`;
 * "" when there is no tag to describe it by), the short commit, whether the tree has changes, and
 * the build time. Without a tag: the commit, `-dirty`, the time, as before tags were counted.
 */
export function checkoutBuildId(describe: string, commit: string, dirty: boolean, stamp: string): string {
  const m = /^(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+?)?)-(\d+)-g([0-9a-f]+)$/.exec(describe.trim());
  const rest = `${dirty ? "-dirty" : ""}-${stamp}`;
  return m ? `${m[1]}+${m[2]}-${m[3]}${rest}` : `${commit}${rest}`;
}

export const BUILD_ID: string = process.env.SHOJI_BUILD_ID || (typeof SHOJI_BUILD === "string" ? SHOJI_BUILD : "dev");

/** What `/api/health` says (older gateways report less: no `build`, `pid`, or even `home`). */
export interface Health { ok?: boolean; home?: string; build?: string; pid?: number }

/**
 * What to do about the gateway found on this home's port, as a gateway of `home` and `build`:
 * - `none`: nothing answers there, or a gateway of another home (it isn't ours to judge);
 * - `same`: this home's gateway, of this build: use it (or, as a supervisor, wait on it);
 * - `stale`: this home's gateway of another build, or one too old to report its build: replace it.
 *
 * A `dev` build (run from source) never judges another gateway stale: an agent running
 * `bun src/cli.ts show` in this repo would otherwise stop the installed gateway.
 */
export function judgeGateway(found: Health | null, home: string, build: string): "none" | "same" | "stale" {
  if (!found) return "none";
  if (found.home !== undefined && found.home !== home) return "none";
  if (build === "dev" || found.build === build) return "same";
  return "stale";
}
