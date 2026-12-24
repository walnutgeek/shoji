// Where Shoji is installed from, here once for the main process and the renderer alike: the
// install script (scripts/install.sh on main) and the releases page. Both install commands are
// built from the one URL, so a move of the script is one edit. Pure.

/** scripts/install.sh, as `curl … | sh` fetches it. */
export const INSTALL_SH_URL = "https://raw.githubusercontent.com/walnutgeek/shoji/main/scripts/install.sh";

/** The releases page every download is under; `SHOJI_RELEASES_URL` points elsewhere (tests), as for scripts/install.sh. */
export const RELEASES_URL = "https://github.com/walnutgeek/shoji/releases";

/** On a laptop: installs (or upgrades) the app (install.sh's laptop mode). */
export const LAPTOP_INSTALL = `curl -fsSL ${INSTALL_SH_URL} | sh`;

/** On a box: installs the shoji CLI only (install.sh --cli-only), for a headless machine. */
export const BOX_INSTALL = `curl -fsSL ${INSTALL_SH_URL} | sh -s -- --cli-only`;
