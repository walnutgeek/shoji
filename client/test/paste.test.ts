import { describe, expect, test } from "vitest";
import { decidePaste, fileUrlPath, mayNameFiles, parseGnomeCopied, parsePlistStrings, parseUriList, pasteImageName } from "../src/clipboard/paste";

describe("decidePaste", () => {
  test("plain text is pasted as text, even with an image beside it", () => {
    expect(decidePaste({ text: "hello", files: [], image: false })).toBe("text");
    expect(decidePaste({ text: "A1\tB1", files: [], image: true })).toBe("text");
  });

  test("copied files without text are attached", () => {
    expect(decidePaste({ text: "", files: ["/home/me/a.png"], image: false })).toBe("files");
    // A file manager's icon preview of what was copied doesn't make it an image paste.
    expect(decidePaste({ text: "", files: ["/home/me/a.png"], image: true })).toBe("files");
  });

  test("text that only names the copied files is no text: Nautilus gives the paths, Finder the names, others the URLs", () => {
    const files = ["/home/me/my shot.png", "/home/me/b.txt"];
    expect(decidePaste({ text: "/home/me/my shot.png\n/home/me/b.txt", files, image: false })).toBe("files");
    expect(decidePaste({ text: "my shot.png\nb.txt\n", files, image: false })).toBe("files");
    expect(decidePaste({ text: "file:///home/me/my%20shot.png\r\nfile:///home/me/b.txt", files, image: false })).toBe("files");
  });

  test("text that says more than the copied files' names wins", () => {
    expect(decidePaste({ text: "look at this", files: ["/home/me/a.png"], image: false })).toBe("text");
    expect(decidePaste({ text: "a.png and more", files: ["/home/me/a.png"], image: false })).toBe("text");
  });

  test("an image alone is attached as an image", () => {
    expect(decidePaste({ text: "", files: [], image: true })).toBe("image");
  });

  test("an empty clipboard is nothing", () => {
    expect(decidePaste({ text: "", files: [], image: false })).toBe("nothing");
  });

  test("whitespace is text, as a paste of it is today", () => {
    expect(decidePaste({ text: " \n", files: [], image: true })).toBe("text");
  });
});

describe("file URLs", () => {
  test("a local file URL gives its decoded path", () => {
    expect(fileUrlPath("file:///home/me/my%20shot.png")).toBe("/home/me/my shot.png");
    expect(fileUrlPath("file://localhost/tmp/x")).toBe("/tmp/x");
    expect(fileUrlPath("file:///tmp/%E6%97%A5.txt")).toBe("/tmp/日.txt");
  });

  test("anything else is no path", () => {
    expect(fileUrlPath("https://example.com/a.png")).toBeNull();
    expect(fileUrlPath("file://otherhost/tmp/x")).toBeNull();
    expect(fileUrlPath("file:///bad%E6")).toBeNull();
    expect(fileUrlPath("")).toBeNull();
  });

  test("a uri-list: its file URLs in order, skipping comments, blank lines and other schemes", () => {
    expect(parseUriList("# copied\r\nfile:///a/b.png\r\n\r\nhttps://x.org/\r\nfile:///c%20d\r\n")).toEqual(["/a/b.png", "/c d"]);
  });

  test("GNOME's copied files: the operation line, then URLs", () => {
    expect(parseGnomeCopied("copy\nfile:///a/b.png\nfile:///c")).toEqual(["/a/b.png", "/c"]);
    expect(parseGnomeCopied("cut\nfile:///a")).toEqual(["/a"]);
    expect(parseGnomeCopied("")).toEqual([]);
  });

  test("macOS's NSFilenamesPboardType property list: its strings", () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><array>
  <string>/Users/me/a &amp; b.png</string>
  <string>/Users/me/c.txt</string>
</array></plist>`;
    expect(parsePlistStrings(plist)).toEqual(["/Users/me/a & b.png", "/Users/me/c.txt"]);
  });
});

test("a pasted image is named for the local time it was pasted", () => {
  expect(pasteImageName(new Date(2026, 11, 7, 9, 5, 3))).toBe("paste-090503.png");
  expect(pasteImageName(new Date(2026, 11, 7, 23, 59, 59))).toBe("paste-235959.png");
});

describe("mayNameFiles", () => {
  test("paths, file URLs and bare names might name copied files", () => {
    expect(mayNameFiles("/home/me/my shot.png\n/home/me/b.txt")).toBe(true);
    expect(mayNameFiles("file:///home/me/my%20shot.png\r\nfile:///home/me/b.txt")).toBe(true);
    expect(mayNameFiles("my shot.png\nb.txt\n")).toBe(true);
    expect(mayNameFiles("echo hi")).toBe(true);
  });

  test("text with a relative path, a URL or a tab in a line can't, so it is pasted without asking", () => {
    expect(mayNameFiles("cd src/main")).toBe(false);
    expect(mayNameFiles("https://example.com/a.png")).toBe(false);
    expect(mayNameFiles("A1\tB1")).toBe(false);
    expect(mayNameFiles("/tmp/a.png\nand see src/x")).toBe(false);
  });
});
