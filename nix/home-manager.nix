# home-manager module: programs.shoji.enable does what scripts/install.sh does (the package's
# `shoji install-local`), from the flake's package, and links the kit skill from the store;
# programs.shoji.app.enable installs the client as Shoji.app on macOS.
# Imported by flake.nix as `import ./nix/home-manager.nix self`.
self:
{ config, lib, pkgs, ... }:
let
  cfg = config.programs.shoji;
  system = pkgs.stdenv.hostPlatform.system;
  # What install-local and the install-hc.sh inside it run (`sh` comes from bash). Activation starts with a
  # minimal PATH, so they come from pkgs. On macOS the system's tools come last: the script calls
  # /usr/bin/codesign, and hc's bundle install may need others.
  hcPath = lib.makeBinPath [ pkgs.bash pkgs.coreutils pkgs.curl pkgs.gnutar pkgs.gzip pkgs.gnused pkgs.gawk ]
    + lib.optionalString pkgs.stdenv.hostPlatform.isDarwin ":/usr/bin:/bin:/usr/sbin:/sbin";
in
{
  options.programs.shoji = {
    enable = lib.mkEnableOption "Shoji (shoji and show in ~/.local/bin, the kit skill, status hooks, and the pinned hc)";
    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${system}.shoji;
      defaultText = lib.literalExpression "shoji.packages.\${pkgs.stdenv.hostPlatform.system}.shoji";
      description = "The shoji package: its bin/shoji runs install-local, and share/shoji has the kit skill.";
    };
    app = {
      enable = lib.mkEnableOption "Shoji.app, the client, in ~/Applications/Home Manager Apps (macOS only)";
      package = lib.mkOption {
        type = lib.types.package;
        # Only darwin systems have it; on Linux the assertion below stops the switch before this is read.
        default = self.packages.${system}.shoji-app;
        defaultText = lib.literalExpression "shoji.packages.\${pkgs.stdenv.hostPlatform.system}.shoji-app";
        description = "The Shoji.app package, with the app in Applications/.";
      };
    };
  };

  config = lib.mkMerge [
    (lib.mkIf cfg.enable {
      # force: install-local (scripts/install.sh) puts plain copies here; they are ours either way.
      home.file.".claude/skills/shoji-kit/SKILL.md" = {
        source = "${cfg.package}/share/shoji/skills/shoji-kit/SKILL.md";
        force = true;
      };
      home.file.".agents/skills/shoji-kit/SKILL.md" = {
        source = "${cfg.package}/share/shoji/skills/shoji-kit/SKILL.md";
        force = true;
      };

      # The package's own `shoji install-local` (src/install-local.ts), as scripts/install.sh runs it:
      # - a copy of the binary in ~/.local/bin/shoji, not a link into the store. The gateway
      #   supervisor reruns the binary at its own path (process.execPath, symlinks resolved):
      #   through a link that is the old store path, and an old supervisor would keep replacing the
      #   new gateway with the old one. install-local copies its own execPath, the store file, and
      #   renames it over the old one, so that path becomes the new binary. It leaves a binary of
      #   the same build alone;
      # - show linked to it, claude's status hooks, pi's status extension;
      # - hc at the pinned version into ~/.local/bin, not the store: an upgrade goes through
      #   `herdr-core update --from` so terminals keep running, and macOS installs the signed
      #   Herdr Core.app;
      # - the kit skill: after linkGeneration, so it finds the links above, with the same text, and
      #   leaves them be.
      # Each step leaves what is already right alone, so a second activation changes nothing.
      # A failed hooks or hc step warns instead of failing the switch: an offline switch can't
      # download hc, and a settings.json managed by home-manager is read-only to the hooks. Only a
      # binary that didn't get into place fails it.
      home.activation.shoji = lib.hm.dag.entryAfter [ "writeBoundary" "linkGeneration" ] ''
        (
          # ~/.local/bin last: activation's PATH says nothing about the user's shell, so without it
          # install-local would always note that it is missing.
          export PATH=${hcPath}:$PATH:$HOME/.local/bin
          pkg=${cfg.package}
          if ! run "$pkg/bin/shoji" install-local; then
            if [ "$("$HOME/.local/bin/shoji" build-id 2>/dev/null)" != "$("$pkg/bin/shoji" build-id)" ]; then
              echo "shoji: install-local didn't put shoji in ~/.local/bin; see above" >&2
              exit 1
            fi
            echo "shoji: warning: install-local couldn't do every step (hooks or hc); see above" >&2
          fi
        )
      '';
    })

    # Into home.packages: home-manager puts the Applications/ of those into ~/Applications/Home Manager Apps,
    # as links (targets.darwin.linkApps) or, from stateVersion 25.11, as copies Spotlight finds (copyApps).
    (lib.mkIf cfg.app.enable {
      assertions = [ (lib.hm.assertions.assertPlatform "programs.shoji.app" pkgs lib.platforms.darwin) ];
      home.packages = lib.optional pkgs.stdenv.hostPlatform.isDarwin cfg.app.package;
    })
  ];
}
