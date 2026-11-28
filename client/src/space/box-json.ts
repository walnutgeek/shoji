// What both sides know of a box's `~/.config/shoji/box.json` (ticket 27): where it is, how `~`
// in it expands, and how its JSON is read without ever quoting it back (an env value in it may be
// a secret, and engines' JSON.parse messages quote the text).
// A copy of the repo root's src/box-json.ts: the client and the root CLI are built and shipped apart
// and import nothing from each other, so the two are kept the same by hand. Change both.

/** Where the file is, under the box's home. */
export const BOX_CONFIG_PATH = ".config/shoji/box.json";

/** `~` or `~/…` at the start of a value is the box's home; anything else (`~user` too) as it is. */
export function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  return value.startsWith("~/") ? home + value.slice(1) : value;
}

/** Text read as JSON; when it isn't, where it goes wrong (1-based), never what it says there. */
export type JsonRead = { ok: true; value: unknown } | { ok: false; line: number; column: number };

export function readJson(text: string): JsonRead {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    const at = jsonErrorAt(text);
    const before = text.slice(0, at);
    const line = before.split("\n").length;
    return { ok: false, line, column: at - before.lastIndexOf("\n") };
  }
}

/** "line 3, column 14", for a message. */
export function jsonWhere(r: { line: number; column: number }): string {
  return `line ${r.line}, column ${r.column}`;
}

/** The offset of the first character that makes `text` not JSON (its length when it ends too soon). */
function jsonErrorAt(text: string): number {
  let i = 0;
  const fail = (): never => {
    throw i;
  };
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i]!)) i++;
  };
  const string = () => {
    i++; // the opening quote
    while (i < text.length) {
      const c = text[i]!;
      if (c === '"') return void i++;
      if (c < " ") fail();
      if (c !== "\\") {
        i++;
        continue;
      }
      i++;
      const e = text[i];
      if (e === "u") {
        if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) fail();
        i += 5;
      } else if (e !== undefined && '"\\/bfnrt'.includes(e)) i++;
      else fail();
    }
    fail();
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      ws();
      if (text[i] === close) return void i++;
      for (;;) {
        if (c === "{") {
          ws();
          if (text[i] !== '"') fail();
          string();
          ws();
          if (text[i] !== ":") fail();
          i++;
        }
        value();
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === close) return void i++;
        else fail();
      }
    }
    if (c === '"') return string();
    for (const word of ["true", "false", "null"]) if (text.startsWith(word, i)) return void (i += word.length);
    const n = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!n) fail();
    i += n![0].length;
  };
  try {
    value();
    ws();
    if (i < text.length) fail();
  } catch (at) {
    if (typeof at === "number") return Math.min(at, text.length);
    throw at;
  }
  return text.length; // JSON.parse refused what this accepts (cannot happen for well-formed input)
}
