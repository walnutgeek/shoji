// The supervisor's and `ensureGateway`'s decision about the gateway found on this home's port, and
// a checkout build's id.
import { expect, test } from "bun:test";
import { checkoutBuildId, judgeGateway } from "../src/build";

const home = "/h/shoji";

test("nothing answering, or another home's gateway, is none of ours", () => {
  expect(judgeGateway(null, home, "b2")).toBe("none");
  expect(judgeGateway({ ok: true, home: "/other", build: "b2" }, home, "b2")).toBe("none");
});

test("this home's gateway of the same build is used and waited on", () => {
  expect(judgeGateway({ ok: true, home, build: "b2", pid: 1 }, home, "b2")).toBe("same");
});

test("this home's gateway of a different build is replaced", () => {
  expect(judgeGateway({ ok: true, home, build: "b1", pid: 1 }, home, "b2")).toBe("stale");
});

test("a gateway too old to report its build (or its home) is replaced", () => {
  expect(judgeGateway({ ok: true, home }, home, "b2")).toBe("stale");
  expect(judgeGateway({ ok: true }, home, "b2")).toBe("stale");
});

test("a gateway run from source (dev) never replaces another, so `bun src/cli.ts show` can't stop the installed one", () => {
  expect(judgeGateway({ ok: true, home, build: "b1", pid: 1 }, home, "dev")).toBe("same");
  expect(judgeGateway({ ok: true, home }, home, "dev")).toBe("same");
});

test("an installed build still replaces a dev gateway", () => {
  expect(judgeGateway({ ok: true, home, build: "dev", pid: 1 }, home, "b2")).toBe("stale");
});

test("a checkout build's id starts with the release tag it is on or after, then +commits-sha", () => {
  const stamp = "20261226T101500Z";
  expect(checkoutBuildId("v0.1.0-rc5-3-g8ea5bcd", "8ea5bcd", false, stamp)).toBe("v0.1.0-rc5+3-8ea5bcd-20261226T101500Z");
  expect(checkoutBuildId("v0.1.0-0-g1234abc", "1234abc", true, stamp)).toBe("v0.1.0+0-1234abc-dirty-20261226T101500Z");
});

test("with no release tag to describe it by (a shallow clone, no git), a checkout build's id is the commit and time", () => {
  const stamp = "20261226T101500Z";
  expect(checkoutBuildId("", "8ea5bcd", false, stamp)).toBe("8ea5bcd-20261226T101500Z");
  expect(checkoutBuildId("", "nogit", true, stamp)).toBe("nogit-dirty-20261226T101500Z");
  expect(checkoutBuildId("not-a-describe", "8ea5bcd", false, stamp)).toBe("8ea5bcd-20261226T101500Z");
});

test("`shoji --version` and `shoji version` print the build id, as `shoji build-id` does", () => {
  const cli = new URL("../src/cli.ts", import.meta.url).pathname;
  for (const args of [["build-id"], ["--version"], ["version"]]) {
    const p = Bun.spawnSync(["bun", cli, ...args], { env: { ...process.env, SHOJI_BUILD_ID: "v9.8.7" } });
    expect(p.stdout.toString()).toBe("v9.8.7\n");
    expect(p.exitCode).toBe(0);
  }
});
