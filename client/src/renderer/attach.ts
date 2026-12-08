// Attachments in terminal tiles: a paste (ticket 15) or a drop of OS files (ticket 16) hands files
// to the tile, which puts them beside its terminal and types their paths (src/attach/attachments.ts).
//
// Ctrl+V (which xterm sends as the ^V byte) is taken: the main process says what the clipboard
// holds, and text pastes exactly as before (^V stays ^V), copied files or an image are attached.
// A paste event (Ctrl+Shift+V, Cmd+V, the Edit menu's Paste, a middle-click on Linux) is decided
// from its own text first: text that can't be a file manager's naming of copied files is left to
// xterm to paste straight away. Only an event without text, or with text that might name files,
// asks the main process, handing it the event's text: a middle-click pastes the primary
// selection, which isn't the clipboard, so the clipboard's own text must not decide it.
//
// A drop of OS files is an HTML drag carrying `Files`. Dragging tiles and columns (drag.ts) uses
// pointer events, not HTML drags, so neither ever sees the other.
import type { Terminal } from "@xterm/xterm";
import { mayNameFiles } from "../clipboard/paste";
import { attachAll, typedPaths, type Attachable } from "../attach/attachments";
import type { ClipboardApi, PastedFile, TileApi } from "../shared/api";

/** How long the header's line stays after a run that skipped something. */
const NOTE_MS = 6000;

const withFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;

// A file dropped anywhere else in the window would make it load that file in place of Shoji.
document.addEventListener("dragover", (e) => {
  if (withFiles(e)) e.preventDefault();
});
document.addEventListener("drop", (e) => {
  if (withFiles(e)) e.preventDefault();
});

/** A file the main process read from the clipboard, as an attachable. */
function fromPaste(f: PastedFile): Attachable {
  return { name: f.name, size: f.size, folder: f.folder, read: async () => {
    if (f.error !== undefined) throw new Error(f.error);
    return f.bytes ?? new Uint8Array();
  } };
}

/** A dropped file: its bytes are read only when it is sent. A folder (from its entry) never is. */
function fromDrop(item: DataTransferItem): Attachable | null {
  const file = item.getAsFile();
  if (!file) return null;
  const folder = item.webkitGetAsEntry()?.isDirectory ?? false;
  return { name: file.name, size: file.size, folder, read: async () => new Uint8Array(await file.arrayBuffer()) };
}

export interface AttachTarget {
  /** The tile's section: pastes and drops in it are taken. */
  root: HTMLElement;
  term: Terminal;
  /** The tile's key, for `put` and `input`. */
  key: string;
  /** The header's line saying what is being attached. */
  line: HTMLElement;
  tile: TileApi;
  clipboard: ClipboardApi;
}

/**
 * Takes a terminal tile's pastes and file drops. Gives the key handler's part (xterm takes one
 * handler, which the window owns): false when it took the key press.
 */
export function takeAttachments(t: AttachTarget): (e: KeyboardEvent) => boolean {
  // One run at a time per tile, so paths are typed in the order you handed the files over.
  let chain: Promise<void> = Promise.resolve();
  let clear: ReturnType<typeof setTimeout> | null = null;
  const show = (text: string | null) => {
    if (clear) clearTimeout(clear);
    clear = null;
    t.line.textContent = text ?? "";
    t.line.title = text ?? "";
    t.line.hidden = text === null;
  };
  const attach = (items: Attachable[]) => {
    chain = chain.then(async () => {
      let last: string | null = null;
      const paths = await attachAll(items, (name, bytes) => t.tile.put(t.key, name, bytes), (l) => show((last = l)));
      if (paths.length) t.tile.input(t.key, typedPaths(paths));
      if (last !== null) clear = setTimeout(() => show(null), NOTE_MS);
    });
  };
  const pasted = (eventText: string | undefined, onText: () => void) => {
    t.clipboard.pasted(eventText).then((p) => {
      if (p.kind === "files" || p.kind === "image") attach(p.files.map(fromPaste));
      else onText();
    }, (e: unknown) => {
      show(`couldn't read the clipboard: ${e instanceof Error ? e.message : String(e)}`);
      clear = setTimeout(() => show(null), NOTE_MS);
    });
  };

  // Captured before xterm's own handler on its textarea, which pastes whatever text it is left. The
  // text is taken now, as the event's clipboard data is gone once it is handled.
  t.root.addEventListener("paste", (e) => {
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (text !== "" && !mayNameFiles(text)) return;
    e.preventDefault();
    e.stopPropagation();
    pasted(text, () => {
      if (text) t.term.paste(text);
    });
  }, true);

  t.root.addEventListener("dragover", (e) => {
    if (!withFiles(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "copy";
    t.root.classList.add("file-drop");
  });
  t.root.addEventListener("dragleave", (e) => {
    if (!t.root.contains(e.relatedTarget as Node | null)) t.root.classList.remove("file-drop");
  });
  t.root.addEventListener("drop", (e) => {
    if (!withFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    t.root.classList.remove("file-drop");
    // The items are readable only while the event is handled: take them all now, in order.
    const items = [...e.dataTransfer!.items].filter((i) => i.kind === "file").map(fromDrop).filter((a): a is Attachable => a !== null);
    if (items.length) attach(items);
    t.term.focus();
  });

  return (e) => {
    // A bare Ctrl+V: xterm would send ^V. Still ^V, unless the clipboard has files or an image and no text.
    // By key code, as xterm tells it (so it is the same key on any layout).
    if (e.keyCode !== 86 || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.isComposing) return true;
    if (e.type === "keydown") {
      e.preventDefault();
      pasted(undefined, () => t.tile.input(t.key, "\x16"));
    }
    return false;
  };
}
