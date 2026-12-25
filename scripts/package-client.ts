// Packages the client for this machine's OS with electron-builder (client/electron-builder.yml),
// into client/dist/: .dmg and .zip on macOS, .deb and .tar.gz on Linux.
// Usage: bun run scripts/package-client.ts [x64|arm64]   (default: this machine's arch)
//   SHOJI_BUILD=v0.1.0   the tag: the app's version is 0.1.0, and the bundled binary must say v0.1.0
//                        as its build id. Unset, the version is client/package.json's and any build id goes.
// The app bundles dist/shoji-<os>-<arch>. When missing it is built here (scripts/build.ts, with the
// same SHOJI_BUILD); the release puts its signed binary there first.
// On macOS, Info.plist gets the numeric x.y.z of the version (macBundleVersion): 0.1.0 for v0.1.0-rc1.
// Signing on macOS (macArgs): ad hoc, unless CSC_LINK is set, as the release's package-mac job sets it
// from the release Environment. Then the app is signed with the Developer ID and the hardened runtime
// and notarized (APPLE_API_KEY = the .p8's path, APPLE_API_KEY_ID, APPLE_API_ISSUER), and the .dmg is
// signed; the workflow notarizes and staples the .dmg after (scripts/mac-notarize.sh). The bundled
// binary has to be signed already (scripts/mac-sign.sh): electron-builder.yml's signIgnore keeps it.
// One Mac builds both arches' apps, so the other arch's binary is bundled without running it; the
// package smoke test on that arch checks its build id.
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The app's version: the tag without its `v`, else package.json's. */
export function versionOf(build: string | undefined, fallback: string): string {
  if (!build) return fallback;
  const m = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(build);
  if (!m) throw new Error(`SHOJI_BUILD=${build} isn't a v<semver> tag, which a package's version has to be`);
  return m[1]!;
}

/**
 * The Mac app's CFBundleShortVersionString and CFBundleVersion: the version's numeric x.y.z. Apple
 * allows only digits and periods in both (notarization and Gatekeeper expect it), so an rc tag's
 * suffix stays out of Info.plist; the app's own version (package.json) and its bundled shoji keep it.
 */
export function macBundleVersion(version: string): string {
  const m = /^\d+\.\d+\.\d+/.exec(version);
  if (!m) throw new Error(`${version} has no x.y.z for the Mac bundle`);
  return m[0];
}

/**
 * electron-builder's flags for the Mac app: Info.plist's numeric versions, and, when `signed`, the
 * Developer ID, the hardened runtime (with electron-builder's default entitlements for Electron),
 * notarization and a signed .dmg in place of electron-builder.yml's ad hoc defaults. electron-builder's
 * schema check turns the "true" strings into booleans.
 */
export function macArgs(version: string, signed: boolean): string[] {
  const v = macBundleVersion(version);
  const sign = signed
    ? ["-c.mac.identity=Developer ID Application", "-c.mac.hardenedRuntime=true", "-c.mac.notarize=true", "-c.dmg.sign=true"]
    : [];
  return [`-c.mac.bundleShortVersion=${v}`, `-c.mac.bundleVersion=${v}`, ...sign];
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const client = join(root, "client");
  const os = process.platform;
  if (os !== "darwin" && os !== "linux") throw new Error(`packages are built on macOS or Linux, not ${os}`);
  const arch = process.argv[2] ?? process.arch;
  if (arch !== "x64" && arch !== "arm64") throw new Error(`unknown arch ${arch}; x64 or arm64`);
  const target = `${os}-${arch}`;
  const run = (cmd: string[], cwd = root): void => {
    console.log(`$ ${cmd.join(" ")}`);
    const p = Bun.spawnSync(cmd, { cwd, stdio: ["ignore", "inherit", "inherit"] });
    if (p.exitCode !== 0) process.exit(p.exitCode ?? 1);
  };

  const build = process.env.SHOJI_BUILD;
  const version = versionOf(build, JSON.parse(readFileSync(join(client, "package.json"), "utf8")).version);

  const signed = os === "darwin" && !!process.env.CSC_LINK;
  const bin = join(root, "dist", `shoji-${target}`);
  if (signed && !existsSync(bin)) throw new Error(`${bin} is missing: a signed app bundles the release's signed binary`);
  if (!existsSync(bin)) {
    run(["bun", "run", "scripts/build.ts", target]);
    // Apple Silicon kills an unsigned binary; electron-builder signs it again inside the app.
    if (os === "darwin") run(["codesign", "--force", "--sign", "-", bin]);
  }
  chmodSync(bin, 0o755); // artifacts lose the executable bit
  let got: string | null = null;
  try {
    const id = Bun.spawnSync([bin, "build-id"], { stderr: "inherit" });
    if (id.exitCode === 0) got = id.stdout.toString().trim();
  } catch {} // another arch's binary may not even start
  if (got !== null) {
    console.log(`bundling ${bin} (build ${got}) in Shoji ${version}`);
    if (build && got !== build) throw new Error(`${bin} is build ${got}, not ${build}`);
  } else {
    if (build && arch === process.arch) throw new Error(`${bin} doesn't run here, so its build id can't be checked`);
    console.warn(`${bin} doesn't run here; bundling it unchecked (the package smoke test on ${arch} checks it)`);
  }

  run(["bun", "run", "build"], client);
  const mac = os === "darwin" ? macArgs(version, signed) : [];
  if (os === "darwin") console.log(signed ? "signing with the Developer ID and notarizing" : "signing ad hoc");
  run([join(client, "node_modules", ".bin", "electron-builder"), os === "darwin" ? "--mac" : "--linux", `--${arch}`,
    "--publish", "never", `-c.extraMetadata.version=${version}`, ...mac], client);
  const out = join(client, "dist");
  console.log(`packages in ${out}:`);
  for (const f of readdirSync(out)) if (f.includes(version) && !f.endsWith(".blockmap")) console.log(`  ${f}`);
}
