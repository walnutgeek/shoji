// Turns a copy of the Electron release's Electron.app into Shoji.app, in place (nix/shoji-app.nix runs it).
// Usage: bun scripts/mac-app.ts <Shoji.app> <version> <icon png>...
//   Contents/Info.plist        Shoji's name, bundle id, executable, icon and version
//   Contents/MacOS/Shoji       Electron's main executable, renamed (the helpers keep Electron's names,
//                              which Electron looks for first)
//   Contents/Resources/shoji.icns   made from the PNGs, in place of electron.icns
//   default_app.asar goes: it is the app Electron runs when there is no Resources/app
//   Contents/Frameworks/*.app  each helper's Info.plist names its executable, which Electron leaves
//                              out: codesign guesses it from the bundle's name, rcodesign doesn't and
//                              then never seals the helper, so the app's seal fails
// Signing comes after, in the Nix build: every change here breaks Electron's signature.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const APP = {
  name: "Shoji",
  // No domain of our own: the reverse-DNS form of the GitHub account, as Flathub ids do.
  id: "io.github.walnutgeek.shoji",
  executable: "Shoji",
  icon: "shoji.icns",
};

/** Electron's Info.plist with Shoji's identity. Every key it sets must already be there exactly once. */
export function rebrandPlist(xml: string, version: string): string {
  const set: Record<string, string> = {
    CFBundleName: APP.name,
    CFBundleDisplayName: APP.name,
    CFBundleExecutable: APP.executable,
    CFBundleIdentifier: APP.id,
    CFBundleIconFile: APP.icon,
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
  };
  for (const [key, val] of Object.entries(set)) {
    const re = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`, "g");
    const n = xml.match(re)?.length ?? 0;
    if (n !== 1) throw new Error(`Info.plist: ${key} found ${n} times, expected once`);
    xml = xml.replace(re, `$1${val}$2`);
  }
  // A dict of dicts, none nested deeper: hashes of the asar files, here only the default app's.
  const integrity = /\s*<key>ElectronAsarIntegrity<\/key>\s*<dict>(?:\s*<key>[^<]*<\/key>\s*<dict>(?:(?!<\/?dict>)[\s\S])*<\/dict>)*\s*<\/dict>/;
  if (xml.includes("<key>ElectronAsarIntegrity</key>")) {
    if (!integrity.test(xml)) throw new Error("Info.plist: ElectronAsarIntegrity isn't the dict of dicts expected");
    xml = xml.replace(integrity, "");
  }
  return xml;
}

/** A helper's Info.plist naming `exe` as its CFBundleExecutable; one naming another is an error. */
export function withExecutable(xml: string, exe: string): string {
  const had = xml.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]*)<\/string>/);
  if (had) {
    if (had[1] !== exe) throw new Error(`Info.plist: CFBundleExecutable is ${had[1]}, expected ${exe}`);
    return xml;
  }
  const at = xml.indexOf("<dict>");
  if (at < 0) throw new Error("Info.plist: no top-level dict");
  const end = at + "<dict>".length;
  return `${xml.slice(0, end)}\n\t<key>CFBundleExecutable</key>\n\t<string>${exe}</string>${xml.slice(end)}`;
}

/** A PNG's width, which for an icon is also its height. */
export function pngSize(png: Uint8Array): number {
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 24 || v.getUint32(0) !== 0x89504e47 || v.getUint32(12) !== 0x49484452) throw new Error("not a PNG");
  const w = v.getUint32(16);
  if (v.getUint32(20) !== w) throw new Error(`icon isn't square: ${w}x${v.getUint32(20)}`);
  return w;
}

// The icns types that hold a PNG, by pixel size (the @2x ones are the same pixels at half the points).
const TYPES: Record<number, string[]> = {
  16: ["icp4"],
  32: ["icp5", "ic11"],
  64: ["ic12"],
  128: ["ic07"],
  256: ["ic08", "ic13"],
  512: ["ic09", "ic14"],
  1024: ["ic10"],
};

/** An .icns file: "icns", its length, then each entry as type, length (with this 8-byte header), data. */
export function icns(pngs: Uint8Array[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const png of pngs) {
    for (const type of TYPES[pngSize(png)] ?? []) {
      const head = new Uint8Array(8);
      head.set(new TextEncoder().encode(type));
      new DataView(head.buffer).setUint32(4, png.length + 8);
      parts.push(head, png);
    }
  }
  if (!parts.length) throw new Error("no icon of a size icns has");
  const length = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(length);
  out.set(new TextEncoder().encode("icns"));
  new DataView(out.buffer).setUint32(4, length);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

if (import.meta.main) {
  const [app, version, ...pngs] = process.argv.slice(2);
  if (!app || !version || !pngs.length) throw new Error("usage: bun scripts/mac-app.ts <Shoji.app> <version> <icon png>...");
  const contents = join(app, "Contents");
  const plist = join(contents, "Info.plist");
  writeFileSync(plist, rebrandPlist(readFileSync(plist, "utf8"), version));
  renameSync(join(contents, "MacOS", "Electron"), join(contents, "MacOS", APP.executable));
  writeFileSync(join(contents, "Resources", APP.icon), icns(pngs.map((p) => readFileSync(p))));
  const frameworks = join(contents, "Frameworks");
  const helpers = readdirSync(frameworks).filter((f) => f.endsWith(".app"));
  if (!helpers.length) throw new Error(`no helper apps in ${frameworks}: has the Electron release changed?`);
  for (const h of helpers) {
    const exe = h.slice(0, -".app".length);
    if (!existsSync(join(frameworks, h, "Contents", "MacOS", exe))) throw new Error(`${h} has no Contents/MacOS/${exe}`);
    const p = join(frameworks, h, "Contents", "Info.plist");
    writeFileSync(p, withExecutable(readFileSync(p, "utf8"), exe));
  }
  for (const f of ["electron.icns", "default_app.asar"]) {
    const p = join(contents, "Resources", f);
    if (!existsSync(p)) throw new Error(`${p} is missing: has the Electron release changed?`);
    rmSync(p);
  }
}
