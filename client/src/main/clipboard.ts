// The system clipboard. Written for OSC 52 copies from terminal tiles (ticket 19) and for copy on
// select (ticket 23), which on Linux may write the primary selection alone; read only when
// you paste in a terminal tile (ticket 15), to hand over its copied files or image as attachments.
// Nothing on a box can ask for a read: an OSC 52 read is never answered, so no program there can
// learn what you copied elsewhere.
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { clipboard, ipcMain, type ClipboardItem } from "electron";
import { MAX_COPY_BYTES } from "../clipboard/osc52";
import { decidePaste, fileUrlPath, parseGnomeCopied, parsePlistStrings, parseUriList, pasteImageName } from "../clipboard/paste";
import { MAX_PUT_BYTES } from "../runtime/runtime";
import type { Pasted, PastedFile } from "../shared/api";

/** The renderer checked it already; a bad message from it is still never written. */
const copyable = (text: unknown): text is string =>
  typeof text === "string" && text !== "" && Buffer.byteLength(text, "utf8") <= MAX_COPY_BYTES;

/** Puts `text` on the clipboard, and on Linux the primary selection too (middle-click paste). */
export async function writeClipboard(text: unknown): Promise<void> {
  if (!copyable(text)) return;
  await Promise.all([clipboard.writeText(text), writePrimary(text)]);
}

/** Puts `text` in the primary selection alone, leaving the clipboard as it is. Nothing off Linux, which has none. */
export async function writePrimary(text: unknown): Promise<void> {
  if (!copyable(text)) return;
  // `selection` is there only on Linux.
  await clipboard.selection?.writeText(text);
}

/** How Electron names a format of the OS's own that isn't a web type. */
const raw = (format: string) => `electron application/osclipboard;format="${format}"`;

/**
 * Where copied files' paths may be, first found wins. Linux: a file manager's `text/uri-list`,
 * else GNOME's own list. macOS: Finder's list of paths, else the one file URL a copy of one gives.
 */
const FILE_LISTS: [type: string, parse: (data: string) => string[]][] = [
  ["text/uri-list", parseUriList],
  [raw("text/uri-list"), parseUriList],
  [raw("x-special/gnome-copied-files"), parseGnomeCopied],
  [raw("NSFilenamesPboardType"), parsePlistStrings],
  [raw("public.file-url"), (url) => [fileUrlPath(url.replace(/\0+$/, ""))].filter((p): p is string => p !== null)],
];

/** The clipboard's data of `type`, if it has some. */
async function blobOf(items: ClipboardItem[], type: string): Promise<Blob | null> {
  const item = items.find((i) => i.types.includes(type));
  if (!item) return null;
  try {
    return (await item.getType(type)) as Blob;
  } catch {
    return null;
  }
}

/** The copied files' paths, in order. */
async function copiedFiles(items: ClipboardItem[]): Promise<string[]> {
  for (const [type, parse] of FILE_LISTS) {
    const blob = await blobOf(items, type);
    const files = blob ? parse(await blob.text()) : [];
    if (files.length > 0) return files;
  }
  return [];
}

/** A copied file, read: named only when it is a folder or too large for an attachment (it is skipped then). */
async function pastedFile(path: string): Promise<PastedFile> {
  const name = basename(path);
  try {
    const s = await stat(path);
    if (s.isDirectory()) return { name, size: 0, folder: true };
    if (s.size > MAX_PUT_BYTES) return { name, size: s.size };
    const bytes = new Uint8Array(await readFile(path));
    return { name, size: bytes.length, bytes };
  } catch (e) {
    // Gone since it was copied, or not ours to read: skipped, saying why.
    return { name, size: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * What a paste in a terminal tile hands over (`decidePaste`), with the files' or image's bytes.
 * `eventText` is the paste event's own text, which is what a paste of text gives: on Linux a
 * middle-click pastes the primary selection, not the clipboard. Without one (a bare Ctrl+V has no
 * event), the clipboard's text.
 */
export async function pasted(eventText?: string, now = new Date()): Promise<Pasted> {
  const items = await clipboard.read();
  const text = eventText ?? (await clipboard.readText());
  const files = await copiedFiles(items);
  const image = items.some((i) => i.types.includes("image/png"));
  const kind = decidePaste({ text, files, image });
  if (kind === "files") return { kind, files: await Promise.all(files.map(pastedFile)) };
  if (kind === "image") {
    const png = await blobOf(items, "image/png");
    const bytes = new Uint8Array(png ? await png.arrayBuffer() : []);
    return { kind, files: [{ name: pasteImageName(now), size: bytes.length, bytes }] };
  }
  return { kind };
}

export function handleClipboard(): void {
  ipcMain.on("clipboard:write", (_e, text: unknown) => {
    writeClipboard(text).catch((e) => console.warn("couldn't write the clipboard", e));
  });
  ipcMain.on("clipboard:writePrimary", (_e, text: unknown) => {
    writePrimary(text).catch((e) => console.warn("couldn't write the primary selection", e));
  });
  ipcMain.handle("clipboard:pasted", (_e, text: unknown) => pasted(typeof text === "string" ? text : undefined));
}
