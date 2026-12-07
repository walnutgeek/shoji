# The node_modules `bun build --compile` bundles: package.json's dependencies and theirs, as bun.lock pins them.
# Each package is its own fixed-output fetch, checked by the sha512 bun.lock records, so a bun.lock
# change needs no hash updated here. Dev dependencies (types, typescript, puppeteer) aren't needed to compile.
{ lib, runCommand, fetchurl }:
let
  # bun.lock is JSON with trailing commas, which builtins.fromJSON refuses, but it puts one package per line:
  #   "key": ["name@version", "", { meta }, "sha512-..."],
  # An empty second field is the npm registry; a package from anywhere else doesn't match and fails below.
  # The `.` stands for the `[` and no brackets or braces are matched: regex engines differ on escaping them.
  entry = builtins.match ''[[:space:]]*"([^"]+)": ."([^"]+)@([^@"]+)", "", (.*), "(sha512-[^"]+)".*'';
  packages = lib.listToAttrs (map
    (m: {
      name = builtins.elemAt m 0;
      value = {
        name = builtins.elemAt m 1;
        version = builtins.elemAt m 2;
        meta = builtins.fromJSON (builtins.elemAt m 3);
        hash = builtins.elemAt m 4;
      };
    })
    (lib.filter (m: m != null) (map entry (lib.splitString "\n" (builtins.readFile ../bun.lock)))));

  # A key is a node_modules path: "a/b" is b nested under a. A scoped name ("@x/y") is one segment.
  segments = key:
    let
      go = ps:
        if ps == [ ] then [ ]
        else if lib.hasPrefix "@" (lib.head ps) then [ "${lib.head ps}/${builtins.elemAt ps 1}" ] ++ go (lib.drop 2 ps)
        else [ (lib.head ps) ] ++ go (lib.tail ps);
    in
    go (lib.splitString "/" key);

  # Node's lookup: a dependency of `parent` is the nearest one up the tree from it.
  resolve = parent: dep:
    let segs = if parent == "" then [ ] else segments parent;
    in lib.findFirst (k: packages ? ${k})
      (throw "bun.lock: no npm registry package ${dep} for ${if parent == "" then "package.json" else parent}")
      (map (n: lib.concatStringsSep "/" (lib.take n segs ++ [ dep ])) (lib.reverseList (lib.range 0 (lib.length segs))));

  depsOf = key:
    let meta = packages.${key}.meta;
    in lib.attrNames ((meta.dependencies or { }) // (meta.optionalDependencies or { }));

  roots = lib.attrNames ((lib.importJSON ../package.json).dependencies or { });
  closure = map (x: x.key) (builtins.genericClosure {
    startSet = map (d: { key = resolve "" d; }) roots;
    operator = { key }: map (d: { key = resolve key d; }) (depsOf key);
  });

  tarball = p: fetchurl {
    url = "https://registry.npmjs.org/${p.name}/-/${baseNameOf p.name}-${p.version}.tgz";
    inherit (p) hash;
  };
  dir = key: "node_modules/" + lib.concatStringsSep "/node_modules/" (segments key);
in
runCommand "shoji-node-modules" { } (''
  mkdir -p $out
  cd $out
'' + lib.concatMapStrings
  (key: ''
    mkdir -p ${dir key}
    tar -xzf ${tarball packages.${key}} -C ${dir key} --strip-components=1
  '')
  closure + ''
  chmod -R u+rwX,go+rX $out
'')
