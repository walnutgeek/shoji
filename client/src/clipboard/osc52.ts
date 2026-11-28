// OSC 52, the clipboard sequence a program in a terminal sends to copy text: `ESC ] 52 ; <targets>
// ; <base64> BEL` (ticket 19). It travels in the terminal stream, so it works over ssh too.
// Shoji takes every write as a copy to the system clipboard, whatever selection it names, and
// never answers a read (`?`): a program on a box must not see what you copied elsewhere.
// Pure (no node or DOM imports beyond atob/TextDecoder), so the renderer and tests share it.

/** The most a single copy may hold, decoded. A bigger one is ignored. */
export const MAX_COPY_BYTES = 1024 * 1024;

export type Osc52 =
  | { type: "write"; text: string }
  /** A request to read the clipboard: never answered. */
  | { type: "read" }
  | { type: "ignored"; reason: string };

/** Selection targets per xterm: c(lipboard), p(rimary), q, s(election), 0-7; empty means the default. */
const TARGETS = /^[cpqs0-7]*$/;
/** Standard base64; padding optional, as some programs leave it off. */
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The OSC 52 handler's data: everything after `52;`. */
export function parseOsc52(data: string, limit = MAX_COPY_BYTES): Osc52 {
  const sep = data.indexOf(";");
  if (sep < 0) return { type: "ignored", reason: "no selection" };
  const targets = data.slice(0, sep);
  if (!TARGETS.test(targets)) return { type: "ignored", reason: "unknown selection" };
  const payload = data.slice(sep + 1).replace(/\s+/g, "");
  if (payload === "?") return { type: "read" };
  // Empty asks to clear the clipboard: not a copy, and nothing of yours to lose.
  if (payload === "") return { type: "ignored", reason: "empty" };
  if (!BASE64.test(payload) || payload.replace(/=+$/, "").length % 4 === 1) return { type: "ignored", reason: "invalid base64" };
  // Checked before decoding, so a huge payload costs nothing more.
  const unpadded = payload.replace(/=+$/, "").length;
  if (Math.floor((unpadded * 3) / 4) > limit) return { type: "ignored", reason: "too big" };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  } catch {
    return { type: "ignored", reason: "invalid base64" };
  }
  try {
    return { type: "write", text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { type: "ignored", reason: "not UTF-8" };
  }
}

/** The banner for a copy from the tile labelled `label` (its header: `shell · fresh`). */
export function copiedText(text: string, label: string): string {
  const n = [...text].length;
  return `Copied ${n} character${n === 1 ? "" : "s"} from ${label}`;
}
