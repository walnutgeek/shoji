# The node_modules a build needs: the packages named in `roots` and their dependencies, as `dir`/bun.lock
# pins them, for the host platform.
#   shoji (shoji.nix): what `bun build --compile` bundles, package.json's dependencies; dev dependencies
#     (types, typescript, puppeteer) aren't needed to compile.
#   Shoji.app (shoji-app.nix): the client's, with the dev dependencies `electron-vite build` needs.
# Each package is its own fixed-output fetch, checked by the sha512 bun.lock records, so a bun.lock
# change needs no hash updated here. No package's install script runs (electron's would download it).
# No defaults for name, dir and roots: callPackage fills any argument it isn't given from pkgs.
{ lib, stdenv, runCommand, fetchurl, name, dir, roots }:
let
  # bun.lock is JSON with trailing commas, which builtins.fromJSON refuses, but it puts one package per line:
  #   "key": ["name@version", "", { meta }, "sha512-..."],
  # An empty second field is the npm registry; a package from anywhere else doesn't match and fails below.
  # The `.` stands for the `[` and no brackets or braces are matched: regex engines differ on escaping them.
  # The meta has trailing commas too, as in `"cpu": [ "x64", "arm64", ]`; they're dropped before fromJSON.
  entry = builtins.match ''[[:space:]]*"([^"]+)": ."([^"]+)@([^@"]+)", "", (.*), "(sha512-[^"]+)".*'';
  json = s: builtins.fromJSON (lib.replaceStrings [ ", ]" ", }" ",]" ",}" ] [ " ]" " }" "]" "}" ] s);
  packages = lib.listToAttrs (map
    (m: {
      name = builtins.elemAt m 0;
      value = {
        name = builtins.elemAt m 1;
        version = builtins.elemAt m 2;
        meta = json (builtins.elemAt m 3);
        hash = builtins.elemAt m 4;
      };
    })
    (lib.filter (m: m != null) (map entry (lib.splitString "\n" (builtins.readFile (dir + "/bun.lock"))))));

  # A key is a node_modules path: "a/b" is b nested under a. A scoped name ("@x/y") is one segment.
  segments = key:
    let
      go = ps:
        if ps == [ ] then [ ]
        else if lib.hasPrefix "@" (lib.head ps) then [ "${lib.head ps}/${builtins.elemAt ps 1}" ] ++ go (lib.drop 2 ps)
        else [ (lib.head ps) ] ++ go (lib.tail ps);
    in
    go (lib.splitString "/" key);

  # Node's lookup: a dependency of `parent` is the nearest one up the tree from it, or null.
  lookup = parent: dep:
    let segs = if parent == "" then [ ] else segments parent;
    in lib.findFirst (k: packages ? ${k}) null
      (map (n: lib.concatStringsSep "/" (lib.take n segs ++ [ dep ])) (lib.reverseList (lib.range 0 (lib.length segs))));
  resolve = parent: dep:
    let k = lookup parent dep;
    in if k != null then k
    else throw "bun.lock: no npm registry package ${dep} for ${if parent == "" then "package.json" else parent}";

  # npm's os, cpu and libc fields, as bun.lock keeps them: a name or a list, "none" for none; left out, any.
  # Native builds (rolldown's, lightningcss') are optional dependencies, one per platform: only the host's is wanted.
  host = {
    os = if stdenv.hostPlatform.isDarwin then "darwin" else "linux";
    cpu = if stdenv.hostPlatform.isAarch64 then "arm64" else "x64";
    libc = "glibc";
  };
  fits = meta: lib.all (f: !(meta ? ${f}) || lib.elem host.${f} (lib.toList meta.${f})) [ "os" "cpu" "libc" ];

  # A package's dependencies, then its optional ones and the peers not marked optional (bun installs
  # those too), when bun.lock has them and they fit this platform.
  depsOf = key:
    let
      meta = packages.${key}.meta;
      peers = lib.subtractLists (meta.optionalPeers or [ ]) (lib.attrNames (meta.peerDependencies or { }));
      optional = lib.filter (k: k != null && fits packages.${k}.meta)
        (map (lookup key) (lib.attrNames (meta.optionalDependencies or { }) ++ peers));
    in
    map (resolve key) (lib.attrNames (meta.dependencies or { })) ++ optional;

  closure = map (x: x.key) (builtins.genericClosure {
    startSet = map (d: { key = resolve "" d; }) roots;
    operator = { key }: map (k: { key = k; }) (depsOf key);
  });

  tarball = p: fetchurl {
    url = "https://registry.npmjs.org/${p.name}/-/${baseNameOf p.name}-${p.version}.tgz";
    inherit (p) hash;
  };
  path = key: "node_modules/" + lib.concatStringsSep "/node_modules/" (segments key);
in
runCommand name { } (''
  mkdir -p $out
  cd $out
'' + lib.concatMapStrings
  (key: ''
    mkdir -p ${path key}
    tar -xzf ${tarball packages.${key}} -C ${path key} --strip-components=1
  '')
  closure + ''
  chmod -R u+rwX,go+rX $out
'')
