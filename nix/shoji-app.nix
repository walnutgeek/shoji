# Shoji.app for macOS: the Electron release the client pins, with the client built inside.
#   Applications/Shoji.app
#     Contents/MacOS/Shoji               Electron's executable, renamed (scripts/mac-app.ts)
#     Contents/Resources/app/            what the client's package.json `main` and the icon need:
#       package.json, out/, resources/icon.png
# Unsigned by Apple: ad-hoc signed, which is enough to run on the machine that built it.
{ lib, stdenvNoCC, callPackage, fetchurl, unzip, nodejs, rcodesign, bun, electron }:
let
  client = lib.importJSON ../client/package.json;
  system = stdenvNoCC.hostPlatform.system;
  # scripts/electron-pin.ts's asset names.
  asset = { aarch64-darwin = "darwin-arm64"; x86_64-darwin = "darwin-x64"; }.${system};
  # The release zip, not nixpkgs' electron: the version client/bun.lock resolves, kept in nix/electron.json.
  electronZip = fetchurl {
    url = "https://github.com/electron/electron/releases/download/v${electron.version}/electron-v${electron.version}-${asset}.zip";
    hash = electron.hashes.${system};
  };
  # The client's runtime dependencies (bundled into the renderer) and what `electron-vite build` runs.
  # Not the electron package: its postinstall downloads Electron, and the build only wants its version.
  nodeModules = callPackage ./node-modules.nix {
    name = "shoji-client-node-modules";
    dir = ../client;
    roots = lib.attrNames client.dependencies ++ [ "electron-vite" "vite" ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "shoji-app";
  inherit (client) version;
  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../client/src
      ../client/resources
      ../client/package.json
      ../client/electron.vite.config.ts
      ../client/tsconfig.json
      ../scripts/mac-app.ts
    ];
  };
  # unzip keeps the release's symlinks (the frameworks' Versions/Current and the like).
  # rcodesign signs a whole bundle without Apple's codesign, which the build sandbox doesn't have.
  nativeBuildInputs = [ unzip nodejs bun rcodesign ];
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild
    export HOME=$TMPDIR
    cp -r ${nodeModules}/node_modules client/
    # electron-vite asks the electron package for Electron's major version, unless it is given.
    (cd client && ELECTRON_MAJOR_VER=${lib.versions.major electron.version} node node_modules/electron-vite/bin/electron-vite.js build)
    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall
    mkdir -p $out/Applications
    unzip -q ${electronZip} 'Electron.app/*' -d $out/Applications
    app=$out/Applications/Shoji.app
    mv $out/Applications/Electron.app $app
    res=client/resources
    bun scripts/mac-app.ts $app ${client.version} $res/icon-16.png $res/icon-32.png $res/icon-64.png \
      $res/icon-128.png $res/icon-256.png $res/icon-512.png $res/icon.png
    mkdir -p $app/Contents/Resources/app/resources
    cp -r client/package.json client/out $app/Contents/Resources/app/
    cp $res/icon.png $app/Contents/Resources/app/resources/
    # The release is only signed by the linker, and the changes above break even that: sign the
    # whole bundle again, ad hoc, nested code first (rcodesign's default, like codesign --deep).
    rcodesign sign $app
    runHook postInstall
  '';
  # As assembled: stripping or rewriting a Mach-O after signing breaks the signature.
  dontStrip = true;
  dontFixup = true;
  meta = {
    description = "Shoji's Electron client as a macOS app";
    homepage = "https://github.com/walnutgeek/shoji";
    license = lib.licenses.mit;
    platforms = lib.attrNames electron.hashes;
  };
}
