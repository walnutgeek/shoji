// The bundled terminal font (ticket 21): JetBrains Mono's regular and bold faces and their licence
// are in the renderer's public folder, which the build copies to `out/renderer/fonts/` as they
// are, and the page's @font-face rules load exactly those files. Read from the source tree, so no
// build runs here; the e2e (which builds first) checks the built client loads the face.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const RENDERER = join(import.meta.dirname, "..", "src", "renderer");
const FONTS = join(RENDERER, "public", "fonts");

describe("the bundled font", () => {
  test("its two faces and the licence are in the renderer's public fonts folder", () => {
    for (const name of ["JetBrainsMono-Regular.woff2", "JetBrainsMono-Bold.woff2", "OFL.txt"]) {
      expect(existsSync(join(FONTS, name)), name).toBe(true);
      expect(statSync(join(FONTS, name)).size, name).toBeGreaterThan(0);
    }
    expect(readFileSync(join(FONTS, "OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });

  test("the page's @font-face rules load those files, as JetBrains Mono at 400 and 700", () => {
    const html = readFileSync(join(RENDERER, "index.html"), "utf8");
    const faces = [...html.matchAll(/@font-face\s*{([^}]*)}/g)].map(([, body]) => ({
      family: /font-family:\s*"([^"]+)"/.exec(body!)?.[1],
      url: /url\("([^"]+)"\)/.exec(body!)?.[1],
      weight: /font-weight:\s*(\d+)/.exec(body!)?.[1],
    }));
    expect(faces).toEqual([
      { family: "JetBrains Mono", url: "/fonts/JetBrainsMono-Regular.woff2", weight: "400" },
      { family: "JetBrains Mono", url: "/fonts/JetBrainsMono-Bold.woff2", weight: "700" },
    ]);
    // Public files are served from the root, so "/fonts/x" is public/fonts/x.
    for (const f of faces) expect(existsSync(join(RENDERER, "public", f.url!))).toBe(true);
  });
});
