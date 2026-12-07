# A home-manager configuration with programs.shoji.enable, built but not activated: it checks that
# the module evaluates against the real home-manager. CI runs it after `nix build .#shoji`:
#   nix build --impure -f nix/hm-check.nix -o hm
# Impure because home-manager isn't an input of the flake (users bring their own); this takes its latest.
let
  # The checkout as a git flake, so its revision and build id are the ones `nix build .#shoji` used
  # and the package comes from the store instead of being built again.
  shoji = builtins.getFlake "git+file://${toString ../.}";
  hm = builtins.getFlake "github:nix-community/home-manager";
  pkgs = shoji.inputs.nixpkgs.legacyPackages.${builtins.currentSystem};
in
(hm.lib.homeManagerConfiguration {
  inherit pkgs;
  modules = [
    shoji.homeManagerModules.default
    {
      home.username = "ci";
      home.homeDirectory = if pkgs.stdenv.hostPlatform.isDarwin then "/Users/ci" else "/home/ci";
      home.stateVersion = "25.05";
      programs.shoji.enable = true;
    }
  ];
}).activationPackage
