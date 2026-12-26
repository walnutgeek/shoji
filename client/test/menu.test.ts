import { describe, expect, test } from "vitest";
import { devToolsKey, menuTemplate } from "../src/main/menu";

describe("the application menu", () => {
  test("Linux and Windows: none, packaged or not", () => {
    for (const p of ["linux", "win32"]) {
      expect(menuTemplate(p, true)).toBeNull();
      expect(menuTemplate(p, false)).toBeNull();
    }
  });

  test("macOS: the app menu, Edit and Window, for Cmd+Q/H, copy and paste, Cmd+M; no View or File", () => {
    expect(menuTemplate("darwin", true)).toEqual([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]);
  });

  test("macOS, a checkout: a Developer menu too, with reload and DevTools", () => {
    const m = menuTemplate("darwin", false)!;
    expect(m.slice(0, 3)).toEqual([{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }]);
    expect(m[3]).toEqual({ label: "Developer", submenu: [{ role: "reload" }, { role: "toggleDevTools" }] });
  });

  test("off macOS, a checkout's Ctrl+Shift+I toggles DevTools; nothing else does, and a packaged app has none", () => {
    const key = (o: Partial<{ type: string; key: string; control: boolean; shift: boolean; alt: boolean; meta: boolean }>) =>
      ({ type: "keyDown", key: "I", control: true, shift: true, alt: false, meta: false, ...o }) as Parameters<typeof devToolsKey>[2];
    expect(devToolsKey("linux", false, key({}))).toBe(true);
    expect(devToolsKey("linux", false, key({ key: "i" }))).toBe(true);
    expect(devToolsKey("linux", false, key({ type: "keyUp" }))).toBe(false);
    expect(devToolsKey("linux", false, key({ shift: false }))).toBe(false);
    expect(devToolsKey("linux", false, key({ alt: true }))).toBe(false);
    expect(devToolsKey("linux", false, key({ key: "c" }))).toBe(false);
    expect(devToolsKey("linux", true, key({}))).toBe(false);
    expect(devToolsKey("darwin", false, key({}))).toBe(false);
  });
});
