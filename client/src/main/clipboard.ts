// The system clipboard, for OSC 52 copies from terminal tiles (ticket 19). Only ever written:
// nothing here reads it, so no program on a box can learn what you copied elsewhere.
import { clipboard, ipcMain } from "electron";
import { MAX_COPY_BYTES } from "../clipboard/osc52";

/** Puts `text` on the clipboard, and on Linux the primary selection too (middle-click paste). */
export async function writeClipboard(text: unknown): Promise<void> {
  // The renderer checked it already; a bad message from it is still never written.
  if (typeof text !== "string" || text === "" || Buffer.byteLength(text, "utf8") > MAX_COPY_BYTES) return;
  // `selection` is there only on Linux.
  await Promise.all([clipboard.writeText(text), clipboard.selection?.writeText(text)]);
}

export function handleClipboard(): void {
  ipcMain.on("clipboard:write", (_e, text: unknown) => {
    writeClipboard(text).catch((e) => console.warn("couldn't write the clipboard", e));
  });
}
