# Install with Nix

The flake builds `shoji` from source for the machine it runs on (`x86_64-linux`, `aarch64-linux`, `aarch64-darwin`, `x86_64-darwin`):

```sh
nix profile install github:walnutgeek/shoji
```

Or as a flake input, pinned by your own `flake.lock`:

```nix
inputs.shoji.url = "github:walnutgeek/shoji";
# then: shoji.packages.${system}.shoji (also .default)
```

The package holds:

| Path | |
|---|---|
| `bin/shoji` | the binary; its build id is the flake revision, so an upgrade replaces the running gateway on the next `show` |
| `bin/show` | a symlink to `shoji` |
| `share/shoji/skills/shoji-kit/SKILL.md` | the kit skill |
| `share/shoji/install-hc.sh` | installs hc; with no argument, the pinned version |
| `share/shoji/hc-version` | that pinned version (`HC_VERSION` in `mise.toml`) |

The package only puts files in the store. The rest is still yours, unless you use the home-manager module below: the client and the gateway supervisor run `~/.local/bin/shoji` and `~/.local/bin/show`, so run the package's `bin/shoji install-local`, which copies it there (a link into the store would keep a running supervisor on the old build, see below) and does the rest of [what install-local does](install.md#what-install-local-does).

## Shoji.app (macOS)

On `aarch64-darwin` and `x86_64-darwin` the flake also builds the client as an app:

```sh
nix build github:walnutgeek/shoji#shoji-app    # result/Applications/Shoji.app
```

It is the Electron release the client pins (`client/bun.lock`; `nix/electron.json` holds the hashes) with the client built inside, renamed to Shoji and signed ad hoc: no Apple identity or notarization, which is enough on the machine that built it. It reaches boxes as `bun run dev` does, and for a local box it runs `~/.local/bin/shoji` and hc, so install those too; the home-manager module below does both. On Linux, install the release's `.deb` or `.tar.gz` (see [Packages](install.md#packages)), or run the client from a checkout.

## home-manager

`homeManagerModules.default` does all of that. With home-manager on its own:

```nix
{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  inputs.home-manager.url = "github:nix-community/home-manager";
  inputs.home-manager.inputs.nixpkgs.follows = "nixpkgs";
  inputs.shoji.url = "github:walnutgeek/shoji";
  inputs.shoji.inputs.nixpkgs.follows = "nixpkgs";

  outputs = { nixpkgs, home-manager, shoji, ... }: {
    homeConfigurations.me = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.x86_64-linux;
      modules = [
        shoji.homeManagerModules.default
        { programs.shoji.enable = true; /* plus home.username etc. */ }
      ];
    };
  };
}
```

As a module of nix-darwin or NixOS, with home-manager's own module imported there:

```nix
home-manager.users.me = {
  imports = [ shoji.homeManagerModules.default ];
  programs.shoji.enable = true;
};
```

On each activation it:

- links the kit skill into `~/.claude/skills/shoji-kit/` and `~/.agents/skills/shoji-kit/`, replacing plain copies `install.sh` left there;
- runs the package's `shoji install-local` ([what install-local does](install.md#what-install-local-does)): it copies the package's `shoji` to `~/.local/bin/shoji` (a copy, not a link; only when that isn't the same build already, renamed over the old one) and links `show` to it, installs the status hooks and the pi extension, and hc at the pinned version. It finds the skill links current and leaves them.

hc stays outside the store, in `~/.local/bin`: install-local leaves it alone when it is already the pinned version (or newer), and upgrades it with `herdr-core update --from` so terminals keep running (on macOS, as the signed `Herdr Core.app`). On NixOS the downloaded `herdr-core` has to run as is; install-local refuses one that doesn't. A hooks or hc step that fails (offline, or a `settings.json` home-manager made read-only) prints a warning and doesn't fail the switch; only a binary that didn't get into `~/.local/bin` does. A second activation changes nothing.

**Upgrade:** update the `shoji` input and switch. The new binary's build id is the new flake revision. The next `show` sees the running gateway's build id differ and replaces it; so does a running supervisor, because it reruns `~/.local/bin/shoji`, which the copy replaced. (Through a link, the supervisor would rerun its old store path and put the old gateway back.)

On macOS, `programs.shoji.app.enable = true;` installs Shoji.app too: it goes into `home.packages`, and home-manager puts it in `~/Applications/Home Manager Apps`. From `home.stateVersion = "25.11"` home-manager copies apps there (`targets.darwin.copyApps`); older state versions link them into the store (`targets.darwin.linkApps`), and Spotlight doesn't find a linked app. To copy with an older state version:

```nix
programs.shoji.app.enable = true;
targets.darwin.copyApps.enable = true;
targets.darwin.linkApps.enable = false;
```

The app comes from the same input as the binary, so one update and switch moves both to the same revision. On Linux the option fails the switch.

`programs.shoji.package` and `programs.shoji.app.package` pick other builds. Turning the module off leaves the copied binary, hc and the hooks in place. CI builds a configuration with the module (`nix/hm-check.nix`) but can't activate it; [docs/home-manager-checklist.md](home-manager-checklist.md) is the check by hand on a real machine.
