# Exactly the bun mise.toml pins, from its GitHub release (nixpkgs' bun is whatever version nixpkgs has).
# The per-system hashes are in nix/bun.json; `bun run scripts/bun-pin.ts --update` rewrites them.
{ lib, stdenv, fetchurl, unzip, autoPatchelfHook, version, hashes }:
let
  asset = {
    x86_64-linux = "bun-linux-x64";
    aarch64-linux = "bun-linux-aarch64";
    x86_64-darwin = "bun-darwin-x64";
    aarch64-darwin = "bun-darwin-aarch64";
  }.${stdenv.hostPlatform.system} or (throw "no bun release for ${stdenv.hostPlatform.system}");
in
stdenv.mkDerivation {
  pname = "bun";
  inherit version;
  src = fetchurl {
    url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/${asset}.zip";
    hash = hashes.${stdenv.hostPlatform.system};
  };
  sourceRoot = asset;
  # The release is built for an FHS system; on Linux its loader and libc are pointed into the store.
  nativeBuildInputs = [ unzip ] ++ lib.optionals stdenv.hostPlatform.isLinux [ autoPatchelfHook ];
  dontConfigure = true;
  dontBuild = true;
  # As released: `bun build --compile` copies this binary into every one it makes.
  dontStrip = true;
  installPhase = ''
    runHook preInstall
    install -Dm755 bun $out/bin/bun
    ln -s bun $out/bin/bunx
    runHook postInstall
  '';
  meta = {
    description = "bun ${version}, as mise.toml pins it";
    homepage = "https://bun.sh";
    license = lib.licenses.mit;
    mainProgram = "bun";
    platforms = lib.attrNames hashes;
  };
}
