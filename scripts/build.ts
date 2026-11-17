// Cross-compiles the shoji binary for every supported target into dist/.
// Usage: bun run scripts/build.ts [target...]   (default: all)
const ALL = ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : ALL;
for (const t of targets) {
  if (!ALL.includes(t)) throw new Error(`unknown target ${t}; one of ${ALL.join(", ")}`);
  const out = `dist/shoji-${t}`;
  const p = Bun.spawnSync(["bun", "build", "--compile", "--minify", `--target=bun-${t}`, "src/cli.ts", "--outfile", out], { stdio: ["ignore", "inherit", "inherit"] });
  if (p.exitCode !== 0) process.exit(p.exitCode ?? 1);
  console.log(`built ${out}`);
}
