# A home-manager configuration with programs.shoji.enable (and on macOS programs.shoji.app.enable), built
# but not activated: it checks that the module evaluates against the real home-manager. CI runs it after
# `nix build .#shoji` (and .#shoji-app on macOS):
#   nix build --impure -f nix/hm-check.nix -o hm
# Impure because home-manager isn't an input of the flake (users bring their own); this takes its latest.
let
  # The checkout as a git flake, so its revision and build id are the ones `nix build .#shoji` used
  # and the package comes from the store instead of being built again.
  shoji = builtins.getFlake "git+file://${toString ../.}";
  hm = builtins.getFlake "github:nix-community/home-manager";
  pkgs = shoji.inputs.nixpkgs.legacyPackages.${builtins.currentSystem};
  darwin = pkgs.stdenv.hostPlatform.isDarwin;
in
(hm.lib.homeManagerConfiguration {
  inherit pkgs;
  modules = [
    shoji.homeManagerModules.default
    {
      home.username = "ci";
      home.homeDirectory = if darwin then "/Users/ci" else "/home/ci";
      home.stateVersion = "25.05";
      programs.shoji.enable = true;
      # On macOS the app too, copied as docs/nix.md suggests (this stateVersion would link it).
      programs.shoji.app.enable = darwin;
      targets.darwin.copyApps.enable = darwin;
      targets.darwin.linkApps.enable = false;
    }
  ];
}).activationPackage
