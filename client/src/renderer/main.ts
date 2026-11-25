// One terminal tile: xterm.js (WebGL renderer) attached through the runtime adapter.
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import type { ShojiApi } from "../shared/api";

declare global {
  interface Window {
    shoji: ShojiApi;
    /** For the smoke test: the tile's xterm. */
    shojiTerm?: Terminal;
  }
}

const { tile } = window.shoji;
const el = document.getElementById("tile")!;
const term = new Terminal({ scrollback: 10_000, fontFamily: "monospace", fontSize: 14, allowProposedApi: true });
const fit = new FitAddon();
term.loadAddon(fit);
term.open(el);
try {
  const webgl = new WebglAddon();
  webgl.onContextLoss(() => webgl.dispose());
  term.loadAddon(webgl);
} catch (e) {
  console.warn("WebGL renderer unavailable, using the DOM renderer", e);
}
fit.fit();
window.shojiTerm = term;

// Acknowledge output once xterm has written it: that is hc's credit flow control.
tile.onData((bytes) => term.write(bytes, () => tile.consumed(bytes.byteLength)));
tile.onEnd((ended) => {
  term.write(`\r\n\x1b[2m[${ended.reason}${ended.exitCode === null ? "" : ` ${ended.exitCode}`}]\x1b[0m\r\n`);
});
// While the line is down the screen stays as it was, dimmed under a "reconnecting" overlay;
// hc's first paint after reattaching brings it up to date.
const overlay = document.getElementById("reconnecting")!;
tile.onLink((state) => overlay.classList.toggle("shown", state === "reconnecting"));
term.onData((data) => tile.input(data));
term.onResize(({ cols, rows }) => tile.resize({ cols, rows }));
new ResizeObserver(() => fit.fit()).observe(el);

void tile.open({ cols: term.cols, rows: term.rows }).then(
  ({ address }) => {
    document.title = `Shoji — ${address}`;
    term.focus();
  },
  (e: Error) => term.write(`\x1b[31mcannot reach the box: ${e.message}\x1b[0m\r\n`),
);
