// The update notice (ticket 37): which release is newer (semver, a prerelease below its release),
// how this copy was installed (from its paths), the upgrade step for that, and when the notice
// shows (dismissed until a newer version). Pure; the state file in a temp dir.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { LAPTOP_INSTALL } from "../src/shared/links";
import { installMethod, noticeFor, parseInstallMarker, tagFromUrl, upgradeStep } from "../src/update/update";
import { installMarkerPath, loadInstallMarker, loadUpdateState, saveUpdateState, updateStatePath } from "../src/main/update-state";
import { settingsPath } from "../src/main/settings";

describe("the latest release", () => {
  test("the tag is the last part of the URL releases/latest lands on; no v tag there is null", () => {
    expect(tagFromUrl("https://github.com/walnutgeek/shoji/releases/tag/v0.2.0")).toBe("v0.2.0");
    expect(tagFromUrl("http://127.0.0.1:4000/releases/tag/v0.2.0/")).toBe("v0.2.0");
    // No release yet (only prereleases): latest lands on the releases list.
    expect(tagFromUrl("https://github.com/walnutgeek/shoji/releases")).toBeNull();
    expect(tagFromUrl("not a url")).toBeNull();
  });
});

describe("how this copy was installed", () => {
  const home = "/home/u";
  const mac = "/Users/u";
  const linux = (execPath: string, extra: Partial<Parameters<typeof installMethod>[0]> = {}) => installMethod({ platform: "linux", execPath, home, caskroom: false, ...extra });
  const darwin = (execPath: string, caskroom = false) => installMethod({ platform: "darwin", execPath, home: mac, caskroom });

  test("Linux: the .deb under /opt or /usr", () => {
    expect(linux("/opt/Shoji/shoji-app")).toBe("deb");
    expect(linux("/usr/lib/shoji/shoji-app")).toBe("deb");
  });

  test("Linux: the curl tarball under ~/.local/share/shoji (or $XDG_DATA_HOME/shoji)", () => {
    expect(linux("/home/u/.local/share/shoji/shoji-0.1.0-linux-x64/shoji-app")).toBe("curl");
    expect(linux("/data/u/shoji/app/shoji-app", { dataHome: "/data/u" })).toBe("curl");
    expect(linux("/home/u/.local/share/shoji/app/shoji-app", { dataHome: "/data/u" })).toBe("curl");
    expect(linux("/home/u/.local/share/shojiX/shoji-app")).toBe("unknown");
  });

  test("Linux: anywhere else is unknown (an unpacked tarball in ~/Downloads)", () => {
    expect(linux("/home/u/Downloads/shoji-0.1.0-linux-x64/shoji-app")).toBe("unknown");
    expect(linux("/optical/shoji-app")).toBe("unknown");
  });

  test("macOS: Shoji.app with a Caskroom/shoji is brew", () => {
    expect(darwin("/Applications/Shoji.app/Contents/MacOS/Shoji", true)).toBe("brew");
    expect(darwin("/Users/u/Applications/Shoji.app/Contents/MacOS/Shoji", true)).toBe("brew");
  });

  test("macOS: ~/Applications without brew is the curl install; /Applications is the .dmg", () => {
    expect(darwin("/Users/u/Applications/Shoji.app/Contents/MacOS/Shoji")).toBe("curl");
    expect(darwin("/Applications/Shoji.app/Contents/MacOS/Shoji")).toBe("dmg");
  });

  test("macOS: an app run from elsewhere (the mounted .dmg, Downloads) is unknown, brew or not", () => {
    expect(darwin("/Volumes/Shoji 0.1.0/Shoji.app/Contents/MacOS/Shoji", true)).toBe("unknown");
    expect(darwin("/Users/u/Downloads/Shoji.app/Contents/MacOS/Shoji")).toBe("unknown");
  });

  describe("install.sh's marker (~/.config/shoji/.install.json)", () => {
    const at = (path: string) => ({ method: "curl" as const, path });
    const darwinWith = (execPath: string, marker: ReturnType<typeof at> | null, caskroom = false) => installMethod({ platform: "darwin", execPath, home: mac, caskroom, marker });
    const linuxWith = (execPath: string, marker: ReturnType<typeof at> | null) => installMethod({ platform: "linux", execPath, home, caskroom: false, marker });

    test("macOS: the curl install into /Applications is curl, not a .dmg, when the marker names that bundle", () => {
      expect(darwinWith("/Applications/Shoji.app/Contents/MacOS/Shoji", at("/Applications/Shoji.app"))).toBe("curl");
      expect(darwinWith("/Applications/Shoji.app/Contents/MacOS/Shoji", at("/Applications/Shoji.app/"))).toBe("curl");
      expect(darwinWith("/Users/u/Applications/Shoji.app/Contents/MacOS/Shoji", at("/Users/u/Applications/Shoji.app"))).toBe("curl");
    });

    test("macOS: a marker for another bundle leaves the path rules: a .dmg in /Applications", () => {
      expect(darwinWith("/Applications/Shoji.app/Contents/MacOS/Shoji", at("/Users/u/Applications/Shoji.app"))).toBe("dmg");
      expect(darwinWith("/Applications/Shoji.app/Contents/MacOS/Shoji", at("/Applications/Shoji.app.old"))).toBe("dmg");
      expect(darwinWith("/Applications/Shoji.app/Contents/MacOS/Shoji", null)).toBe("dmg");
    });

    test("Linux: an app under the marker's path is curl, wherever that is", () => {
      expect(linuxWith("/srv/apps/shoji/app/shoji-app", at("/srv/apps/shoji/app"))).toBe("curl");
      expect(linuxWith("/home/u/Downloads/x/shoji-app", at("/srv/apps/shoji/app"))).toBe("unknown");
      expect(linuxWith("/opt/Shoji/shoji-app", at("/home/u/.local/share/shoji/app"))).toBe("deb");
    });

    // A curl install that brew --force, a .dmg or a .deb later replaced leaves the marker behind: it
    // names the version install.sh put there, so one that isn't the running version is stale.
    test("a marker for another version than the running one is stale: the path rules decide", () => {
      const app = "/Applications/Shoji.app/Contents/MacOS/Shoji";
      const was = (version: string) => ({ method: "curl" as const, path: "/Applications/Shoji.app", version });
      const run = (marker: ReturnType<typeof was>, version: string, caskroom: boolean) => installMethod({ platform: "darwin", execPath: app, home: mac, caskroom, marker, version });
      expect(run(was("v0.1.0"), "0.1.1", true)).toBe("brew");
      expect(run(was("v0.1.0"), "0.1.1", false)).toBe("dmg");
      expect(run(was("v0.1.1"), "0.1.1", true)).toBe("curl");
      expect(run(was("0.1.1"), "v0.1.1", true)).toBe("curl");
      expect(installMethod({ platform: "linux", execPath: "/srv/apps/shoji/app/shoji-app", home, caskroom: false, marker: { method: "curl", path: "/srv/apps/shoji/app", version: "v0.1.0" }, version: "0.1.1" })).toBe("unknown");
    });

    test("a marker without a version, or no running version given, still counts", () => {
      expect(darwinWith("/Applications/Shoji.app/Contents/MacOS/Shoji", at("/Applications/Shoji.app"), true)).toBe("curl");
      expect(installMethod({ platform: "darwin", execPath: "/Applications/Shoji.app/Contents/MacOS/Shoji", home: mac, caskroom: true, marker: at("/Applications/Shoji.app"), version: "0.1.1" })).toBe("curl");
    });
  });

  test("another platform is unknown", () => {
    expect(installMethod({ platform: "win32", execPath: "C:\\Shoji\\Shoji.exe", home: "C:\\Users\\u", caskroom: false })).toBe("unknown");
  });
});

describe("install.sh's marker", () => {
  test("read: its method and the path it installed to", () => {
    expect(parseInstallMarker('{"schema":1,"method":"curl","path":"/Applications/Shoji.app","version":"v0.1.0"}')).toEqual({ method: "curl", path: "/Applications/Shoji.app", version: "v0.1.0" });
    expect(parseInstallMarker('{"schema":1,"method":"curl","path":"/Applications/Shoji.app"}')).toEqual({ method: "curl", path: "/Applications/Shoji.app" });
  });

  test("garbage, another schema or method, or no absolute path: none", () => {
    for (const bad of ["", "{", "null", "[]", '"curl"', '{"schema":2,"method":"curl","path":"/a"}', '{"schema":1,"method":"brew","path":"/a"}', '{"schema":1,"method":"curl"}', '{"schema":1,"method":"curl","path":""}', '{"schema":1,"method":"curl","path":"Shoji.app"}', '{"schema":1,"method":"curl","path":"/"}']) {
      expect(parseInstallMarker(bad)).toBeNull();
    }
  });
});

describe("the upgrade step", () => {
  const releases = "https://github.com/walnutgeek/shoji/releases";

  test("brew and curl: a command to copy", () => {
    expect(upgradeStep("brew", "0.2.0", "arm64", releases)).toEqual({ kind: "command", command: "brew upgrade --cask shoji" });
    expect(upgradeStep("curl", "0.2.0", "x64", releases)).toEqual({ kind: "command", command: LAPTOP_INSTALL });
  });

  test("the .deb: its asset for this arch", () => {
    expect(upgradeStep("deb", "0.2.0", "x64", releases)).toEqual({ kind: "link", url: `${releases}/download/v0.2.0/shoji_0.2.0_amd64.deb`, label: "Download the .deb" });
    expect(upgradeStep("deb", "0.2.0", "arm64", releases)).toMatchObject({ url: `${releases}/download/v0.2.0/shoji_0.2.0_arm64.deb` });
  });

  test("the .dmg, unknown, and a .deb on an arch with none: the release page", () => {
    const page = { kind: "link", url: `${releases}/tag/v0.2.0`, label: "Open the release page" };
    expect(upgradeStep("dmg", "0.2.0", "arm64", releases)).toEqual(page);
    expect(upgradeStep("unknown", "0.2.0", "x64", releases)).toEqual(page);
    expect(upgradeStep("deb", "0.2.0", "ia32", releases)).toEqual(page);
  });
});

describe("when the notice shows", () => {
  test("only for a newer release", () => {
    expect(noticeFor({ current: "0.1.0", latest: "0.2.0", dismissed: null })).toBe("0.2.0");
    expect(noticeFor({ current: "0.1.0-rc2", latest: "0.1.0", dismissed: null })).toBe("0.1.0");
    expect(noticeFor({ current: "0.2.0", latest: "0.2.0", dismissed: null })).toBeNull();
    expect(noticeFor({ current: "0.2.0", latest: "0.1.0", dismissed: null })).toBeNull();
    expect(noticeFor({ current: "0.2.0", latest: null, dismissed: null })).toBeNull();
    expect(noticeFor({ current: "0.2.0", latest: "garbage", dismissed: null })).toBeNull();
    // Versions as shared/version.ts orders them: rc10 after rc2.
    expect(noticeFor({ current: "0.1.0-rc2", latest: "0.1.0-rc10", dismissed: null })).toBe("0.1.0-rc10");
    // A build id that isn't a version (a checkout's) is never older.
    expect(noticeFor({ current: "1f3916f-20261224T193522Z", latest: "0.2.0", dismissed: null })).toBeNull();
  });

  test("dismissed, it stays away for that version and any older one, and comes back for a newer one", () => {
    expect(noticeFor({ current: "0.1.0", latest: "0.2.0", dismissed: "0.2.0" })).toBeNull();
    expect(noticeFor({ current: "0.1.0", latest: "0.1.5", dismissed: "0.2.0" })).toBeNull();
    expect(noticeFor({ current: "0.1.0", latest: "0.2.1", dismissed: "0.2.0" })).toBe("0.2.1");
    // A dismissed version that can't be read dismisses nothing.
    expect(noticeFor({ current: "0.1.0", latest: "0.2.0", dismissed: "junk" })).toBe("0.2.0");
  });
});

describe("the state file", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), "shoji-update-"));
    dirs.push(d);
    return d;
  };

  test("lives beside the settings, under its own name", () => {
    const base = tmp();
    expect(updateStatePath(base)).toBe(join(base, ".update.json"));
    expect(updateStatePath(base)).not.toBe(settingsPath(base));
  });

  test("install.sh's marker is read from the same config dir; missing or garbage is none, silently", () => {
    const base = tmp();
    expect(installMarkerPath(base)).toBe(join(base, ".install.json"));
    expect(loadInstallMarker(base)).toBeNull();
    writeFileSync(installMarkerPath(base), "{not json");
    expect(loadInstallMarker(base)).toBeNull();
    writeFileSync(installMarkerPath(base), '{"schema":1,"method":"curl","path":"/Applications/Shoji.app","version":"v0.1.0"}\n');
    expect(loadInstallMarker(base)).toEqual({ method: "curl", path: "/Applications/Shoji.app", version: "v0.1.0" });
  });

  test("keeps the dismissed version; missing or unreadable is nothing dismissed", () => {
    const base = tmp();
    expect(loadUpdateState(base)).toEqual({ dismissed: null });
    saveUpdateState(base, { dismissed: "0.2.0" });
    expect(loadUpdateState(base)).toEqual({ dismissed: "0.2.0" });
    writeFileSync(updateStatePath(base), "{not json");
    expect(loadUpdateState(base)).toEqual({ dismissed: null });
    writeFileSync(updateStatePath(base), JSON.stringify({ dismissed: 7 }));
    expect(loadUpdateState(base)).toEqual({ dismissed: null });
  });
});
