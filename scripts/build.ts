// Cross-compiles the shoji binary for every supported target into dist/.
// Usage: bun run scripts/build.ts [target...]   (default: all)
// Each build bakes in a build id (src/build.ts): commit, `-dirty` if the tree has changes, build time.
// SHOJI_BUILD, when set, is the id verbatim: releases use the tag, and some builds have no git or clock.
// A gateway of another build is replaced by the next `show` or supervisor (ticket 17).
const ALL = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
const git = (args: string[]) => Bun.spawnSync(["git", ...args], { stderr: "ignore" });
const commit = git(["rev-parse", "--short", "HEAD"]).stdout.toString().trim() || "nogit";
const dirty = git(["status", "--porcelain"]).stdout.toString().trim() ? "-dirty" : "";
const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
const build = process.env.SHOJI_BUILD || `${commit}${dirty}-${stamp}`;
for (const t of targets) {
  if (!ALL.includes(t)) throw new Error(`unknown target ${t}; one of ${ALL.join(", ")}`);
  const out = `dist/shoji-${t}`;
  const p = Bun.spawnSync(["bun", "build", "--compile", "--minify", `--target=bun-${t}`, `--define`, `SHOJI_BUILD=${JSON.stringify(build)}`,
    "src/cli.ts", "--outfile", out], { stdio: ["ignore", "inherit", "inherit"] });
  if (p.exitCode !== 0) process.exit(p.exitCode ?? 1);
  console.log(`built ${out} (build ${build})`);
}
