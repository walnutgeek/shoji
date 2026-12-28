// The Ctrl+B prefix and its one-key commands: a pure state machine from key presses to
// commands, deciding for every key whether it may reach the terminal. No DOM.
import { describe, expect, test } from "vitest";
import { BINDINGS, boxServerNavKey, idle, isSettingsKey, press, spaceTarget, type Command, type KeyPress, type KeyState } from "../src/keys/keymap";

const key = (k: string, mods: Partial<Omit<KeyPress, "key">> = {}): KeyPress => ({ key: k, code: mods.code ?? "", ctrl: false, alt: false, shift: false, meta: false, ...mods });
const PREFIX = key("b", { code: "KeyB", ctrl: true });

/** Presses keys in order from idle; returns each outcome and the state at the end. */
function run(...keys: KeyPress[]) {
  let s: KeyState = idle();
  const out = keys.map((k) => {
    const r = press(s, k);
    s = r.state;
    return r.outcome;
  });
  return { out, state: s };
}
const after = (k: KeyPress) => run(PREFIX, k).out[1]!;
const cmd = (k: KeyPress): Command | null => {
  const o = after(k);
  return o.type === "command" ? o.command : null;
};

describe("starting a finished tile again", () => {
  test("R starts a new session, r starts again; without the prefix they reach the terminal", () => {
    expect(cmd(key("R", { shift: true }))).toEqual({ type: "restart", key: "R" });
    expect(cmd(key("r"))).toEqual({ type: "restart", key: "r" });
    expect(run(key("r"), key("R", { shift: true })).out.map((o) => o.consume)).toEqual([false, false]);
  });
});

describe("the prefix", () => {
  test("Ctrl+B arms the prefix and never reaches the terminal", () => {
    const { out, state } = run(PREFIX);
    expect(out[0]).toEqual({ type: "armed", consume: true });
    expect(state.armed).toBe(true);
  });

  test("without the prefix, keys reach the terminal untouched", () => {
    for (const k of [key("f"), key("x"), key("?", { shift: true }), key("Escape"), key("c", { ctrl: true }), key(" ", { code: "Space" }), key("b", { code: "KeyB" }), key("1")]) {
      expect(run(k).out[0]).toEqual({ type: "pass", consume: false });
    }
  });

  test("after one command the prefix is spent: the next key reaches the terminal again", () => {
    const { out, state } = run(PREFIX, key("f"), key("f"));
    expect(out[1]!.type).toBe("command");
    expect(out[2]).toEqual({ type: "pass", consume: false });
    expect(state.armed).toBe(false);
  });

  test("pressing the prefix twice sends one literal Ctrl+B (\\x02) and disarms", () => {
    const { out, state } = run(PREFIX, PREFIX);
    expect(out[1]).toEqual({ type: "command", consume: true, command: { type: "literal", data: "\x02" } });
    expect(state.armed).toBe(false);
  });

  test("Escape after the prefix cancels it, and reaches nothing", () => {
    const { out, state } = run(PREFIX, key("Escape"), key("a"));
    expect(out[1]).toEqual({ type: "cancelled", consume: true });
    expect(state.armed).toBe(false);
    expect(out[2]!.consume).toBe(false);
  });

  test("a key with no command after the prefix is swallowed, reported, and disarms", () => {
    for (const k of [key("q"), key("Q", { shift: true }), key("0"), key("Enter"), key("F5"), key("f", { alt: true }), key("f", { meta: true })]) {
      const { out, state } = run(PREFIX, k);
      expect(out[1]).toEqual({ type: "unknown", consume: true, key: expect.any(String) });
      expect(state.armed).toBe(false);
    }
    expect(after(key("q"))).toMatchObject({ key: "q" });
    expect(after(key("f", { alt: true }))).toMatchObject({ key: "Alt+f" });
  });

  test("modifier keys alone keep the prefix armed (Shift for ?), and never reach the terminal", () => {
    const { out, state } = run(PREFIX, key("Shift", { shift: true }), key("Control", { ctrl: true }), key("?", { shift: true }));
    expect(out[1]).toEqual({ type: "waiting", consume: true });
    expect(out[2]).toEqual({ type: "waiting", consume: true });
    expect(out[3]).toMatchObject({ type: "command", command: { type: "help" } });
  });

  test("keys typed while an IME composes pass through, even when armed, and leave the prefix armed", () => {
    const { out, state } = run(PREFIX, key("a", { composing: true }));
    expect(out[1]).toEqual({ type: "pass", consume: false });
    expect(state.armed).toBe(true);
  });

  test("there is no timeout: the prefix stays armed until the next key, or until it is cancelled", () => {
    // The state holds no time; only `press` and `cancel` change it.
    const s = press(idle(), PREFIX).state;
    expect(s).toEqual({ armed: true });
  });

  test("Ctrl+B with Alt, Shift or Meta is not the prefix", () => {
    for (const k of [key("b", { code: "KeyB", ctrl: true, alt: true }), key("b", { code: "KeyB", ctrl: true, meta: true }), key("B", { code: "KeyB", ctrl: true, shift: true })]) {
      expect(run(k).out[0]!.type).toBe("pass");
    }
  });

  test("the prefix is recognised by its physical key, whatever the layout reports as its character", () => {
    expect(run(key("и", { code: "KeyB", ctrl: true })).out[0]!.type).toBe("armed");
    expect(run(key("b", { code: "KeyX", ctrl: true })).out[0]!.type).toBe("pass");
  });

  test("Ctrl+Space is no longer the prefix: it reaches the terminal", () => {
    const { out, state } = run(key(" ", { code: "Space", ctrl: true }), key("f"));
    expect(out).toEqual([{ type: "pass", consume: false }, { type: "pass", consume: false }]);
    expect(state.armed).toBe(false);
  });

  test("Ctrl+B then Ctrl+B, holding Ctrl throughout, is the literal; a plain b after the prefix is no command", () => {
    expect(cmd(PREFIX)).toEqual({ type: "literal", data: "\x02" });
    expect(after(key("b", { code: "KeyB" }))).toMatchObject({ type: "unknown", key: "b" });
  });
});

describe("the commands", () => {
  test("move focus: h j k l and the arrows", () => {
    expect(cmd(key("h"))).toEqual({ type: "focus", dir: "left" });
    expect(cmd(key("j"))).toEqual({ type: "focus", dir: "down" });
    expect(cmd(key("k"))).toEqual({ type: "focus", dir: "up" });
    expect(cmd(key("l"))).toEqual({ type: "focus", dir: "right" });
    expect(cmd(key("ArrowLeft"))).toEqual({ type: "focus", dir: "left" });
    expect(cmd(key("ArrowDown"))).toEqual({ type: "focus", dir: "down" });
    expect(cmd(key("ArrowUp"))).toEqual({ type: "focus", dir: "up" });
    expect(cmd(key("ArrowRight"))).toEqual({ type: "focus", dir: "right" });
  });

  test("new tiles: a agent, s (or c, as in herdr) shell, v viewer", () => {
    expect(cmd(key("a"))).toEqual({ type: "new", tile: "agent" });
    expect(cmd(key("s"))).toEqual({ type: "new", tile: "shell" });
    expect(cmd(key("c"))).toEqual({ type: "new", tile: "shell" });
    expect(cmd(key("v"))).toEqual({ type: "new", tile: "viewer" });
  });

  test("f folds the focused tile, u unfolds the last folded one, t pins or unpins, x closes", () => {
    expect(cmd(key("f"))).toEqual({ type: "fold" });
    expect(cmd(key("u"))).toEqual({ type: "unfold" });
    expect(cmd(key("t"))).toEqual({ type: "pin" });
    expect(cmd(key("x"))).toEqual({ type: "close" });
  });

  test("spaces: n next, p previous (also Shift+N / Shift+P, herdr's workspace keys), 1-9 jump", () => {
    expect(cmd(key("n"))).toEqual({ type: "space", to: "next" });
    expect(cmd(key("p"))).toEqual({ type: "space", to: "previous" });
    expect(cmd(key("N", { shift: true }))).toEqual({ type: "space", to: "next" });
    expect(cmd(key("P", { shift: true }))).toEqual({ type: "space", to: "previous" });
    expect(cmd(key("1"))).toEqual({ type: "space", to: 1 });
    expect(cmd(key("9"))).toEqual({ type: "space", to: 9 });
  });

  test("/ searches the focused terminal, ? lists the keys", () => {
    expect(cmd(key("/"))).toEqual({ type: "search" });
    expect(cmd(key("?", { shift: true }))).toEqual({ type: "help" });
  });

  test("holding Ctrl on the second key is the same command (Ctrl+B, Ctrl+f folds)", () => {
    expect(cmd(key("f", { ctrl: true }))).toEqual({ type: "fold" });
    expect(cmd(key("l", { ctrl: true }))).toEqual({ type: "focus", dir: "right" });
    expect(cmd(key("1", { ctrl: true }))).toEqual({ type: "space", to: 1 });
  });

  test("every binding is listed once for the help, and no key is bound twice", () => {
    const keys = BINDINGS.flatMap((b) => b.keys);
    expect(new Set(keys).size).toBe(keys.length);
    for (const b of BINDINGS) expect(b.help.length).toBeGreaterThan(0);
    expect(keys).toEqual(expect.arrayContaining(["h", "ArrowLeft", "a", "A", "s", "v", "f", "u", "t", "x", "n", "p", "1", "9", "/", "?", "Ctrl+B"]));
  });
});

describe("the + tile dialog", () => {
  test("a opens the space's agent; A (Shift+a) opens the picker of agent kinds", () => {
    expect(cmd(key("a"))).toEqual({ type: "new", tile: "agent" });
    expect(cmd(key("A", { shift: true }))).toEqual({ type: "pick-tile" });
    // Ctrl still held from the prefix changes nothing.
    expect(cmd(key("A", { shift: true, ctrl: true }))).toEqual({ type: "pick-tile" });
  });

  test("the help lists A", () => {
    const b = BINDINGS.find((x) => x.keys.includes("A"));
    expect(b?.help).toMatch(/\+ tile/);
  });
});

describe("space targets", () => {
  const ids = ["s1", "s2", "s3"];
  test("next and previous wrap around the box's spaces", () => {
    expect(spaceTarget(ids, "s1", "next")).toBe("s2");
    expect(spaceTarget(ids, "s3", "next")).toBe("s1");
    expect(spaceTarget(ids, "s1", "previous")).toBe("s3");
    expect(spaceTarget(ids, "s2", "previous")).toBe("s1");
  });

  test("a number jumps to that space in the list, 1-based; past the end is nothing", () => {
    expect(spaceTarget(ids, "s1", 3)).toBe("s3");
    expect(spaceTarget(ids, "s3", 1)).toBe("s1");
    expect(spaceTarget(ids, "s1", 4)).toBeNull();
  });

  test("with one space, or the one already shown, nothing changes", () => {
    expect(spaceTarget(["s1"], "s1", "next")).toBeNull();
    expect(spaceTarget(["s1"], "s1", "previous")).toBeNull();
    expect(spaceTarget(["s1"], "s1", 1)).toBeNull();
    expect(spaceTarget([], null, "next")).toBeNull();
  });

  test("with no space shown yet, next goes to the first and previous to the last", () => {
    expect(spaceTarget(ids, null, "next")).toBe("s1");
    expect(spaceTarget(ids, null, "previous")).toBe("s3");
  });
});

describe("the settings key (ticket 18)", () => {
  test("Ctrl+, opens the settings, and Cmd+, on macOS", () => {
    expect(isSettingsKey(key(",", { code: "Comma", ctrl: true }), false)).toBe(true);
    expect(isSettingsKey(key(",", { code: "Comma", meta: true }), true)).toBe(true);
  });

  test("the other platform's modifier, another modifier with it, or a bare comma, doesn't", () => {
    expect(isSettingsKey(key(",", { code: "Comma", meta: true }), false)).toBe(false);
    expect(isSettingsKey(key(",", { code: "Comma", ctrl: true }), true)).toBe(false);
    expect(isSettingsKey(key(",", { code: "Comma", ctrl: true, alt: true }), false)).toBe(false);
    expect(isSettingsKey(key(",", { code: "Comma" }), false)).toBe(false);
    expect(isSettingsKey(key(",", { code: "Comma", ctrl: true, composing: true }), false)).toBe(false);
  });
});

describe("back, forward and refresh in a box server tab (#53)", () => {
  const nav = (k: KeyPress, mac: boolean) => boxServerNavKey(k, mac);

  test("macOS: Cmd+[ and Cmd+] go back and forward, Cmd+R refreshes", () => {
    expect(nav(key("[", { code: "BracketLeft", meta: true }), true)).toBe("back");
    expect(nav(key("]", { code: "BracketRight", meta: true }), true)).toBe("forward");
    expect(nav(key("r", { code: "KeyR", meta: true }), true)).toBe("reload");
  });

  test("Linux: Alt+← and Alt+→ go back and forward, Ctrl+R and F5 refresh", () => {
    expect(nav(key("ArrowLeft", { code: "ArrowLeft", alt: true }), false)).toBe("back");
    expect(nav(key("ArrowRight", { code: "ArrowRight", alt: true }), false)).toBe("forward");
    expect(nav(key("r", { code: "KeyR", ctrl: true }), false)).toBe("reload");
    expect(nav(key("F5", { code: "F5" }), false)).toBe("reload");
  });

  test("the other platform's keys, other modifiers with them, or the bare keys, don't", () => {
    expect(nav(key("ArrowLeft", { code: "ArrowLeft", alt: true }), true)).toBeNull();
    expect(nav(key("r", { code: "KeyR", ctrl: true }), true)).toBeNull();
    expect(nav(key("[", { code: "BracketLeft", meta: true }), false)).toBeNull();
    expect(nav(key("r", { code: "KeyR", meta: true }), false)).toBeNull();
    expect(nav(key("ArrowLeft", { code: "ArrowLeft", alt: true, shift: true }), false)).toBeNull();
    expect(nav(key("ArrowLeft", { code: "ArrowLeft", alt: true, ctrl: true }), false)).toBeNull();
    expect(nav(key("R", { code: "KeyR", ctrl: true, shift: true }), false)).toBeNull();
    expect(nav(key("r", { code: "KeyR", ctrl: true, alt: true }), false)).toBeNull();
    expect(nav(key("F5", { code: "F5", ctrl: true }), false)).toBeNull();
    expect(nav(key("r", { code: "KeyR", meta: true, shift: true }), true)).toBeNull();
    expect(nav(key("ArrowLeft", { code: "ArrowLeft" }), false)).toBeNull();
    expect(nav(key("r", { code: "KeyR" }), false)).toBeNull();
    expect(nav(key("[", { code: "BracketLeft" }), true)).toBeNull();
    expect(nav(key("r", { code: "KeyR", ctrl: true, composing: true }), false)).toBeNull();
  });

  test("the prefix's own keys are untouched: Ctrl+B ←, → and r are still its commands", () => {
    expect(run(PREFIX, key("ArrowLeft", { code: "ArrowLeft" })).out[1]).toMatchObject({ type: "command", command: { type: "focus", dir: "left" } });
    expect(run(PREFIX, key("r", { code: "KeyR" })).out[1]).toMatchObject({ type: "command", command: { type: "restart", key: "r" } });
  });
});
