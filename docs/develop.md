# Develop

Tooling is pinned in `mise.toml` (Bun).

```sh
bun install
bun test                       # gateway API, CLI end-to-end, viewer in headless Chromium (skipped without one)
bunx tsc --noEmit
bun run scripts/build.ts       # cross-compile dist/shoji-{linux,darwin}-{x64,arm64}
scripts/smoke.sh dist/shoji-linux-x64
```

`nix develop` gives the same bun. `mise.toml` owns its version: after changing it, run `bun run scripts/bun-pin.ts --update` to fetch that release's hashes into `nix/bun.json`, or CI fails. Likewise `client/bun.lock` owns the Electron Shoji.app is built from: when it moves, `bun run scripts/electron-pin.ts --update` fetches that release's hashes into `nix/electron.json` (the bump workflow does this for its own PRs).

| Variable | Meaning |
|---|---|
| `SHOJI_BUILD` | build time: the build id baked into the binary, verbatim (releases use the tag; the flake, its revision). Unset or empty: commit, `-dirty` if the tree has changes, build time |
| `SHOJI_BUILD_ID` | run time: overrides the baked-in build id (tests run gateways of different builds from one source) |

Pins are bumped by `.github/workflows/bump.yml`, weekly or by hand (Actions → bump → Run workflow): one PR each for `bun.lock`, `client/bun.lock`, `HC_VERSION` (the latest herdr-core release) and `flake.lock`. A rerun updates the open PR. For CI to run on those PRs, add a repository secret `BUMP_TOKEN`: a fine-grained personal access token for this repo with Contents and Pull requests read and write. Without it the PRs still open, but CI starts only after you close and reopen one.
