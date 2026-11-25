// Electron main: one window, one box, its spaces from the `shoji` doc, terminal tiles in a row.
//   SHOJI_BOX      ssh target of the box, or "local" (default) for hc on this machine
//   SHOJI_HC       herdr-core for a local box (default ~/.local/bin/herdr-core)
//   SHOJI_HC_HOME  a scratch dir: the local hc gets its own HOME/XDG dirs there, and is stopped on
//                  quit unless SHOJI_HC_KEEP=1
//   SHOJI_AGENTS   JSON, the program each agent kind runs, e.g. {"claude":["claude"],"pi":["pi"]}
//   SHOJI_CONFIG_DIR  where this client keeps its own layout per box (default ~/.config/shoji)
//   SHOJI_SSH      the ssh program (default ssh)
//   SHOJI_GATEWAY  JSON argv of the box's gateway supervisor, run as the hc terminal shoji-gateway
//                  (default: the installed `shoji gateway --supervise`), or "off"
//   SHOJI_GATEWAY_PORT        the gateway's port on the box (default 7717)
//   SHOJI_GATEWAY_LOCAL_PORT  the local end of its forward on the ssh line (default: a free port)
//   SHOJI_SPACE_VIEWER  "off": a new space opens its agent tile only, no viewer tile (tests)
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, type WebContents } from "electron";
import { connectBox, freeLocalPort, isolatedEnv, scratchHcEnv, type Transport } from "../runtime/connect";
import type { Attachment, AttachOptions, BoxRuntime, Size } from "../runtime/runtime";
import type { AgentKind } from "../space/doc";
import { BoxSpaces, type SpacesOptions } from "../space/spaces";
import { DEFAULT_GATEWAY_PORT, gatewayArgv, keepGateway } from "../space/gateway";
import type { BoxLink, BoxState } from "../shared/api";
import { configDir, loadClientState, saveClientState, type ClientState } from "./client-state";
import { parseLayout, type ClientLayout } from "../layout/engine";
import { viewerUrl, type Rect } from "../viewer/view";
import { Viewers } from "./viewers";

const box = process.env.SHOJI_BOX || "local";
const localHc = process.env.SHOJI_HC || join(homedir(), ".local", "bin", "herdr-core");
const scratchHome = process.env.SHOJI_HC_HOME;
if (scratchHome) mkdirSync(scratchHome, { recursive: true });
const hcEnv = scratchHome ? scratchHcEnv(process.env, scratchHome) : isolatedEnv(process.env);
const gatewayPort = Number(process.env.SHOJI_GATEWAY_PORT || DEFAULT_GATEWAY_PORT);
const gatewaySupervisor = parseGateway(process.env.SHOJI_GATEWAY);
const agents = parseAgents(process.env.SHOJI_AGENTS);

/**
 * How to reach the box. Over ssh, the gateway's port is forwarded on the same ssh, to one local
 * port picked once, so it stays the same across reconnects (ticket 12's viewer loads through it).
 */
let transport: Promise<Transport> | null = null;
function transportOf(): Promise<Transport> {
  transport ??= (async (): Promise<Transport> => {
    if (box === "local") return { kind: "local", command: localHc, env: hcEnv, gateway: { port: gatewayPort } };
    const localPort = await freeLocalPort(Number(process.env.SHOJI_GATEWAY_LOCAL_PORT || 0));
    return { kind: "ssh", target: box, ssh: process.env.SHOJI_SSH || undefined, gateway: { port: gatewayPort, localPort } };
  })();
  return transport;
}

let runtime: Promise<BoxRuntime> | null = null;
let spaces: Promise<BoxSpaces> | null = null;
/** Attached terminal tiles, by tile id. */
const attachments = new Map<string, Attachment>();
const watchers = new Set<WebContents>();
/** Each window's viewer tiles (`WebContentsView`s), by the window's renderer. */
const viewers = new Map<WebContents, Viewers>();
/** The latest placement asked for each viewer tile: an older one still looking up its page is dropped. */
const placing = new Map<string, number>();
// For the e2e tests: each window's viewer views, and a view's page by its tile id.
Object.assign(globalThis as object, {
  shojiViewers: () => Object.assign({}, ...[...viewers.values()].map((v) => v.info())),
  shojiViewerContents: (tileId: string) => [...viewers.values()].map((v) => v.contents(tileId)).find(Boolean),
});
// For the e2e tests: which tiles this window holds an attachment for.
(globalThis as unknown as { shojiAttached: () => string[] }).shojiAttached = () => [...attachments.keys()];
/** This client's layouts of the box's spaces, saved to `<config>/<box>.json` shortly after each change. */
const configBase = configDir(process.env);
let clientState: ClientState | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function saveLayouts(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!clientState) return;
  try {
    saveClientState(configBase, box, clientState);
  } catch (e) {
    console.error(`cannot save the layout to ${configBase}:`, e);
  }
}

function parseAgents(json: string | undefined): SpacesOptions["agents"] {
  if (!json) return undefined;
  const v = JSON.parse(json) as Partial<Record<AgentKind, string[]>>;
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

function linkOf(rt: BoxRuntime): BoxLink {
  return { box, link: rt.link, problem: rt.linkProblem, gatewayPort: rt.gatewayPort };
}

/**
 * The line to the box, made once. A box that can't be reached yet is retried with backoff, and
 * the window shows it reconnecting. On every connect, the box's gateway terminal is started if missing.
 */
function boxRuntime(): Promise<BoxRuntime> {
  runtime ??= transportOf().then(async (t) => {
    const rt = await connectBox(box, t);
    rt.onLink(() => {
      const state = linkOf(rt);
      for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send("box:link", state);
    });
    if (gatewaySupervisor) keepGateway(rt, { argv: gatewaySupervisor, onError: (e) => console.error(`cannot start the gateway terminal on ${box}:`, e) });
    return rt;
  });
  return runtime;
}

function boxSpaces(): Promise<BoxSpaces> {
  const rtP = boxRuntime();
  spaces ??= rtP.then(async (rt) => {
    const s = await BoxSpaces.open(rt, { agents, viewer: process.env.SHOJI_SPACE_VIEWER !== "off" });
    s.onChange(() => {
      const state = stateOf(s);
      for (const w of watchers) if (!w.isDestroyed()) w.send("spaces:state", state);
      // A closed viewer tile (here or by another client) takes its view with it.
      const ids = new Set(state.spaces.flatMap((x) => x.tiles.filter((t) => t.type === "viewer").map((t) => t.id)));
      for (const v of viewers.values()) v.keep(ids);
    });
    return s;
  });
  // A failed start (reading the box's state, not reaching it: that is retried) is tried again on the next call.
  const sp = spaces;
  sp.catch(() => {
    if (spaces === sp) spaces = null;
  });
  return sp;
}

function stateOf(s: BoxSpaces): BoxState {
  return { box, spaces: s.spaces(), unplaced: s.unplaced() };
}

/** A terminal tile's view (a viewer tile has no terminal to attach or read). */
function tileOf(s: BoxSpaces, tileId: string) {
  for (const space of s.spaces()) for (const t of space.tiles) if (t.id === tileId) {
    if (!t.address) throw new Error(`tile ${tileId} has no terminal`);
    return { ...t, address: t.address };
  }
  throw new Error(`no tile ${tileId}`);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    title: `Shoji — ${box}`,
    backgroundColor: "#1e1e1e",
    webPreferences: { preload: join(import.meta.dirname, "../preload/index.cjs"), sandbox: true, contextIsolation: true },
  });
  const renderer = win.webContents;
  const send = (channel: string, ...args: unknown[]) => {
    if (!renderer.isDestroyed()) renderer.send(channel, ...args);
  };
  viewers.set(renderer, new Viewers(win, {
    key: (tileId, outcome) => send("viewer:key", tileId, outcome),
    focused: (tileId) => send("viewer:focused", tileId),
    used: (tileId) => send("viewer:used", tileId),
  }));
  win.on("closed", () => viewers.delete(renderer));
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
  return win;
}

ipcMain.handle("box:link", async () => linkOf(await boxRuntime()));

/** The page a viewer tile shows: the viewer for its space's project, through the gateway's local port. Null without a gateway. */
async function viewerTarget(tileId: string): Promise<{ url: string; port: number } | null> {
  const s = await boxSpaces();
  const space = s.spaces().find((x) => x.tiles.some((t) => t.id === tileId && t.type === "viewer"));
  const port = (await boxRuntime()).gatewayPort;
  return space && port ? { url: viewerUrl(port, space.project), port } : null;
}

ipcMain.on("viewer:place", (e, tileId: string, rect: Rect | null) => {
  const v = viewers.get(e.sender);
  if (!v) return;
  const n = (placing.get(tileId) ?? 0) + 1;
  placing.set(tileId, n);
  if (!rect) return v.place(tileId, null, null);
  void viewerTarget(tileId).then(
    (target) => {
      if (placing.get(tileId) === n) v.place(tileId, rect, target);
    },
    () => {},
  );
});
ipcMain.on("viewer:focus", (e, tileId: string | null) => viewers.get(e.sender)?.focus(tileId));
ipcMain.on("viewer:drop", (e, tileId: string) => {
  placing.delete(tileId);
  viewers.get(e.sender)?.drop(tileId);
});
ipcMain.handle("spaces:state", async (e) => {
  const s = await boxSpaces();
  const sender = e.sender;
  if (!watchers.has(sender)) {
    watchers.add(sender);
    sender.once("destroyed", () => watchers.delete(sender));
  }
  return stateOf(s);
});
ipcMain.handle("spaces:create", async (_e, opts: { dir: string; agent: AgentKind; size?: Size }) => (await (await boxSpaces()).createSpace(opts)).id);
ipcMain.handle("spaces:complete-dir", async (_e, typed: string) => (await boxSpaces()).completeDir(typed));
ipcMain.handle("spaces:rename", async (_e, spaceId: string, name: string) => {
  await (await boxSpaces()).renameSpace(spaceId, name);
});
ipcMain.handle("spaces:remove", async (_e, spaceId: string) => {
  const s = await boxSpaces();
  const space = s.spaces().find((x) => x.id === spaceId);
  for (const t of space?.tiles ?? []) {
    const a = attachments.get(t.id);
    attachments.delete(t.id);
    await a?.detach();
  }
  await s.removeSpace(spaceId);
});
ipcMain.handle("spaces:add-shell", async (_e, spaceId: string, opts: { size?: Size; id?: string; after?: string } = {}) => {
  await (await boxSpaces()).addShell(spaceId, opts);
});
ipcMain.handle("spaces:add-agent", async (_e, spaceId: string, opts: { size?: Size; id?: string; after?: string } = {}) => {
  await (await boxSpaces()).addAgent(spaceId, opts);
});
ipcMain.handle("spaces:add-viewer", async (_e, spaceId: string, opts: { id?: string; after?: string } = {}) => {
  await (await boxSpaces()).addViewer(spaceId, opts);
});
ipcMain.handle("spaces:pin", async (_e, tileId: string, pinned: boolean) => {
  await (await boxSpaces()).setPinned(tileId, pinned);
});
ipcMain.handle("spaces:place", async (_e, terminal: string, spaceId: string, opts: { id?: string; after?: string } = {}) => {
  await (await boxSpaces()).placeTerminal(terminal, spaceId, opts);
});

ipcMain.handle("layout:load", () => (clientState ??= loadClientState(configBase, box)));
ipcMain.on("layout:save", (_e, spaceId: string, layout: ClientLayout) => {
  clientState ??= loadClientState(configBase, box);
  clientState[spaceId] = parseLayout(layout);
  saveTimer ??= setTimeout(saveLayouts, 250);
});

ipcMain.handle("tile:attach", async (e, tileId: string, size: Size, options?: AttachOptions) => {
  const s = await boxSpaces();
  const rt = await boxRuntime();
  const tile = tileOf(s, tileId);
  await attachments.get(tileId)?.detach();
  const sender = e.sender;
  const send = (channel: string, ...args: unknown[]) => {
    if (!sender.isDestroyed()) sender.send(channel, tileId, ...args);
  };
  const a = await rt.attach(tile.address, size, {
    onData: (bytes) => send("tile:data", bytes),
    onEnd: (ended) => {
      if (attachments.get(tileId) === a) attachments.delete(tileId);
      send("tile:end", ended);
    },
    // A dropped line: the tile shows "reconnecting" until hc's first paint comes back.
    onReconnecting: () => send("tile:link", "reconnecting"),
    onReattached: () => send("tile:link", "connected"),
  }, options);
  attachments.set(tileId, a);
});
ipcMain.handle("tile:detach", async (_e, tileId: string) => {
  const a = attachments.get(tileId);
  attachments.delete(tileId);
  await a?.detach();
});
ipcMain.handle("tile:read", async (_e, tileId: string) => {
  const s = await boxSpaces();
  return (await boxRuntime()).read(tileOf(s, tileId).address, 1000);
});
ipcMain.handle("tile:close-check", async (_e, tileId: string) => (await boxSpaces()).closeCheck(tileId));
ipcMain.handle("tile:close", async (_e, tileId: string) => {
  const a = attachments.get(tileId);
  attachments.delete(tileId);
  await a?.detach();
  await (await boxSpaces()).closeTile(tileId);
});
ipcMain.on("tile:input", (_e, tileId: string, data: string) => attachments.get(tileId)?.input(data));
ipcMain.on("tile:resize", (_e, tileId: string, size: Size) => attachments.get(tileId)?.resize(size));
ipcMain.on("tile:consumed", (_e, tileId: string, bytes: number) => attachments.get(tileId)?.consumed(bytes));

void app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => app.quit());

// Quitting ends nothing: hc keeps the terminals. Only a scratch hc is stopped, unless kept.
app.on("will-quit", () => {
  saveLayouts();
  void spaces?.then((s) => s.close(), () => {});
  void runtime?.then((rt) => rt.close(), () => {});
  if (scratchHome && box === "local" && process.env.SHOJI_HC_KEEP !== "1") {
    try {
      execFileSync(localHc, ["server", "stop"], { env: hcEnv, stdio: "ignore", timeout: 10_000 });
    } catch {}
  }
});
