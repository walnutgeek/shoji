// The update notice (ticket 37), pure: which release is newer, how this copy was installed, the
// upgrade step for that, and whether the notice shows. The main process (`main/update-check.ts`)
// reads the latest release and the paths; the sidebar footer (`renderer/update-notice.ts`) shows it.
//
// Versions are semver without build metadata, `v` optional: X.Y.Z, then `-` and a prerelease that
// is lower than its release (0.1.0-rc2 < 0.1.0). GitHub's releases/latest skips prereleases, so a
// prerelease is only ever the version running, never one offered.

/** The curl install's one-liner (scripts/install.sh, laptop mode), here once so a change of shell is one edit. */
export const CURL_INSTALL = "curl -fsSL https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh | sh";

/** The releases page every link is under; `SHOJI_RELEASES_URL` points elsewhere (tests), as for scripts/install.sh. */
export const RELEASES_URL = "https://github.com/walnutgeek/shoji/releases";

export interface Version {
  core: [number, number, number];
  pre: string[];
}

const NUM = "(0|[1-9]\\d*)";
const IDENT = "[0-9A-Za-z-]+";
const VERSION = new RegExp(`^v?${NUM}\\.${NUM}\\.${NUM}(?:-(${IDENT}(?:\\.${IDENT})*))?$`);

/** `v1.2.3-rc.1` read; null when it isn't a version. */
export function parseVersion(s: string): Version | null {
  const m = VERSION.exec(s);
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split(".") : [] };
}

const isNum = (id: string) => /^\d+$/.test(id);

function comparePre(a: string[], b: string[]): number {
  // No prerelease is higher than any.
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    if (isNum(x) && isNum(y)) return Number(x) - Number(y);
    if (isNum(x) !== isNum(y)) return isNum(x) ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

/** Below zero when `a` is older than `b`, zero when the same, above when newer; null when either isn't a version. */
export function compareVersions(a: string, b: string): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  return comparePre(x.pre, y.pre);
}

/** The tag `releases/latest` redirected to (its URL's last part, `v…`); null when it landed elsewhere (no release yet). */
export function tagFromUrl(url: string): string | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const last = path.split("/").filter(Boolean).at(-1) ?? "";
  return /^v\d/.test(last) ? last : null;
}

/** How this copy was installed, and so how it is upgraded. */
export type InstallMethod = "brew" | "deb" | "curl" | "dmg" | "unknown";

export interface InstallPaths {
  platform: string;
  /** The app's executable (`process.execPath`). */
  execPath: string;
  home: string;
  /** `$XDG_DATA_HOME`, if set: the curl install's tarball may be in `<it>/shoji` as well as ~/.local/share/shoji. */
  dataHome?: string;
  /** Whether brew has a `Caskroom/shoji` (under /opt/homebrew or /usr/local). */
  caskroom: boolean;
}

/** `dir` is `parent` or below it (with `/` paths). */
const under = (path: string, dir: string) => path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

/**
 * Linux: under /opt or /usr is the .deb (/opt/Shoji); under ~/.local/share/shoji (or
 * $XDG_DATA_HOME/shoji) the curl tarball.
 * macOS: Shoji.app in /Applications or ~/Applications, brew's when a Caskroom/shoji exists; else in
 * ~/Applications the curl install, in /Applications a .dmg dragged there. Anything else: unknown.
 */
export function installMethod(p: InstallPaths): InstallMethod {
  if (p.platform === "linux") {
    if (under(p.execPath, "/opt") || under(p.execPath, "/usr")) return "deb";
    const data = [`${p.home}/.local/share`, ...(p.dataHome ? [p.dataHome] : [])];
    if (data.some((d) => under(p.execPath, `${d}/shoji`))) return "curl";
    return "unknown";
  }
  if (p.platform === "darwin") {
    const at = p.execPath.indexOf(".app/");
    if (at < 0) return "unknown";
    const bundle = p.execPath.slice(0, at + 4);
    const system = bundle === "/Applications/Shoji.app";
    const user = bundle === `${p.home}/Applications/Shoji.app`;
    if (!system && !user) return "unknown";
    if (p.caskroom) return "brew";
    return user ? "curl" : "dmg";
  }
  return "unknown";
}

/** What to do to upgrade: a command to copy and run, or a link to open in the browser. */
export type UpgradeStep = { kind: "command"; command: string } | { kind: "link"; url: string; label: string };

/** The .deb's arch name for Node's (electron-builder names it so). */
const DEB_ARCH: Record<string, string> = { x64: "amd64", arm64: "arm64" };

export function upgradeStep(method: InstallMethod, version: string, arch: string, releases: string = RELEASES_URL): UpgradeStep {
  const base = releases.replace(/\/+$/, "");
  const tag = `v${version.replace(/^v/, "")}`;
  if (method === "brew") return { kind: "command", command: "brew upgrade --cask shoji" };
  if (method === "curl") return { kind: "command", command: CURL_INSTALL };
  const debArch = DEB_ARCH[arch];
  if (method === "deb" && debArch) return { kind: "link", url: `${base}/download/${tag}/shoji_${tag.slice(1)}_${debArch}.deb`, label: "Download the .deb" };
  return { kind: "link", url: `${base}/tag/${tag}`, label: "Open the release page" };
}

/**
 * The version the notice offers, or null for none: the latest release when it is newer than this
 * one and than the one last dismissed (so a dismiss lasts until the next newer version).
 */
export function noticeFor(s: { current: string; latest: string | null; dismissed: string | null }): string | null {
  if (!s.latest) return null;
  const newer = compareVersions(s.latest, s.current);
  if (newer === null || newer <= 0) return null;
  const past = s.dismissed ? compareVersions(s.latest, s.dismissed) : null;
  if (past !== null && past <= 0) return null;
  return s.latest.replace(/^v/, "");
}

/** What the sidebar footer shows: the version offered and the step for this install. */
export interface UpdateNotice {
  version: string;
  method: InstallMethod;
  step: UpgradeStep;
}
