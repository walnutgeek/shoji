// The viewer tile's pure parts: its URL, what it may navigate to, its bounds, and its keys.
import { describe, expect, test } from "vitest";
import { idle, press, type KeyState } from "../src/keys/keymap";
import { keyPressOf, onGateway, partitionOf, viewBounds, viewerUrl, type ViewInput } from "../src/viewer/view";

const key = (key: string, code: string, mods: Partial<ViewInput> = {}): ViewInput => ({ type: "keyDown", key, code, control: false, alt: false, shift: false, meta: false, ...mods });

describe("the viewer tile", () => {
  test("loads the viewer page for its space's project through the gateway's local port", () => {
    expect(viewerUrl(40123, "my-repo")).toBe("http://127.0.0.1:40123/?project=my-repo");
    expect(viewerUrl(1, "a b&c")).toBe("http://127.0.0.1:1/?project=a%20b%26c");
  });

  test("stays on the gateway's origin", () => {
    expect(onGateway("http://127.0.0.1:40123/?project=x", 40123)).toBe(true);
    expect(onGateway("http://127.0.0.1:40123/a/x/y/v1/", 40123)).toBe(true);
    expect(onGateway("http://127.0.0.1:7717/", 40123)).toBe(false);
    expect(onGateway("http://localhost:40123/", 40123)).toBe(false);
    expect(onGateway("https://example.com/", 40123)).toBe(false);
    expect(onGateway("not a url", 40123)).toBe(false);
  });

  test("has a partition of its own", () => {
    expect(partitionOf("a1")).not.toBe(partitionOf("b2"));
    // In memory: a "persist:" partition would be written to disk.
    expect(partitionOf("a1").startsWith("persist:")).toBe(false);
  });

  test("its bounds follow the tile's rect at the window's zoom, in whole px", () => {
    expect(viewBounds({ x: 10, y: 20, width: 640, height: 300 }, 1)).toEqual({ x: 10, y: 20, width: 640, height: 300 });
    expect(viewBounds({ x: 10.4, y: 20.6, width: 640.2, height: 300 }, 1)).toEqual({ x: 10, y: 21, width: 641, height: 300 });
    expect(viewBounds({ x: 100, y: 50, width: 700, height: 400 }, 0.8)).toEqual({ x: 80, y: 40, width: 560, height: 320 });
  });

  test("its keys go through the same key map: Ctrl+Space and the next key are Shoji's, the rest is the page's", () => {
    let s: KeyState = idle();
    const feed = (i: ViewInput) => {
      const k = keyPressOf(i);
      if (!k) return null;
      const r = press(s, k);
      s = r.state;
      return r.outcome;
    };
    expect(feed(key("a", "KeyA"))).toEqual({ type: "pass", consume: false });
    expect(feed(key(" ", "Space", { control: true }))).toMatchObject({ type: "armed", consume: true });
    expect(feed({ ...key(" ", "Space", { control: true }), type: "keyUp" })).toBeNull();
    expect(feed(key("Control", "ControlLeft", { control: true }))).toMatchObject({ type: "waiting", consume: true });
    expect(feed(key("h", "KeyH", { control: true }))).toEqual({ type: "command", consume: true, command: { type: "focus", dir: "left" } });
    expect(feed(key("h", "KeyH"))).toEqual({ type: "pass", consume: false });
    expect(feed(key(" ", "Space", { control: true }))).toMatchObject({ consume: true });
    expect(feed(key("q", "KeyQ"))).toMatchObject({ type: "unknown", consume: true });
    expect(feed(key("x", "KeyX", { isComposing: true }))).toEqual({ type: "pass", consume: false });
  });
});
