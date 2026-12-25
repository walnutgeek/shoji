// scripts/package-client.ts: the packaged app's version is the tag the bundled binary reports.
import { expect, test } from "bun:test";
import { macArgs, macBundleVersion, versionOf } from "../scripts/package-client";

test("a tag's version is the tag without its v", () => {
  expect(versionOf("v0.1.0", "9.9.9")).toBe("0.1.0");
  expect(versionOf("v0.1.0-rc1", "9.9.9")).toBe("0.1.0-rc1");
  expect(versionOf("v1.2.3-test.4", "9.9.9")).toBe("1.2.3-test.4");
});

test("the Mac bundle's versions are the numeric part: Apple allows only digits and periods in both keys", () => {
  expect(macBundleVersion("0.1.0")).toBe("0.1.0");
  expect(macBundleVersion("0.1.0-rc1")).toBe("0.1.0");
  expect(macBundleVersion("1.2.3-test.4")).toBe("1.2.3");
});

test("no tag: package.json's version", () => {
  expect(versionOf(undefined, "0.1.0")).toBe("0.1.0");
  expect(versionOf("", "0.1.0")).toBe("0.1.0");
});

test("a build id that isn't a v<semver> tag can't version a package", () => {
  for (const id of ["abc1234-dirty-20261222T000000Z", "0.1.0", "v0.1", "v0.1.0 "]) {
    expect(() => versionOf(id, "0.1.0")).toThrow(/v<semver>/);
  }
});

test("a Mac build is ad hoc (electron-builder.yml's defaults) unless signed: then Developer ID, hardened, notarized", () => {
  expect(macArgs("0.1.0-rc4", false)).toEqual(["-c.mac.bundleShortVersion=0.1.0", "-c.mac.bundleVersion=0.1.0"]);
  const signed = macArgs("0.1.0-rc4", true);
  expect(signed.slice(0, 2)).toEqual(["-c.mac.bundleShortVersion=0.1.0", "-c.mac.bundleVersion=0.1.0"]);
  expect(signed).toContain("-c.mac.identity=Developer ID Application");
  expect(signed).toContain("-c.mac.hardenedRuntime=true");
  expect(signed).toContain("-c.mac.notarize=true");
  expect(signed).toContain("-c.dmg.sign=true");
});
