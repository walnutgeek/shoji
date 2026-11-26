// The supervisor's and `ensureGateway`'s decision about the gateway found on this home's port.
import { expect, test } from "bun:test";
import { judgeGateway } from "../src/build";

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
