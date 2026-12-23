# The shoji binary for the host system, with what installs beside it.
#   bin/shoji, bin/show -> shoji
#   share/shoji/skills/shoji-kit/SKILL.md      the kit skill
#   share/shoji/install-hc.sh                  installs the pinned hc when run with no argument
#   share/shoji/hc-version                     that pinned version (HC_VERSION in mise.toml)
{ lib, stdenv, callPackage, git, bun, build, hcVersion }:
let
  # scripts/build.ts's target names; each is bun's own host here, so it compiles without downloading a runtime.
  target = {
    x86_64-linux = "linux-x64";
    aarch64-linux = "linux-arm64";
    x86_64-darwin = "darwin-x64";
    aarch64-darwin = "darwin-arm64";
  }.${stdenv.hostPlatform.system};
  nodeModules = callPackage ./node-modules.nix {
    name = "shoji-node-modules";
    dir = ../.;
    roots = lib.attrNames (lib.importJSON ../package.json).dependencies;
  };
in
stdenv.mkDerivation {
  pname = "shoji";
  version = build;
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../src
      ../scripts/build.ts
      ../scripts/install-hc.sh
      ../skills/shoji-kit
      # src/install-local.ts embeds the skill, install-hc.sh and the hc pin from here.
      ../mise.toml
      ../package.json
      ../tsconfig.json
    ];
  };
  # git because scripts/build.ts runs it (to no effect: SHOJI_BUILD gives the id, and there is no .git).
  nativeBuildInputs = [ bun git ];
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    cp -r ${nodeModules}/node_modules .
    SHOJI_BUILD=${lib.escapeShellArg build} bun run scripts/build.ts ${target}
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    install -Dm755 dist/shoji-${target} $out/bin/shoji
    ln -s shoji $out/bin/show
    install -Dm644 skills/shoji-kit/SKILL.md $out/share/shoji/skills/shoji-kit/SKILL.md
    install -Dm755 scripts/install-hc.sh $out/share/shoji/install-hc.sh
    # Outside a checkout there is no mise.toml for it to read the pin from.
    substituteInPlace $out/share/shoji/install-hc.sh --replace-fail 'version=''${1:-}' 'version=''${1:-${hcVersion}}'
    echo ${hcVersion} > $out/share/shoji/hc-version
    runHook postInstall
  '';
  # The binary is bun with the bundle appended (a section on macOS, already ad-hoc signed by bun).
  # Stripping drops the bundle, and patchelf or re-signing rewrites the file around it: no fixup at all.
  dontStrip = true;
  dontPatchELF = true;
  dontFixup = true;
  meta = {
    description = "A workspace client for a farm of coding agents: humans talk, agents show";
    homepage = "https://github.com/walnutgeek/shoji";
    license = lib.licenses.mit;
    mainProgram = "shoji";
    platforms = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
  };
}
