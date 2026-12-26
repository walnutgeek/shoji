// Electron main: one window, several boxes (ticket 18), each box's spaces from its own `shoji`
// doc, terminal tiles in a row. Each box has its own line to its hc core, its own gateway terminal
// and forwarded port, and its own layout file, exactly as one box had before.
//   SHOJI_BOX      comma list of boxes, each an ssh target or "local" (hc on this machine). Set,
//                  it overrides the list this client remembers (`<config>/.boxes.json`, changed
//                  with + box and × in the sidebar) and leaves it as it was; unset, the remembered
//                  list, else "local"
//   SHOJI_HC       herdr-core for a local box (default ~/.local/bin/herdr-core)
//   SHOJI_HC_HOME  a scratch dir: the local hc gets its own HOME/XDG dirs there, and is stopped on
//                  quit unless SHOJI_HC_KEEP=1
//   SHOJI_AGENTS   JSON, the program each agent kind runs, e.g. {"claude":["claude"],"pi":["pi"]}, for
//                  entries that give none (dev and tests); set, a box without box.json offers both
//                  kinds without asking its login shell
//   SHOJI_CONFIG_DIR  where this client keeps its own state: layouts, .boxes.json, .window.json
//                     (default ~/.config/shoji)
//   SHOJI_SSH      the ssh program (default ssh)
//   SHOJI_GATEWAY  JSON argv of a box's gateway supervisor, run as the hc terminal shoji-gateway
//                  (default: the installed `shoji gateway --supervise`), or "off"
//   SHOJI_GATEWAY_PORT        the gateway's port on each box (default 7717)
//   SHOJI_GATEWAY_LOCAL_PORT  the local end of the first ssh box's forward (default: a free port;
//                             every other ssh box gets a free port)
//   SHOJI_SPACE_VIEWER  "off": a new space opens its agent tile only, no viewer tile (tests)
//   SHOJI_BUNDLED_SHOJI  read only in a checkout (e2e): a `shoji` to treat as the packaged app's own, so the setup
//                        screen (ticket 36, setup.ts) can be tried from a checkout
//   SHOJI_RELEASES_URL, SHOJI_UPDATE_AS  the update check's releases page, and in a checkout a
//                       packaged app to act as (tests; see update-check.ts)
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, Menu, nativeImage, type WebContents } from "electron";
import { HcError } from "../runtime/hc/connection";
import { connectBox, freeLocalPort, isolatedEnv, scratchHcEnv, type Transport } from "../runtime/connect";
import type { AttachOptions, BoxRuntime, Size, TerminalLink } from "../runtime/runtime";
import { TooLarge } from "../runtime/runtime";
import type { SpaceAgent } from "../space/doc";
import type { KindPrograms } from "../space/agents";
import { BoxAgents } from "../space/box-agents";
import { AccountChecks } from "../space/account-checks";
import { BoxSpaces, type AgentTileOpts, type TileOpts } from "../space/spaces";
import { DEFAULT_GATEWAY_PORT, gatewayArgv, keepGateway, restartGateway } from "../space/gateway";
import { probeBoxCli } from "../space/box-cli";
import { afterSetup, judgeBoxCli, linkSaysMissing, type BoxCli, type SetupReport } from "../setup/setup";
import { LocalSetup } from "./setup";
import { watchFeed } from "../space/feed";
import { addBox, isLocal, knownSpaces, parentDir, parseBoxList, refKey, removeBox, splitRef, startingBoxes, type ClientPrefs } from "../space/box-set";
import type { BoxLink, BoxList, BoxState, PutResult } from "../shared/api";
import { configDir, loadClientState, loadPrefs, saveClientState, savePrefs, type SavedLayouts } from "./client-state";
import { parseSaved, type SavedLayout } from "../layout/follow";
import type { Cell, Column, TileDrop } from "../layout/columns";
import { viewerUrl, type Rect } from "../viewer/view";
import { isArtifactPath, openFragment } from "../links/artifact";
import { isServerTarget, serverFragment } from "../links/box-server";
import { Viewers } from "./viewers";
import { WindowKeeper } from "./window-keeper";
import { handleClipboard } from "./clipboard";
import { denyWindows, handleLinks } from "./links";
import { SettingsStore } from "./settings";
import { devToolsKey, menuTemplate } from "./menu";
import { handleSettings } from "./settings-ipc";
import { checkoutBuild } from "../settings/builds";
import { handleUpdates } from "./update-check";
import { grantLocalFonts } from "./permissions";
import { runSmokeTest, SMOKE_FLAG } from "./smoke";

const localHc = process.env.SHOJI_HC || join(homedir(), ".local", "bin", "herdr-core");
const scratchHome = process.env.SHOJI_HC_HOME;
if (scratchHome) mkdirSync(scratchHome, { recursive: true });
const hcEnv = scratchHome ? scratchHcEnv(process.env, scratchHome) : isolatedEnv(process.env);
const gatewayPort = Number(process.env.SHOJI_GATEWAY_PORT || DEFAULT_GATEWAY_PORT);
const gatewaySupervisor = parseGateway(process.env.SHOJI_GATEWAY);
const agentPrograms = parseAgents(process.env.SHOJI_AGENTS);
const configBase = configDir(process.env);
/** Set: the box list comes from SHOJI_BOX and is never written back (dev and tests). */
const boxOverride = parseBoxList(process.env.SHOJI_BOX) !== null;
const prefs: ClientPrefs = loadPrefs(configBase);
/** The window's place and the shown space, kept for the next start (`<config>/.window.json`). */
const windowKeeper = new WindowKeeper(configBase);
/** Whether a local box ran this session: a scratch one is stopped on quit. */
let localUsed = false;
/** The ssh box that gets SHOJI_GATEWAY_LOCAL_PORT (the first one made). */
let fixedPortTaken = false;
/** This client's settings (`<config>/.settings.json`), one copy for every window. */
const settingsStore = new SettingsStore(configBase);
/** This machine's shoji against the packaged app's own (ticket 36); a remembered Skip hooks is the setting's. */
const localSetup = new LocalSetup(app.isPackaged, process.env, () => settingsStore.get()["setup.skipHooks"]);

function savePrefsNow(): void {
  try {
    savePrefs(configBase, prefs);
  } catch (e) {
    console.error(`cannot save this client's boxes to ${configBase}:`, e);
  }
}

/** One box: its line, its spaces, and this client's layout of them, each made once and kept. */
class Box {
  private transport: Promise<Transport> | null = null;
  private rtP: Promise<BoxRuntime> | null = null;
  private spP: Promise<BoxSpaces> | null = null;
  /** The spaces once read, for what can't wait (which viewer tiles exist). */
  now: BoxSpaces | null = null;
  private clientState: SavedLayouts | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private stopFeed: (() => void) | null = null;
  private agents: BoxAgents | null = null;
  /** Its claude entries' accounts (ticket 28), checked with the entries. */
  private accounts: AccountChecks | null = null;
  /** Whether its gateway feed is being read now (for the e2e tests). */
  feedUp = false;
  /** An ssh box's shoji, as last asked (ticket 36); null for a local box, and until asked. */
  cli: BoxCli | null = null;
  closed = false;

  constructor(readonly name: string) {
    if (isLocal(name)) localUsed = true;
  }

  /**
   * How to reach the box. Over ssh, the gateway's port is forwarded on the same ssh, to one local
   * port picked once, so it stays the same across reconnects (ticket 12's viewer loads through it).
   */
  private transportOf(): Promise<Transport> {
    this.transport ??= (async (): Promise<Transport> => {
      if (isLocal(this.name)) return { kind: "local", command: localHc, env: hcEnv, gateway: { port: gatewayPort } };
      const fixed = !fixedPortTaken ? Number(process.env.SHOJI_GATEWAY_LOCAL_PORT || 0) : 0;
      fixedPortTaken = true;
      const localPort = await freeLocalPort(fixed);
      return { kind: "ssh", target: this.name, ssh: process.env.SHOJI_SSH || undefined, gateway: { port: gatewayPort, localPort } };
    })();
    return this.transport;
  }

  /**
   * The line to the box, made once. A box that can't be reached yet is retried with backoff, and
   * the window shows it reconnecting. On every connect, the box's gateway terminal is started if missing.
   */
  runtime(): Promise<BoxRuntime> {
    this.rtP ??= this.transportOf().then(async (t) => {
      const rt = await connectBox(this.name, t);
      if (this.closed) {
        rt.close();
        throw new Error(`${this.name} was forgotten`);
      }
      rt.onLink(() => {
        if (!this.closed) broadcast("box:link", linkOf(this.name, rt));
      });
      if (gatewaySupervisor) keepGateway(rt, { argv: gatewaySupervisor, onError: (e) => console.error(`cannot start the gateway terminal on ${this.name}:`, e) });
      // Whether an ssh box has the shoji its gateway runs: asked each time its line comes up.
      if (!isLocal(this.name)) {
        void this.checkCli(rt);
        rt.onLink(() => void this.checkCli(rt));
      }
      // What agents show there, for spaces whose viewer is folded or closed here (ticket 22).
      if (rt.gatewayPort) {
        this.stopFeed = watchFeed(rt.gatewayPort, (shown) => {
          if (!this.closed) broadcast("box:shown", this.name, shown);
        }, { onLine: (up) => (this.feedUp = up) });
      }
      return rt;
    });
    return this.rtP;
  }

  /**
   * Asks an ssh box which shoji it has, over its line; one whose line can't even start hc there
   * has none. Told to every window when the answer changes. Null for a local box.
   */
  async checkCli(given?: BoxRuntime): Promise<BoxCli | null> {
    if (isLocal(this.name)) return null;
    const rt = given ?? (await this.runtime());
    const expected = await localSetup.bundledBuild();
    let cli: BoxCli | null = this.cli;
    if (rt.link === "connected") cli = judgeBoxCli(this.name, await probeBoxCli(rt), expected);
    else if (linkSaysMissing(rt.linkProblem)) cli = judgeBoxCli(this.name, { state: "missing" }, expected);
    if (!this.closed && JSON.stringify(cli) !== JSON.stringify(this.cli)) {
      this.cli = cli;
      broadcast("box:cli", this.name, cli);
    }
    return this.cli;
  }

  /**
   * This machine was just set up (a local box): a line waiting for hc to appear tries again now,
   * and with another shoji binary installed, the gateway terminal is started again, so its
   * supervisor (of the old build) makes way for one of the new build, which replaces the gateway.
   */
  async setUp(report: SetupReport): Promise<void> {
    if (!this.rtP) return;
    const rt = await this.rtP;
    if (rt.link !== "connected") return rt.retryNow();
    const binary = report.steps.find((s) => s.id === "binary");
    if (!gatewaySupervisor || !binary || binary.error || (binary.action !== "create" && binary.action !== "update")) return;
    await restartGateway(rt, gatewaySupervisor).catch((e) => console.error(`cannot restart the gateway terminal on ${this.name}:`, e));
  }

  /** The box's agent entries (its box.json, else what its login shell finds), made with the line. */
  private agentsOf(rt: BoxRuntime): BoxAgents {
    if (this.agents) return this.agents;
    const a = BoxAgents.open(rt, { programs: agentPrograms, detect: !agentPrograms });
    this.agents = a;
    this.accounts = AccountChecks.open(rt, a);
    const tell = () => {
      if (!this.closed && this.now) this.broadcast(this.now);
    };
    a.onChange(tell);
    this.accounts.onChange(tell);
    return a;
  }

  spaces(): Promise<BoxSpaces> {
    const rtP = this.runtime();
    this.spP ??= rtP.then(async (rt) => {
      const s = await BoxSpaces.open(rt, { entries: this.agentsOf(rt), viewer: process.env.SHOJI_SPACE_VIEWER !== "off" });
      if (this.closed) {
        s.close();
        throw new Error(`${this.name} was forgotten`);
      }
      this.now = s;
      this.remember(s);
      s.onChange(() => {
        this.remember(s);
        this.broadcast(s);
        keepViewers();
      });
      return s;
    });
    // A failed start (reading the box's state, not reaching it: that is retried) is tried again on the next call.
    const sp = this.spP;
    sp.catch(() => {
      if (this.spP === sp) this.spP = null;
    });
    return sp;
  }

  /** Keeps the box's spaces as last seen, for a later run that can't reach it at startup. Written only when they change. */
  private remember(s: BoxSpaces): void {
    const known = knownSpaces(s.spaces());
    if (this.closed || JSON.stringify(known) === JSON.stringify(prefs.known[this.name] ?? null)) return;
    prefs.known[this.name] = known;
    savePrefsNow();
  }

  /** Every watching window gets the box's state anew. */
  private broadcast(s: BoxSpaces): void {
    const state = this.state(s);
    for (const w of watchers) if (!w.isDestroyed()) w.send("spaces:state", state);
  }

  state(s: BoxSpaces): BoxState {
    // The entries' names, kinds and notes only (and a claude entry's account, for the + tile dialog):
    // their commands and env stay in this process.
    const agents = this.agents?.choices()?.map((c) => (c.kind === "claude" ? { ...c, account: this.accounts?.reading(c.name) ?? null } : c)) ?? null;
    return { box: this.name, spaces: s.spaces(), unplaced: s.unplaced(), newerDoc: s.newerDoc(), agents, agentsProblem: this.agents?.problem() ?? null };
  }

  /** The + tile dialog opened on this box: accounts not checked in the last minute are checked. */
  tileDialogOpened(): void {
    this.accounts?.opened();
  }

  layouts(): SavedLayouts {
    return (this.clientState ??= loadClientState(configBase, this.name));
  }

  saveLayout(spaceId: string, layout: SavedLayout): void {
    this.layouts()[spaceId] = parseSaved(layout);
    this.saveTimer ??= setTimeout(() => this.saveLayouts(), 250);
  }

  saveLayouts(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.clientState) return;
    try {
      saveClientState(configBase, this.name, this.clientState);
    } catch (e) {
      console.error(`cannot save the layout to ${configBase}:`, e);
    }
  }

  close(): void {
    this.closed = true;
    this.stopFeed?.();
    this.saveLayouts();
    this.now?.close();
    this.agents?.close();
    this.accounts?.close();
    void this.spP?.then((s) => s.close(), () => {});
    void this.rtP?.then((rt) => rt.close(), () => {});
  }
}

/** The boxes, in the order added. */
const boxes = new Map<string, Box>();
for (const name of startingBoxes(process.env.SHOJI_BOX, prefs.boxes)) boxes.set(name, new Box(name));

function boxOf(name: string): Box {
  const b = boxes.get(name);
  if (!b) throw new Error(`no box ${name} here`);
  return b;
}

function listOf(): BoxList {
  const names = [...boxes.keys()];
  const known = Object.fromEntries(names.flatMap((b) => (prefs.known[b] ? [[b, prefs.known[b]]] : [])));
  const notSetUp = names.filter((b) => isLocal(b) && localSetup.localMissing());
  return { boxes: names, collapsed: prefs.collapsed.filter((b) => boxes.has(b)), lastDir: prefs.lastDir, lastAgent: prefs.lastAgent, known, notSetUp };
}

function broadcast(channel: string, ...args: unknown[]): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send(channel, ...args);
}

/** The box list changed: remembered (unless SHOJI_BOX set it), and every window told. */
function listChanged(): void {
  if (!boxOverride) prefs.boxes = [...boxes.keys()];
  savePrefsNow();
  broadcast("boxes:list", listOf());
}

/** Attached terminal tiles, by tile key (`box/tileId`). */
const terminalLinks = new Map<string, TerminalLink>();
/** The latest attach (or detach) asked for each tile: a link an older one still brings is detached again. */
const attaching = new Map<string, number>();
function nextAttach(key: string): number {
  const n = (attaching.get(key) ?? 0) + 1;
  attaching.set(key, n);
  return n;
}
/** Detaches the tile's terminal, also one still being attached. */
async function detachTile(key: string): Promise<void> {
  nextAttach(key);
  const a = terminalLinks.get(key);
  terminalLinks.delete(key);
  await a?.detach();
}
const watchers = new Set<WebContents>();
/** Each window's viewer tiles (`WebContentsView`s, by tile key), by the window's renderer. */
const viewers = new Map<WebContents, Viewers>();
/** The latest placement asked for each viewer tile: an older one still looking up its page is dropped. */
const placing = new Map<string, number>();
// For the e2e tests: each window's viewer views, and a view's page, by tile id (or tile key).
const byTileId = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [splitRef(k).id, v]));
Object.assign(globalThis as object, {
  shojiViewers: () => byTileId(Object.assign({}, ...[...viewers.values()].map((v) => v.info()))),
  shojiViewerContents: (tileId: string) => [...viewers.values()].map((v) => v.contents(tileId.includes("/") ? tileId : (v.tiles().find((k) => splitRef(k).id === tileId) ?? ""))).find(Boolean),
  // Which tiles this window holds a terminal link for.
  shojiTerminalLinks: () => [...terminalLinks.keys()].map((k) => splitRef(k).id),
  shojiTerminalLinkKeys: () => [...terminalLinks.keys()],
  // Which boxes' gateway feeds are being read (ticket 22).
  shojiFeeds: () => Object.fromEntries([...boxes.values()].map((b) => [b.name, b.feedUp])),
});

/** A closed viewer tile (here or by another client), or a forgotten box, takes its view with it. */
function keepViewers(): void {
  const keys = new Set<string>();
  for (const b of boxes.values()) for (const s of b.now?.spaces() ?? []) for (const t of s.tiles) if (t.type === "viewer") keys.add(refKey(b.name, t.id));
  for (const v of viewers.values()) v.keep(keys);
}

/** SHOJI_AGENTS: the program per kind for entries that give none; set, the box's kinds aren't detected (both are offered). */
function parseAgents(json: string | undefined): Partial<KindPrograms> | undefined {
  if (!json) return undefined;
  const v = JSON.parse(json) as Partial<KindPrograms>;
  for (const [k, argv] of Object.entries(v)) {
    if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string") || argv.length === 0) throw new Error(`SHOJI_AGENTS.${k}: expected a non-empty array of strings`);
  }
  return v;
}

function parseGateway(v: string | undefined): string[] | null {
  if (v === "off") return null;
  if (!v) return gatewayArgv(gatewayPort);
  const argv = JSON.parse(v) as unknown;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) throw new Error("SHOJI_GATEWAY: expected \"off\" or a non-empty array of strings");
  return argv;
}

function linkOf(box: string, rt: BoxRuntime): BoxLink {
  // The box's gateway listens on the configured port there; only this machine's end is forwarded.
  return { box, link: rt.link, problem: rt.linkProblem, gatewayPort: rt.gatewayPort, boxGatewayPort: rt.gatewayPort === null ? null : gatewayPort };
}

/** A tile key's box and the tile's terminal view there (a viewer tile has no terminal to attach or read). */
async function tileOf(key: string) {
  const { box, id } = splitRef(key);
  const b = boxOf(box);
  const s = await b.spaces();
  for (const space of s.spaces()) for (const t of space.tiles) if (t.id === id) {
    if (!t.address) throw new Error(`tile ${id} has no terminal`);
    return { box: b, spaces: s, tile: { ...t, address: t.address } };
  }
  throw new Error(`no tile ${id} on ${box}`);
}

// --- App identity ---------------------------------------------------------------------------------

// Run unpackaged, the app would be "Electron" (menus, About, Dock) with Electron's version.
// package.json's productName and version name it; the About panel and icons are set here.
// Electron loads resources/ from the repo: out/main is two levels below client/.
const ICON = join(import.meta.dirname, "../../resources/icon.png");
app.setName("Shoji");
app.setAboutPanelOptions({
  applicationName: "Shoji",
  applicationVersion: app.getVersion(),
  version: `Electron ${process.versions.electron}`,
  copyright: "© 2026 Walnut Geek · MIT License",
  website: "https://github.com/walnutgeek/shoji",
  iconPath: ICON,
});

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    ...windowKeeper.bounds(),
    title: "Shoji",
    icon: ICON,
    backgroundColor: "#1e1e1e",
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), sandbox: true, contextIsolation: true },
  });
  windowKeeper.track(win);
  const renderer = win.webContents;
  // A window.open here (xterm's own way to open a link) would be a bare Electron window: denied.
  denyWindows(renderer);
  renderer.on("before-input-event", (e, input) => {
    if (!devToolsKey(process.platform, app.isPackaged, input)) return;
    e.preventDefault();
    renderer.toggleDevTools();
  });
  const send = (channel: string, ...args: unknown[]) => {
    if (!renderer.isDestroyed()) renderer.send(channel, ...args);
  };
  viewers.set(renderer, new Viewers(win, {
    key: (key, outcome) => send("viewer:key", key, outcome),
    focused: (key) => send("viewer:focused", key),
    used: (key) => send("viewer:used", key),
  }));
  win.on("closed", () => viewers.delete(renderer));
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

// --- Boxes ---------------------------------------------------------------------------------------

ipcMain.handle("boxes:list", () => listOf());
ipcMain.handle("boxes:add", (_e, name: string) => {
  const list = addBox([...boxes.keys()], name);
  const added = list[list.length - 1]!;
  boxes.set(added, new Box(added));
  listChanged();
});
ipcMain.handle("boxes:remove", async (_e, name: string) => {
  const b = boxes.get(name);
  if (!b) return;
  boxes.delete(name);
  for (const [key, a] of [...terminalLinks]) {
    if (splitRef(key).box !== name) continue;
    terminalLinks.delete(key);
    void a.detach().catch(() => {});
  }
  b.close();
  prefs.collapsed = removeBox(prefs.collapsed, name);
  delete prefs.known[name];
  keepViewers();
  listChanged();
});
ipcMain.on("boxes:collapse", (_e, name: string, collapsed: boolean) => {
  prefs.collapsed = removeBox(prefs.collapsed, name);
  if (collapsed) prefs.collapsed.push(name);
  savePrefsNow();
  broadcast("boxes:list", listOf());
});
ipcMain.handle("window:last-space", () => windowKeeper.lastSpace);
ipcMain.on("window:set-last-space", (_e, key: string | null) => windowKeeper.setLastSpace(key));
ipcMain.handle("box:link",async (_e, box: string) => linkOf(box, await boxOf(box).runtime()));
ipcMain.handle("box:cli", (_e, box: string) => boxes.get(box)?.cli ?? null);
ipcMain.handle("box:check-cli", (_e, box: string) => boxes.get(box)?.checkCli() ?? null);

// --- Setting up this machine (ticket 36): the packaged app's own shoji install-local --------------

ipcMain.handle("setup:need", () => localSetup.need());
ipcMain.handle("setup:plan", () => localSetup.plan());
ipcMain.handle("setup:run", async (_e, skipHooks: boolean) => {
  const before = await localSetup.need();
  // The choice is remembered: the check at start leaves skipped hooks out too.
  try {
    settingsStore.set("setup.skipHooks", skipHooks === true);
  } catch (e) {
    console.error(`cannot save the Skip hooks choice to ${configBase}:`, e);
  }
  const out = await localSetup.apply(skipHooks === true);
  const need = await localSetup.need();
  broadcast("setup:need", need);
  let openForm: string | null = null;
  if (out.report?.ok) {
    await boxes.get("local")?.setUp(out.report);
    // A first run on a client with no boxes: local, and its new space form.
    const next = afterSetup({ kind: before.kind, ok: true, remembered: prefs.boxes, override: boxOverride, current: [...boxes.keys()] });
    if (next.boxes) {
      for (const b of next.boxes) if (!boxes.has(b)) boxes.set(b, new Box(b));
      listChanged();
    }
    openForm = next.openForm;
  }
  // Whether the local box can be reached now (its shoji in place, even after a run that failed later).
  broadcast("boxes:list", listOf());
  return { ...out, need, openForm };
});

// --- Viewer tiles --------------------------------------------------------------------------------

/** The page a viewer tile shows: the viewer for its space's project, through its box's gateway port here. Null without a gateway. */
async function viewerTarget(key: string): Promise<{ url: string; port: number } | null> {
  const { box, id } = splitRef(key);
  const b = boxOf(box);
  const s = await b.spaces();
  const space = s.spaces().find((x) => x.tiles.some((t) => t.id === id && t.type === "viewer"));
  const port = (await b.runtime()).gatewayPort;
  return space && port ? { url: viewerUrl(port, space.project), port } : null;
}

ipcMain.on("viewer:place", (e, key: string, rect: Rect | null) => {
  const v = viewers.get(e.sender);
  if (!v) return;
  const n = (placing.get(key) ?? 0) + 1;
  placing.set(key, n);
  if (!rect) return v.place(key, null, null);
  void viewerTarget(key).then(
    (target) => {
      if (placing.get(key) === n) v.place(key, rect, target);
    },
    () => {},
  );
});
ipcMain.handle("viewer:snapshot", (e, key: string) => viewers.get(e.sender)?.snapshot(key) ?? null);
ipcMain.on("viewer:focus", (e, key: string | null) => viewers.get(e.sender)?.focus(key));
ipcMain.on("viewer:open", (e, key: unknown, path: unknown) => {
  // Only a gateway artifact path ever goes into a viewer's URL: the renderer took it from a link a program on a box printed.
  if (typeof key === "string" && isArtifactPath(path)) viewers.get(e.sender)?.open(key, openFragment(path));
});
ipcMain.on("viewer:server", (e, key: unknown, target: unknown) => {
  // Likewise only a checked box server target (ticket 49): a port, a path and two short strings.
  if (typeof key === "string" && isServerTarget(target)) viewers.get(e.sender)?.open(key, serverFragment(target));
});
ipcMain.on("viewer:drop", (e, key: string) => {
  placing.delete(key);
  viewers.get(e.sender)?.drop(key);
});

// --- Spaces --------------------------------------------------------------------------------------

const spacesOf = (box: string) => boxOf(box).spaces();
ipcMain.handle("spaces:state", async (e, box: string) => {
  const b = boxOf(box);
  const s = await b.spaces();
  const sender = e.sender;
  if (!watchers.has(sender)) {
    watchers.add(sender);
    sender.once("destroyed", () => watchers.delete(sender));
  }
  return b.state(s);
});
ipcMain.handle("spaces:create", async (_e, box: string, opts: { dir: string; agent: SpaceAgent; size?: Size }) => {
  const space = await (await spacesOf(box)).createSpace(opts);
  // The next new space on this box starts beside this one.
  prefs.lastDir[box] = parentDir(space.dir);
  prefs.lastAgent[box] = opts.agent;
  savePrefsNow();
  broadcast("boxes:list", listOf());
  return space.id;
});
ipcMain.handle("spaces:complete-dir", async (_e, box: string, typed: string) => (await spacesOf(box)).completeDir(typed));
ipcMain.handle("spaces:rename", async (_e, box: string, spaceId: string, name: string) => {
  await (await spacesOf(box)).renameSpace(spaceId, name);
});
ipcMain.handle("spaces:remove", async (_e, box: string, spaceId: string) => {
  const s = await spacesOf(box);
  const space = s.spaces().find((x) => x.id === spaceId);
  for (const t of space?.tiles ?? []) await detachTile(refKey(box, t.id));
  await s.removeSpace(spaceId);
});
ipcMain.handle("spaces:add-shell", async (_e, box: string, spaceId: string, opts: TileOpts = {}) => {
  await (await spacesOf(box)).addShell(spaceId, opts);
});
ipcMain.handle("spaces:add-agent", async (_e, box: string, spaceId: string, opts: AgentTileOpts = {}) => {
  await (await spacesOf(box)).addAgent(spaceId, opts);
});
ipcMain.handle("spaces:add-viewer", async (_e, box: string, spaceId: string, opts: { id?: string; after?: string; afterColumn?: string; unlessOne?: boolean } = {}) => {
  await (await spacesOf(box)).addViewer(spaceId, opts);
});
ipcMain.handle("spaces:pin", async (_e, box: string, tileId: string, pinned: boolean) => {
  await (await spacesOf(box)).setPinned(tileId, pinned);
});
ipcMain.handle("spaces:set-heights", async (_e, box: string, spaceId: string, columnId: string, heights: number[]) => {
  await (await spacesOf(box)).setHeights(spaceId, columnId, heights);
});
ipcMain.handle("spaces:set-width-limits", async (_e, box: string, spaceId: string, columnId: string, limits: { min?: number | null; max?: number | null }) => {
  await (await spacesOf(box)).setWidthLimits(spaceId, columnId, limits);
});
ipcMain.handle("spaces:clear-width-limits", async (_e, box: string, spaceId: string, columnId: string) => {
  await (await spacesOf(box)).clearWidthLimits(spaceId, columnId);
});
ipcMain.handle("spaces:adopt-columns", async (_e, box: string, spaceId: string, columns: Column[]) => {
  await (await spacesOf(box)).adoptColumns(spaceId, columns);
});
ipcMain.handle("spaces:move-tile", async (_e, box: string, tileId: string, drop: TileDrop, cell?: Cell) => {
  await (await spacesOf(box)).moveTile(tileId, drop, { cell });
});
ipcMain.handle("spaces:move-column", async (_e, box: string, spaceId: string, columnId: string, index: number) => {
  await (await spacesOf(box)).moveColumn(spaceId, columnId, index);
});
ipcMain.handle("spaces:place", async (_e, box: string, terminal: string, spaceId: string, opts: { id?: string; after?: string } = {}) => {
  await (await spacesOf(box)).placeTerminal(terminal, spaceId, opts);
});

ipcMain.handle("layout:load", (_e, box: string) => boxOf(box).layouts());
ipcMain.on("spaces:tile-dialog-opened", (_e, box: string) => boxes.get(box)?.tileDialogOpened());
ipcMain.on("layout:save", (_e, box: string, spaceId: string, layout: SavedLayout) => boxes.get(box)?.saveLayout(spaceId, layout));

// --- Terminal tiles, by tile key -----------------------------------------------------------------

/**
 * The tile's terminal finished, or its box no longer has it (its hc was ended), since the
 * renderer last heard: the tile's next state shows that, so it is no error to report.
 */
function gone(e: unknown): boolean {
  return e instanceof HcError && (e.kind === "finished" || e.kind === "not_found");
}

ipcMain.handle("tile:attach", async (e, key: string, size: Size, options?: AttachOptions) => {
  const n = nextAttach(key);
  const { box, tile } = await tileOf(key);
  const rt = await box.runtime();
  await terminalLinks.get(key)?.detach();
  const sender = e.sender;
  const send = (channel: string, ...args: unknown[]) => {
    if (!sender.isDestroyed()) sender.send(channel, key, tile.address, ...args);
  };
  let a: TerminalLink;
  try {
    a = await rt.attach(tile.address, size, {
      onData: (bytes) => send("tile:data", bytes),
      onEnd: (ended) => {
        if (terminalLinks.get(key) === a) terminalLinks.delete(key);
        send("tile:end", ended);
      },
      // A dropped line: the tile shows "reconnecting" until hc's first paint comes back.
      onReconnecting: () => send("tile:link", "reconnecting"),
      onReattached: () => send("tile:link", "connected"),
    }, options);
  } catch (err) {
    if (gone(err)) return false;
    throw err;
  }
  if (box.closed || attaching.get(key) !== n) {
    await a.detach();
    return false;
  }
  terminalLinks.set(key, a);
  return true;
});
ipcMain.handle("tile:detach", (_e, key: string) => detachTile(key));
ipcMain.handle("tile:read", async (_e, key: string) => {
  const { box, tile } = await tileOf(key);
  try {
    return await (await box.runtime()).read(tile.address, 1000);
  } catch (err) {
    if (gone(err)) return null;
    throw err;
  }
});
ipcMain.handle("tile:put", async (_e, key: string, name: string, bytes: Uint8Array): Promise<PutResult> => {
  const { box, tile } = await tileOf(key);
  try {
    return await (await box.runtime()).put(tile.address, name, bytes);
  } catch (err) {
    // A rejection crosses IPC as a bare message: these two come back as results the UI can explain.
    if (err instanceof TooLarge) return { error: "too-large", size: err.size, limit: err.limit };
    if (gone(err)) return { error: "gone" };
    throw err;
  }
});
ipcMain.handle("tile:close-check", async (_e, key: string) => {
  const { box, id } = splitRef(key);
  return (await spacesOf(box)).closeCheck(id);
});
ipcMain.handle("tile:restart", async (_e, key: string, finished: string, size: Size, resume: boolean): Promise<{ error: string | null }> => {
  const { box, id } = splitRef(key);
  try {
    await (await spacesOf(box)).restartTile(id, { finished, size, resume });
    return { error: null };
  } catch (err) {
    // Not a rejection: that would reach the strip behind Electron's own words.
    return { error: err instanceof Error ? err.message : String(err) };
  }
});
ipcMain.handle("tile:close", async (_e, key: string, terminal: string | null, cell?: Cell) => {
  const { box, id } = splitRef(key);
  const s = await spacesOf(box);
  // Started again by another client since the window saw it: not what was closed, so its line stays too.
  const now = s.spaces().flatMap((x) => x.tiles).find((t) => t.id === id);
  if (now && now.terminal !== terminal) return;
  await detachTile(key);
  await s.closeTile(id, { cell, terminal: terminal ?? undefined });
});
ipcMain.on("tile:input", (_e, key: string, data: string) => terminalLinks.get(key)?.input(data));
ipcMain.on("tile:resize", (_e, key: string, size: Size) => terminalLinks.get(key)?.resize(size));
ipcMain.on("tile:consumed", (_e, key: string, bytes: number) => terminalLinks.get(key)?.consumed(bytes));
handleClipboard();
handleLinks();
/** This app's build (settings/builds.ts): a packaged app's release tag, a checkout's from git. Asked once. */
let appBuildP: Promise<string> | null = null;
function appBuild(): Promise<string> {
  appBuildP ??= app.isPackaged
    ? Promise.resolve(`v${app.getVersion()}`)
    : new Promise((resolve) => {
        // out/main is two levels below client/, three below the repo.
        execFile("git", ["describe", "--tags", "--long", "--match", "v*", "--dirty"], { cwd: join(import.meta.dirname, "../../.."), encoding: "utf8" },
          (_err, stdout) => resolve(checkoutBuild(stdout ?? "")));
      });
  return appBuildP;
}
handleSettings(settingsStore, async () => {
  const [build, cli] = await Promise.all([appBuild(), localSetup.installed()]);
  return { app: build, cli: cli.state === "missing" ? { installed: false } : { installed: true, build: cli.build }, setUp: localSetup.bundled !== null };
});

// The packaged app's start check (smoke.ts) opens no client window, and checks for no update.
if (process.argv.includes(SMOKE_FLAG)) runSmokeTest();
else void app.whenReady().then(() => {
  handleUpdates(settingsStore, configBase);
  // What this machine needs (and, for the same build, install-local's one dry run), asked now
  // beside the window's start rather than after it; the renderer asks for the same promise.
  void localSetup.need();
  app.dock?.setIcon(nativeImage.createFromPath(ICON));
  const menu = menuTemplate(process.platform, app.isPackaged);
  Menu.setApplicationMenu(menu && Menu.buildFromTemplate(menu));
  grantLocalFonts((wc) => viewers.has(wc));
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());

// Quitting ends nothing: hc keeps the terminals. Only a scratch hc is stopped, unless kept.
app.on("will-quit", () => {
  windowKeeper.save();
  for (const b of boxes.values()) b.close();
  if (scratchHome && localUsed && process.env.SHOJI_HC_KEEP !== "1") {
    try {
      execFileSync(localHc, ["server", "stop"], { env: hcEnv, stdio: "ignore", timeout: 10_000 });
    } catch {}
  }
});
