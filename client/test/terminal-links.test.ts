// Links clicked in Shoji (links/links.ts): which click opens one, and which URLs may leave the app.
import { describe, expect, test } from "vitest";
import { opensLink, outsideUrl } from "../src/links/links";

const plain = { ctrlKey: false, metaKey: false };
const ctrl = { ctrlKey: true, metaKey: false };
const meta = { ctrlKey: false, metaKey: true };

describe("opensLink: Ctrl+click, Cmd+click on macOS", () => {
  test("off macOS, Ctrl opens a link and Meta does not", () => {
    expect(opensLink(ctrl, false)).toBe(true);
    expect(opensLink(meta, false)).toBe(false);
  });

  test("on macOS, Cmd opens a link and Ctrl (the right-click there) does not", () => {
    expect(opensLink(meta, true)).toBe(true);
    expect(opensLink(ctrl, true)).toBe(false);
  });

  test("a plain click never does: it is for selecting", () => {
    expect(opensLink(plain, false)).toBe(false);
    expect(opensLink(plain, true)).toBe(false);
  });
});

describe("outsideUrl: only http(s) leaves the app", () => {
  test("http and https, in any case, come back as URLs", () => {
    expect(outsideUrl("https://example.com/a?b=c#d")).toBe("https://example.com/a?b=c#d");
    expect(outsideUrl("http://127.0.0.1:7717/")).toBe("http://127.0.0.1:7717/");
    expect(outsideUrl("HTTPS://Example.com")).toBe("https://example.com/");
  });

  test("every other scheme is refused", () => {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "ssh://box", "mailto:a@b.c", "vscode://file/x", "about:blank"]) {
      expect(outsideUrl(url)).toBeNull();
    }
  });

  test("what isn't a URL, or isn't a string, is refused", () => {
    for (const url of ["", "example.com", "//example.com", "https://", 42, null, undefined, { href: "https://example.com" }]) {
      expect(outsideUrl(url)).toBeNull();
    }
  });
});
