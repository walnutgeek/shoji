// What a paste in a terminal tile hands over (attachments, ticket 15): the clipboard's text as
// before, or else its copied files, or else its image, each put beside the tile's terminal. The
// main process reads the clipboard (only when you paste in a tile) and decides here; reading the
// formats each OS uses for copied files is here too. Pure, so tests share it.

/** What the clipboard holds, as far as a paste cares: its plain text, its copied files' paths, whether it has an image. */
export interface ClipboardHolds {
  text: string;
  files: string[];
  image: boolean;
}

/** `text`: paste as today. `files` / `image`: attach them. `nothing`: as today too (an empty paste). */
export type PasteKind = "text" | "files" | "image" | "nothing";

/**
 * Text wins, even beside an image (a spreadsheet's cells, Slack and some editors add a picture of
 * what was copied). Copied files come next, and a file manager's text that only names them (paths
 * in Nautilus, names in Finder, URLs elsewhere) doesn't count as text. Then an image alone.
 */
export function decidePaste(holds: ClipboardHolds): PasteKind {
  if (holds.files.length > 0 && (holds.text === "" || namesOnly(holds.text, holds.files))) return "files";
  if (holds.text !== "") return "text";
  return holds.image ? "image" : "nothing";
}

/**
 * Whether `text` could be a file manager's text naming copied files, judged without knowing them:
 * every line a path, a file URL or a bare name. A paste event whose text can't be is pasted as it
 * is, with no need to ask what else the clipboard holds.
 */
export function mayNameFiles(text: string): boolean {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .every((l) => l.startsWith("/") || fileUrlPath(l) !== null || !/[/\t]/.test(l));
}

/** Whether every line of `text` is one of the files, by path, file URL or name. */
function namesOnly(text: string, files: string[]): boolean {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return true;
  const names = new Set(files.flatMap((f) => [f, f.slice(f.lastIndexOf("/") + 1)]));
  return lines.every((l) => names.has(l) || names.has(fileUrlPath(l) ?? ""));
}

/** A `file:` URL's path on this machine, decoded; null for any other URL or another host's file. */
export function fileUrlPath(url: string): string | null {
  const m = /^file:\/\/(localhost)?(\/[^?#]*)$/i.exec(url.trim());
  if (!m) return null;
  try {
    return decodeURIComponent(m[2]!);
  } catch {
    return null;
  }
}

/** `text/uri-list` (Linux, from any file manager): its file URLs' paths in order, without comments or other schemes. */
export function parseUriList(list: string): string[] {
  return list
    .split(/\r?\n/)
    .filter((l) => !l.startsWith("#"))
    .map(fileUrlPath)
    .filter((p): p is string => p !== null);
}

/** `x-special/gnome-copied-files` (GNOME, and file managers copying it): `copy` or `cut`, then a URL per line. */
export function parseGnomeCopied(data: string): string[] {
  return parseUriList(data.replace(/^(copy|cut)\s*\n/, ""));
}

/** macOS's `NSFilenamesPboardType`, a property list of paths: its strings in order. */
export function parsePlistStrings(plist: string): string[] {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]!.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => entities[e]!));
}

/** A pasted image's name: `paste-<HHMMSS>.png`, in local time. */
export function pasteImageName(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `paste-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.png`;
}
