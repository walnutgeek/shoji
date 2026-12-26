import { describe, expect, test } from "vitest";
import { buildsLine, checkoutBuild } from "../src/settings/builds";

describe("the builds line at the bottom of the settings", () => {
  test("a checkout's build: the tag it is after, then +commits-sha, as a checkout's CLI build id starts", () => {
    expect(checkoutBuild("v0.1.0-rc5-3-g8ea5bcd")).toBe("v0.1.0-rc5+3-8ea5bcd");
    expect(checkoutBuild("v0.1.0-0-g1234abc-dirty\n")).toBe("v0.1.0+0-1234abc-dirty");
  });

  test("a checkout with no tag to describe it by, or no git, is just a checkout", () => {
    expect(checkoutBuild("")).toBe("checkout");
    expect(checkoutBuild("8ea5bcd")).toBe("checkout");
  });

  test("the app's build and the CLI's, whatever state the CLI is in", () => {
    expect(buildsLine({ app: "v0.1.0", cli: { installed: true, build: "v0.1.0" }, setUp: false })).toBe("Shoji v0.1.0 · shoji CLI v0.1.0");
    expect(buildsLine({ app: "v0.1.0", cli: { installed: true, build: "v0.1.0-rc5" }, setUp: false })).toBe("Shoji v0.1.0 · shoji CLI v0.1.0-rc5");
    expect(buildsLine({ app: "v0.1.0", cli: { installed: false }, setUp: false })).toBe("Shoji v0.1.0 · shoji CLI not installed");
    expect(buildsLine({ app: "checkout", cli: { installed: true, build: null }, setUp: false })).toBe("Shoji checkout · shoji CLI (no build id)");
  });
});
