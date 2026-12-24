// The update notice (ticket 37): which release is newer (semver, a prerelease below its release),
// how this copy was installed (from its paths), the upgrade step for that, and when the notice
// shows (dismissed until a newer version). Pure; the state file in a temp dir.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { CURL_INSTALL, compareVersions, installMethod, noticeFor, parseVersion, tagFromUrl, upgradeStep } from "../src/update/update";
import { loadUpdateState, saveUpdateState, updateStatePath } from "../src/main/update-state";
import { settingsPath } from "../src/main/settings";

describe("versions", () => {
  test("parses X.Y.Z with an optional v and prerelease; anything else is null", () => {
    expect(parseVersion("0.1.0")).toEqual({ core: [0, 1, 0], pre: [] });
    expect(parseVersion("v1.22.3-rc.2")).toEqual({ core: [1, 22, 3], pre: ["rc", "2"] });
    for (const bad of ["", "v", "1.2", "1.2.3.4", "01.2.3", "1.2.3-", "latest", "1.2.3+build"]) expect(parseVersion(bad)).toBeNull();
  });

  const lower = (a: string, b: string) => {
    expect(compareVersions(a, b)).toBeLessThan(0);
    expect(compareVersions(b, a)).toBeGreaterThan(0);
  };

  test("numbers compare as numbers, major before minor before patch", () => {
    lower("0.1.0", "0.2.0");
    lower("0.9.0", "0.10.0");
    lower("0.1.9", "0.2.0");
    lower("1.9.9", "2.0.0");
    expect(compareVersions("v0.2.0", "0.2.0")).toBe(0);
  });

  test("a prerelease is lower than its release, and higher than the release before", () => {
    lower("0.1.0-rc2", "0.1.0");
    lower("0.0.9", "0.1.0-rc2");
  });

  test("prereleases compare by identifier: numbers as numbers, below words; fewer below more", () => {
    lower("1.0.0-alpha", "1.0.0-alpha.1");
    lower("1.0.0-alpha.1", "1.0.0-alpha.beta");
    lower("1.0.0-beta.2", "1.0.0-beta.11");
    lower("1.0.0-rc1", "1.0.0-rc2");
    lower("1.0.0-1", "1.0.0-alpha");
  });

  test("a version that can't be read compares as null", () => {
    expect(compareVersions("nope", "0.1.0")).toBeNull();
    expect(compareVersions("0.1.0", "")).toBeNull();
  });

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

  test("another platform is unknown", () => {
    expect(installMethod({ platform: "win32", execPath: "C:\\Shoji\\Shoji.exe", home: "C:\\Users\\u", caskroom: false })).toBe("unknown");
  });
});

describe("the upgrade step", () => {
  const releases = "https://github.com/walnutgeek/shoji/releases";

  test("brew and curl: a command to copy", () => {
    expect(upgradeStep("brew", "0.2.0", "arm64", releases)).toEqual({ kind: "command", command: "brew upgrade --cask shoji" });
    expect(upgradeStep("curl", "0.2.0", "x64", releases)).toEqual({ kind: "command", command: CURL_INSTALL });
    expect(CURL_INSTALL).toMatch(/^curl -fsSL https:\/\/raw\.githubusercontent\.com\/walnutgeek\/shoji\/main\/scripts\/install\.sh \| (ba)?sh$/);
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
