// Release versions (shared/version.ts): one parser and one comparison for the update notice and the
// setup screen. Semver without build metadata; prerelease words in natural order (rc2 < rc10).
import { describe, expect, test } from "vitest";
import { compareVersions, parseVersion } from "../src/shared/version";

const cmp = (a: string, b: string) => compareVersions(parseVersion(a)!, parseVersion(b)!);
const lower = (a: string, b: string) => {
  expect(cmp(a, b)).toBe(-1);
  expect(cmp(b, a)).toBe(1);
};

describe("parsing", () => {
  test("X.Y.Z with an optional v and a prerelease of dot-separated identifiers", () => {
    expect(parseVersion("0.1.0")).toEqual({ major: 0, minor: 1, patch: 0, pre: [] });
    expect(parseVersion("v1.22.3-rc.2")).toEqual({ major: 1, minor: 22, patch: 3, pre: ["rc", "2"] });
    expect(parseVersion("v0.1.0-rc2")).toEqual({ major: 0, minor: 1, patch: 0, pre: ["rc2"] });
  });

  test("anything else is null", () => {
    for (const bad of ["", "v", "1.2", "v0.1", "1.2.3.4", "01.2.3", "1.2.3-", "v0.1.0-rc..1", " v0.1.0", "latest", "1.2.3+build"]) expect(parseVersion(bad)).toBeNull();
  });

  test("a build id that isn't a release tag (a checkout's, dev) is null", () => {
    for (const id of ["1f3916f-20261224T193522Z", "1f3916f-dirty-20261224T193522Z", "dev"]) {
      expect(parseVersion(id)).toBeNull();
      expect(parseVersion(id, { requireV: true })).toBeNull();
    }
  });

  test("requireV: a release tag needs its v", () => {
    expect(parseVersion("v0.1.0", { requireV: true })).toEqual({ major: 0, minor: 1, patch: 0, pre: [] });
    expect(parseVersion("0.1.0", { requireV: true })).toBeNull();
  });
});

describe("ordering", () => {
  test("by major, then minor, then patch, as numbers; the v makes no difference", () => {
    lower("0.1.0", "0.1.1");
    lower("0.1.9", "0.2.0");
    lower("0.9.0", "0.10.0");
    lower("1.9.9", "2.0.0");
    expect(cmp("v0.2.0", "0.2.0")).toBe(0);
    expect(cmp("v0.1.0-rc2", "v0.1.0-rc2")).toBe(0);
  });

  test("a prerelease is lower than its release, and higher than the release before", () => {
    lower("0.1.0-rc2", "0.1.0");
    lower("0.0.9", "0.1.0-rc2");
    lower("0.1.0", "0.1.1-rc1");
  });

  test("numeric identifiers by value, below alphanumeric ones", () => {
    lower("1.0.0-beta.2", "1.0.0-beta.11");
    lower("1.0.0-1", "1.0.0-alpha");
    lower("1.0.0-alpha.1", "1.0.0-alpha.beta");
  });

  test("words in natural order: rc2 before rc10", () => {
    lower("0.1.0-rc1", "0.1.0-rc2");
    lower("0.1.0-rc2", "0.1.0-rc10");
    lower("0.1.0-alpha", "0.1.0-beta");
    lower("0.1.0-beta", "0.1.0-rc1");
  });

  test("more identifiers, the rest equal, is higher", () => {
    lower("1.0.0-alpha", "1.0.0-alpha.1");
    lower("0.1.0-rc", "0.1.0-rc.1");
  });
});
