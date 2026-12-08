// Attaching files to a terminal tile (attachments, tickets 15 and 16): a paste or a drop hands over
// some files; each is put beside the tile's terminal on its box (`tile.put`), and the paths that
// came back are typed at the cursor, never submitted. While it runs, one line in the tile's header
// says what is being sent, then what was skipped and why. Pure, so tests share it: the window
// gives the put and shows the line.
import { MAX_PUT_BYTES } from "../runtime/runtime";
import type { PutResult } from "../shared/api";

/** A file to attach: its name, its size in bytes, and its bytes when asked. A folder is never read. */
export interface Attachable {
  name: string;
  size: number;
  folder?: boolean;
  read(): Promise<Uint8Array>;
}

/** Characters a shell takes literally: a path made of only these is typed as it is. */
const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** `path` for a shell: as it is when plain, else in single quotes (a quote in it as `'\''`). */
export function shellQuote(path: string): string {
  return PLAIN.test(path) ? path : `'${path.replace(/'/g, "'\\''")}'`;
}

/**
 * What is typed for attached paths: quoted, separated by spaces in order, and a space after (as
 * terminals do for a dropped file), so you can go on typing. Never a newline: you send the line.
 */
export function typedPaths(paths: string[]): string {
  return paths.map((p) => shellQuote(p) + " ").join("");
}

/** A size in MB (MiB): whole from 10, else to a tenth rounded up (so a file just over 8 MB doesn't read as 8); under 1 MB in KB. */
export function sizeText(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${Math.ceil(mb * 10) / 10} MB`;
}

const tooLarge = (name: string, size: number, limit: number) => `${name} is ${sizeText(size)}; attachments are limited to ${sizeText(limit)}`;

/**
 * Puts each file in order, saying on the line (`show`) which is being sent; a folder, a file over
 * the limit, or one that fails is skipped with a note that stays on the line at the end (null: no
 * notes). Gives the paths of the files that landed, in order. A terminal found gone ends the run
 * with nothing to type.
 */
export async function attachAll(items: Attachable[], put: (name: string, bytes: Uint8Array) => Promise<PutResult>, show: (line: string | null) => void): Promise<string[]> {
  const notes: string[] = [];
  const line = (sending?: string) => {
    const parts = sending ? [...notes, `attaching ${sending}…`] : notes;
    show(parts.length ? parts.join(" · ") : null);
  };
  const paths: string[] = [];
  for (const item of items) {
    if (item.folder) {
      notes.push(`${item.name} is a folder; attach files instead`);
      continue;
    }
    if (item.size > MAX_PUT_BYTES) {
      notes.push(tooLarge(item.name, item.size, MAX_PUT_BYTES));
      continue;
    }
    line(item.name);
    try {
      const r = await put(item.name, await item.read());
      if ("path" in r) paths.push(r.path);
      else if (r.error === "too-large") notes.push(tooLarge(item.name, r.size, r.limit));
      else {
        show("the terminal has finished; nothing attached");
        return [];
      }
    } catch (e) {
      notes.push(`couldn't attach ${item.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  line();
  return paths;
}
