{
  description = "Shoji: a workspace client for a farm of coding agents";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      lib = nixpkgs.lib;
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" "x86_64-darwin" ];
      # mise.toml owns the bun and hc versions; nix/bun.json holds the hashes of that bun's releases.
      mise = builtins.fromTOML (builtins.readFile ./mise.toml);
      pin = lib.importJSON ./nix/bun.json;
      bunVersion =
        if pin.version == mise.tools.bun then pin.version
        else throw "nix/bun.json is for bun ${pin.version}, mise.toml pins ${mise.tools.bun}; run: bun run scripts/bun-pin.ts --update";
      # The build id the gateway compares (src/build.ts): the flake's revision, so an upgrade replaces the running gateway.
      build = self.shortRev or self.dirtyShortRev or "dirty";
      perSystem = lib.genAttrs systems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          bun = pkgs.callPackage ./nix/bun.nix { version = bunVersion; inherit (pin) hashes; };
        in
        {
          inherit pkgs bun;
          shoji = pkgs.callPackage ./nix/shoji.nix { inherit bun build; hcVersion = mise.env.HC_VERSION; };
        });
    in
    {
      packages = lib.mapAttrs (_: s: { inherit (s) shoji; default = s.shoji; }) perSystem;
      devShells = lib.mapAttrs (_: s: { default = s.pkgs.mkShell { packages = [ s.bun ]; }; }) perSystem;
      # programs.shoji.enable; home-manager comes from the user's own config, not from here.
      homeManagerModules = rec { shoji = import ./nix/home-manager.nix self; default = shoji; };
    };
}
