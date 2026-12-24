// The test seams' one gate (main/checkout-seam.ts): read from a checkout only.
import { expect, test } from "vitest";
import { checkoutSeam } from "../src/main/checkout-seam";

const env = { SHOJI_UPDATE_AS: '{"version":"0.1.0"}', SHOJI_BUNDLED_SHOJI: "/tmp/shoji" };

test("a checkout reads each seam", () => {
  expect(checkoutSeam("SHOJI_UPDATE_AS", false, env)).toBe('{"version":"0.1.0"}');
  expect(checkoutSeam("SHOJI_BUNDLED_SHOJI", false, env)).toBe("/tmp/shoji");
});

test("a packaged app reads neither, whatever its environment says", () => {
  expect(checkoutSeam("SHOJI_UPDATE_AS", true, env)).toBeUndefined();
  expect(checkoutSeam("SHOJI_BUNDLED_SHOJI", true, env)).toBeUndefined();
});

test("unset or blank is undefined", () => {
  expect(checkoutSeam("SHOJI_UPDATE_AS", false, {})).toBeUndefined();
  expect(checkoutSeam("SHOJI_BUNDLED_SHOJI", false, { SHOJI_BUNDLED_SHOJI: "" })).toBeUndefined();
});
