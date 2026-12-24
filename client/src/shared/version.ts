// Release versions, one way for the whole client: the update notice (which release is newer) and
// the setup screen (which build is older). Semver without build metadata: X.Y.Z, then `-` and a
// prerelease that is lower than its release (0.1.0-rc2 < 0.1.0). Prerelease identifiers compare
// as semver says: numeric ones by value and below alphanumeric ones, and more of them, the rest
// equal, is higher. One difference: an alphanumeric identifier is in natural order, its runs of
// digits by value, so rc2 < rc10 (plain semver would put rc10 first).
//
// A build id that isn't a release (a checkout's `1f3916f-20261224T193522Z`, `dev`) is no version:
// it parses to null, so it is never older or newer than anything. Pure.

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** The prerelease's dot-separated identifiers; none for a release. */
  pre: string[];
}

const NUM = "(0|[1-9]\\d*)";
const IDENT = "[0-9A-Za-z-]+";
const PRE = `(?:-(${IDENT}(?:\\.${IDENT})*))?`;
const WITH_V = new RegExp(`^v${NUM}\\.${NUM}\\.${NUM}${PRE}$`);
const V_OPTIONAL = new RegExp(`^v?${NUM}\\.${NUM}\\.${NUM}${PRE}$`);

/**
 * `v1.2.3-rc.1` (or `1.2.3-rc.1`) read; null when it isn't a version. `requireV`: only a release
 * tag, as build ids and git tags are written, counts (`0.1.0` is null).
 */
export function parseVersion(s: string, opts: { requireV?: boolean } = {}): Version | null {
  const m = (opts.requireV ? WITH_V : V_OPTIONAL).exec(s);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split(".") : [] };
}

const sign = (n: number): -1 | 0 | 1 => (n < 0 ? -1 : n > 0 ? 1 : 0);
const numeric = (s: string) => /^\d+$/.test(s);

/** Runs of digits by value, other runs as text: `rc2` < `rc10`. */
function natural(a: string, b: string): -1 | 0 | 1 {
  const ra = a.match(/\d+|\D+/g) ?? [];
  const rb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
    const x = ra[i]!;
    const y = rb[i]!;
    if (x === y) continue;
    if (numeric(x) && numeric(y)) return sign(Number(x) - Number(y));
    return x < y ? -1 : 1;
  }
  return sign(ra.length - rb.length);
}

function preIdentifier(a: string, b: string): -1 | 0 | 1 {
  if (numeric(a) && numeric(b)) return sign(Number(a) - Number(b));
  if (numeric(a) !== numeric(b)) return numeric(a) ? -1 : 1;
  return natural(a, b);
}

/** -1, 0 or 1 as `a` is older than, the same as, or newer than `b`. */
export function compareVersions(a: Version, b: Version): -1 | 0 | 1 {
  for (const k of ["major", "minor", "patch"] as const) if (a[k] !== b[k]) return sign(a[k] - b[k]);
  // No prerelease is higher than any.
  if (a.pre.length === 0 || b.pre.length === 0) return sign(b.pre.length - a.pre.length);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const c = preIdentifier(a.pre[i]!, b.pre[i]!);
    if (c) return c;
  }
  return sign(a.pre.length - b.pre.length);
}
