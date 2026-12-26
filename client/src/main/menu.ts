// The application menu (#9). Electron's default one has shortcuts that don't belong in a terminal
// app: Ctrl+R reloads the window and Ctrl+W closes it (keys a shell wants), zoom and DevTools sit
// on more. Shoji's own keys are its Ctrl+B key map (keys/keymap.ts), not a menu. So:
// - Linux and Windows: no menu. Copy and paste in text fields and terminals work without one there.
// - macOS: the app menu (About, Hide, Quit), Edit and Window. Cmd+C/V/X/A/Z reach text fields and
//   terminals only through the Edit menu's items, and Cmd+Q/H/M through the other two.
// A checkout keeps DevTools: in a Developer menu on macOS, on Ctrl+Shift+I elsewhere (`devToolsKey`).
import type { Input, MenuItemConstructorOptions } from "electron";

/** The menu for `platform`; null for none. `packaged`: app.isPackaged (false: a checkout). */
export function menuTemplate(platform: string, packaged: boolean): MenuItemConstructorOptions[] | null {
  if (platform !== "darwin") return null;
  const menu: MenuItemConstructorOptions[] = [{ role: "appMenu" }, { role: "editMenu" }, { role: "windowMenu" }];
  if (!packaged) menu.push({ label: "Developer", submenu: [{ role: "reload" }, { role: "toggleDevTools" }] });
  return menu;
}

/** Off macOS, in a checkout: the key press that toggles DevTools, as the default menu's Ctrl+Shift+I did. */
export function devToolsKey(platform: string, packaged: boolean, input: Pick<Input, "type" | "key" | "control" | "shift" | "alt" | "meta">): boolean {
  if (platform === "darwin" || packaged) return false;
  return input.type === "keyDown" && input.control && input.shift && !input.alt && !input.meta && input.key.toLowerCase() === "i";
}
