// What nix/shoji-app.nix changes in the Electron release to make it Shoji.app.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP, icns, pngSize, rebrandPlist, withExecutable } from "../scripts/mac-app";

const ELECTRON = readFileSync(join(import.meta.dir, "fixtures", "electron-Info.plist"), "utf8");
const HELPER = readFileSync(join(import.meta.dir, "fixtures", "electron-helper-Info.plist"), "utf8");

/** A plist <string> value, or undefined when the key isn't there. */
function value(xml: string, key: string): string | undefined {
  return xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
}

test("Electron's Info.plist becomes Shoji's: name, executable, bundle id, icon and version", () => {
  const xml = rebrandPlist(ELECTRON, "0.1.0");
  expect(value(xml, "CFBundleName")).toBe("Shoji");
  expect(value(xml, "CFBundleDisplayName")).toBe("Shoji");
  expect(value(xml, "CFBundleExecutable")).toBe(APP.executable);
  expect(value(xml, "CFBundleIdentifier")).toBe(APP.id);
  expect(value(xml, "CFBundleIconFile")).toBe(APP.icon);
  expect(value(xml, "CFBundleShortVersionString")).toBe("0.1.0");
  expect(value(xml, "CFBundleVersion")).toBe("0.1.0");
  expect(xml).not.toContain("Electron");
});

test("the rest of Electron's Info.plist stays, and it is still one plist dict", () => {
  const xml = rebrandPlist(ELECTRON, "0.1.0");
  expect(value(xml, "NSPrincipalClass")).toBe("AtomApplication");
  expect(value(xml, "LSMinimumSystemVersion")).toBe("13.0");
  expect(xml.match(/<dict>/g)?.length).toBe(xml.match(/<\/dict>/g)?.length);
  expect(xml.trimEnd().endsWith("</dict>\n</plist>")).toBe(true);
});

test("the integrity entry for default_app.asar goes with the file", () => {
  expect(ELECTRON).toContain("default_app.asar");
  expect(rebrandPlist(ELECTRON, "0.1.0")).not.toContain("ElectronAsarIntegrity");
});

test("a key Electron no longer has is an error, not a silent skip", () => {
  const without = ELECTRON.replace(/<key>CFBundleIconFile<\/key>\s*<string>[^<]*<\/string>/, "");
  expect(() => rebrandPlist(without, "0.1.0")).toThrow(/CFBundleIconFile/);
});

/** A PNG with just enough of a header for pngSize: signature, IHDR length and type, width, height. */
function png(size: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, size);
  new DataView(b.buffer).setUint32(20, size);
  return b;
}

/** The (type, data length) of each entry in an icns file, checking the lengths add up. */
function entries(file: Uint8Array): [string, number][] {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  expect(new TextDecoder().decode(file.subarray(0, 4))).toBe("icns");
  expect(v.getUint32(4)).toBe(file.length);
  const out: [string, number][] = [];
  for (let at = 8; at < file.length; at += v.getUint32(at + 4)) {
    out.push([new TextDecoder().decode(file.subarray(at, at + 4)), v.getUint32(at + 4) - 8]);
  }
  return out;
}

test("reads a PNG's pixel size, and refuses what isn't a PNG", () => {
  expect(pngSize(png(512))).toBe(512);
  expect(() => pngSize(new Uint8Array(33))).toThrow(/PNG/);
});

test("an icns holds each PNG under every type of its pixel size", () => {
  const file = icns([png(16), png(32), png(64), png(128), png(256), png(512), png(1024)]);
  const types = entries(file).map(([t]) => t).sort();
  expect(types).toEqual(["ic07", "ic08", "ic09", "ic10", "ic11", "ic12", "ic13", "ic14", "icp4", "icp5"].sort());
  expect(entries(file).every(([, n]) => n === 33)).toBe(true);
});

test("a size no icon type has is skipped; none at all is an error", () => {
  expect(entries(icns([png(48), png(512)])).map(([t]) => t).sort()).toEqual(["ic09", "ic14"]);
  expect(() => icns([png(48)])).toThrow(/icon/);
});

test("the client's icons make a full icns", () => {
  const dir = join(import.meta.dir, "..", "client", "resources");
  const files = ["icon-16.png", "icon-32.png", "icon-64.png", "icon-128.png", "icon-256.png", "icon-512.png", "icon.png"];
  expect(entries(icns(files.map((f) => readFileSync(join(dir, f))))).length).toBe(10);
});

test("a helper's Info.plist gains the CFBundleExecutable Electron leaves out, so rcodesign seals the helper", () => {
  expect(value(HELPER, "CFBundleExecutable")).toBeUndefined();
  const out = withExecutable(HELPER, "Electron Helper (GPU)");
  expect(value(out, "CFBundleExecutable")).toBe("Electron Helper (GPU)");
  expect(value(out, "CFBundleIdentifier")).toBe("com.github.Electron.helper");
  expect(out.match(/<dict>/g)?.length).toBe(HELPER.match(/<dict>/g)?.length);
});

test("a helper that already names its executable keeps it", () => {
  const once = withExecutable(HELPER, "Electron Helper (GPU)");
  expect(withExecutable(once, "Electron Helper (GPU)")).toBe(once);
  expect(() => withExecutable(once, "Other")).toThrow();
});
