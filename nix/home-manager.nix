# home-manager module: programs.shoji.enable does what scripts/install.sh does, from the flake's package;
# programs.shoji.app.enable installs the client as Shoji.app on macOS.
# Imported by flake.nix as `import ./nix/home-manager.nix self`.
self:
{ config, lib, pkgs, ... }:
let
  cfg = config.programs.shoji;
  system = pkgs.stdenv.hostPlatform.system;
  # What the activation and install-hc.sh run. Activation starts with a minimal PATH, so they come from pkgs.
  # On macOS the system's tools come last: the script calls /usr/bin/codesign, and hc's bundle install may need others.
  hcPath = lib.makeBinPath [ pkgs.coreutils pkgs.diffutils pkgs.curl pkgs.gnutar pkgs.gzip pkgs.gnused pkgs.gawk ]
    + lib.optionalString pkgs.stdenv.hostPlatform.isDarwin ":/usr/bin:/bin:/usr/sbin:/sbin";
in
{
  options.programs.shoji = {
    enable = lib.mkEnableOption "Shoji (shoji and show in ~/.local/bin, the kit skill, status hooks, and the pinned hc)";
    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${system}.shoji;
      defaultText = lib.literalExpression "shoji.packages.\${pkgs.stdenv.hostPlatform.system}.shoji";
      description = "The shoji package, with install-hc.sh and the hc pin in share/shoji.";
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
      # force: scripts/install.sh put plain copies here; they are ours either way.
      home.file.".claude/skills/shoji-kit/SKILL.md" = {
        source = "${cfg.package}/share/shoji/skills/shoji-kit/SKILL.md";
        force = true;
      };
      home.file.".agents/skills/shoji-kit/SKILL.md" = {
        source = "${cfg.package}/share/shoji/skills/shoji-kit/SKILL.md";
        force = true;
      };

      # Each step leaves what is already right alone, so a second activation changes nothing.
      # A failed step warns instead of failing the switch: an offline switch can't download hc,
      # and a settings.json managed by home-manager is read-only to install-claude-hooks.
      home.activation.shoji = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        (
          export PATH=${hcPath}:$PATH
          pkg=${cfg.package}
          bin=$HOME/.local/bin
          warn() { echo "shoji: warning: $*" >&2; }

          # A copy, not a link into the store. The gateway supervisor reruns the binary at its own
          # path (process.execPath, symlinks resolved): through a link that is the old store path,
          # and an old supervisor would keep replacing the new gateway with the old one. A copy
          # renamed over the old file, as install.sh does, makes that path the new binary.
          if ! cmp -s "$pkg/bin/shoji" "$bin/shoji"; then
            run mkdir -p "$bin"
            run install -m 755 "$pkg/bin/shoji" "$bin/shoji.new"
            run mv -f "$bin/shoji.new" "$bin/shoji"
          fi
          [ "$(readlink "$bin/show" 2>/dev/null)" = shoji ] || run ln -sf shoji "$bin/show"

          # Neither changes a settings.json or the pi extension that is already right (the hook
          # script itself is rewritten each time, with the same content).
          run "$bin/shoji" install-claude-hooks || warn "install-claude-hooks failed; see above"
          run "$bin/shoji" install-pi-extension || warn "install-pi-extension failed; see above"
          # Into ~/.local/bin, not the store: an upgrade goes through `herdr-core update --from` so
          # terminals keep running, and macOS installs the signed Herdr Core.app. The script exits
          # early when that version is already installed.
          run "$pkg/share/shoji/install-hc.sh" "$(cat "$pkg/share/shoji/hc-version")" \
            || warn "installing hc $(cat "$pkg/share/shoji/hc-version") failed; see above"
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
