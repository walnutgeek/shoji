// The update notice (ticket 37), pure: which release is newer, how this copy was installed, the
// upgrade step for that, and whether the notice shows. The main process (`main/update-check.ts`)
// reads the latest release and the paths; the sidebar footer (`renderer/update-notice.ts`) shows it.
//
// Versions are compared as shared/version.ts does, `v` optional (app.getVersion() has none).
// GitHub's releases/latest skips prereleases, so a prerelease is only ever the version running,
// never one offered.

import { LAPTOP_INSTALL, RELEASES_URL } from "../shared/links";
import { compareVersions, parseVersion } from "../shared/version";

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

/**
 * What scripts/install.sh (laptop mode) records after it installs the app, outside the app (a
 * file inside Shoji.app would break its signature): `{"schema":1,"method":"curl","path":…,
 * "version":…}`, the path being the Shoji.app bundle on macOS, the app's directory on Linux.
 */
export interface InstallMarker {
  method: "curl";
  path: string;
  /** The release install.sh installed (`v0.1.0`), when the marker says. */
  version?: string;
}

/** The marker's text read; null for anything that isn't one (no file, garbage, another schema). */
export function parseInstallMarker(text: string): InstallMarker | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const m = v as Record<string, unknown>;
  if (m.schema !== 1 || m.method !== "curl" || typeof m.path !== "string" || !/^\/.*[^/]/.test(m.path)) return null;
  return { method: "curl", path: m.path, ...(typeof m.version === "string" ? { version: m.version } : {}) };
}

export interface InstallPaths {
  platform: string;
  /** The app's executable (`process.execPath`). */
  execPath: string;
  home: string;
  /** `$XDG_DATA_HOME`, if set: the curl install's tarball may be in `<it>/shoji` as well as ~/.local/share/shoji. */
  dataHome?: string;
  /** Whether brew has a `Caskroom/shoji` (under /opt/homebrew or /usr/local). */
  caskroom: boolean;
  /** install.sh's marker, if there is one. */
  marker?: InstallMarker | null;
  /** The running app's version (`app.getVersion()`, `v` optional). */
  version?: string;
}

/** `dir` is `parent` or below it (with `/` paths). */
const under = (path: string, dir: string) => path.startsWith(dir.endsWith("/") ? dir : `${dir}/`);

/** `path` is `dir` itself or below it. */
const within = (path: string, dir: string) => {
  const d = dir.replace(/\/+$/, "");
  return path === d || under(path, d);
};

/** The marker is about this copy: it names no version, or the one running (brew, a .dmg or a .deb over a curl install leaves it behind). */
const markerCurrent = (marker: InstallMarker, version: string | undefined) => !marker.version || !version || marker.version.replace(/^v/, "") === version.replace(/^v/, "");

/** The running app's own install: the Shoji.app bundle its executable is in (macOS), else the executable. */
function appOf(p: InstallPaths): string | null {
  if (p.platform !== "darwin") return p.execPath;
  const at = p.execPath.indexOf(".app/");
  return at < 0 ? null : p.execPath.slice(0, at + 4);
}

/**
 * install.sh's marker first: when the path it installed to holds the running app, and it names the
 * running version (or none), the curl install (also into /Applications, where the path rules would
 * say a .dmg). A marker for another version is stale: whatever replaced that install left it behind,
 * so `brew install --cask --force` over a curl install is brew from its first upgrade on. Otherwise the paths:
 * Linux: under /opt or /usr is the .deb (/opt/Shoji); under ~/.local/share/shoji (or
 * $XDG_DATA_HOME/shoji) the curl tarball.
 * macOS: Shoji.app in /Applications or ~/Applications, brew's when a Caskroom/shoji exists; else in
 * ~/Applications the curl install, in /Applications a .dmg dragged there. Anything else: unknown.
 */
export function installMethod(p: InstallPaths): InstallMethod {
  const app = appOf(p);
  if (p.marker && app && (p.platform === "darwin" || p.platform === "linux") && within(app, p.marker.path) && markerCurrent(p.marker, p.version)) return "curl";
  if (p.platform === "linux") {
    if (under(p.execPath, "/opt") || under(p.execPath, "/usr")) return "deb";
    const data = [`${p.home}/.local/share`, ...(p.dataHome ? [p.dataHome] : [])];
    if (data.some((d) => under(p.execPath, `${d}/shoji`))) return "curl";
    return "unknown";
  }
  if (p.platform === "darwin") {
    const bundle = app;
    if (!bundle) return "unknown";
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
  if (method === "curl") return { kind: "command", command: LAPTOP_INSTALL };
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
  const latest = parseVersion(s.latest);
  const current = parseVersion(s.current);
  if (!latest || !current || compareVersions(latest, current) <= 0) return null;
  // A dismissed version that can't be read dismisses nothing.
  const dismissed = s.dismissed ? parseVersion(s.dismissed) : null;
  if (dismissed && compareVersions(latest, dismissed) <= 0) return null;
  return s.latest.replace(/^v/, "");
}

/** What the sidebar footer shows: the version offered and the step for this install. */
export interface UpdateNotice {
  version: string;
  method: InstallMethod;
  step: UpgradeStep;
}
