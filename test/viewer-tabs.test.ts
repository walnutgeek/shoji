// The viewer shell's tab rules (src/viewer/tabs.ts), and that the shell's page carries them, also
// from a minified build like the release one.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { artifactUrl, mostRecentlyUsed, openTarget, tabToClose, type TabKind } from "../src/viewer/tabs";
import { shellHtml } from "../src/viewer/shell";

type T = { id: string; kind: TabKind; used: number };
const tab = (id: string, kind: TabKind, used: number): T => ({ id, kind, used });
const closing = (tabs: T[], keep: T | null = null) => tabToClose(tabs, keep, (t) => t.kind)?.id;

test("an answered review leaves first, then a plain artifact, then a pending review", () => {
  const pending = tab("pending", "pending", 1), plain = tab("plain", "plain", 2), answered = tab("answered", "answered", 3);
  expect(closing([pending, plain, answered])).toBe("answered");
  expect(closing([pending, plain])).toBe("plain");
  expect(closing([pending])).toBe("pending");
});

test("within a kind, the least recently used leaves first, wherever it is in the strip", () => {
  expect(closing([tab("a", "plain", 5), tab("b", "plain", 2), tab("c", "plain", 9)])).toBe("b");
  expect(closing([tab("a", "pending", 5), tab("b", "pending", 7), tab("c", "pending", 1)])).toBe("c");
});

test("the tab to keep (the selected one, when the new tab opens behind it) never leaves", () => {
  const answered = tab("answered", "answered", 1), plain = tab("plain", "plain", 2), pending = tab("pending", "pending", 3);
  expect(closing([answered, plain, pending], answered)).toBe("plain");
  expect(closing([plain, pending], plain)).toBe("pending");
  expect(closing([plain], plain)).toBeUndefined();
});

test("the most recently used tab; on a tie, the later one in the strip", () => {
  expect(mostRecentlyUsed([tab("a", "plain", 3), tab("b", "plain", 9), tab("c", "plain", 4)])?.id).toBe("b");
  expect(mostRecentlyUsed([tab("a", "plain", 5), tab("b", "plain", 5)])?.id).toBe("b");
  expect(mostRecentlyUsed([])).toBeUndefined();
});

test("an artifact's URL names its project, slug and version, each URI-encoded", () => {
  expect(artifactUrl({ project: "api", slug: "queue", versions: 3 })).toBe("/a/api/queue/v3/");
  expect(artifactUrl({ project: "my proj", slug: "a/b", versions: 1 })).toBe("/a/my%20proj/a%2Fb/v1/");
});

const here = "http://127.0.0.1:7777/?project=web";

test("#open= takes a gateway path, as is or URI-encoded, or a full URL on this gateway", () => {
  const queue = { project: "api", id: "api/queue" };
  expect(openTarget("/a/api/queue/v1/", here)).toEqual(queue);
  expect(openTarget("/a/api/queue/v12/index.html", here)).toEqual(queue);
  expect(openTarget(encodeURIComponent("/a/api/queue/v1/"), here)).toEqual(queue);
  expect(openTarget(encodeURIComponent("http://127.0.0.1:7777/a/api/queue/v2/"), here)).toEqual(queue);
  expect(openTarget("/a/my%20proj/s%C3%A9/v1/", here)).toEqual({ project: "my proj", id: "my proj/sé" });
});

test("#open= ignores other sites, other paths and malformed values", () => {
  expect(openTarget(encodeURIComponent("https://example.com/a/api/queue/v1/"), here)).toBeNull();
  expect(openTarget(encodeURIComponent("http://127.0.0.1:8888/a/api/queue/v1/"), here)).toBeNull();
  expect(openTarget("/b/api/queue/v1/", here)).toBeNull();
  expect(openTarget("/a/api/queue/", here)).toBeNull();
  expect(openTarget("/a/api/queue/latest/", here)).toBeNull();
  expect(openTarget("/a//queue/v1/", here)).toBeNull();
  expect(openTarget("%E0%A4%A", here)).toBeNull();
  expect(openTarget("/a/%E0%A4%A/queue/v1/", here)).toBeNull();
  expect(openTarget("", here)).toBeNull();
});

/** The shell page's script. */
const scriptOf = (html: string) => html.slice(html.indexOf("<script>") + "<script>".length, html.indexOf("</script>"));

test("the shell's page defines the tab rules under their own names, and its script parses", () => {
  const js = scriptOf(shellHtml(null));
  for (const name of ["tabToClose", "mostRecentlyUsed", "artifactUrl", "openTarget"]) expect(js).toContain(`const ${name} = function`);
  expect(() => new Function(js)).not.toThrow();
});

test("a minified build's page still defines the tab rules under their own names", async () => {
  const out = await Bun.build({ entrypoints: [join(import.meta.dir, "../src/viewer/shell.ts")], minify: true, target: "bun" });
  expect(out.success).toBe(true);
  const mod = await import("data:text/javascript;base64," + Buffer.from(await out.outputs[0]!.text()).toString("base64"));
  const shell = Object.values(mod).find((v) => typeof v === "function") as (b: string | null) => string;
  const js = scriptOf(shell(null));
  for (const name of ["tabToClose", "mostRecentlyUsed", "artifactUrl", "openTarget"]) expect(js).toContain(`const ${name} = function`);
  expect(() => new Function(js)).not.toThrow();
  // Each works as the page calls it.
  const run = new Function(js.slice(js.indexOf("const tabToClose"), js.indexOf("const MAX_TABS")) +
    "return [artifactUrl({ project: 'p', slug: 's', versions: 2 }), openTarget('/a/p/s/v2/', 'http://x/').id, mostRecentlyUsed([{ used: 1 }, { used: 2 }]).used];");
  expect(run()).toEqual(["/a/p/s/v2/", "p/s", 2]);
});
