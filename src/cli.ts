#!/usr/bin/env bun
// shoji: gateway | show | view | install-claude-hooks | install-pi-extension. Invoked as `show` (symlink), it behaves as `shoji show`.
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { basename, resolve } from "node:path";
import { homedir } from "node:os";
import { startGateway } from "./gateway";
import { slugify } from "./store";
import { herdrTargetFromEnv } from "./nudge";
import { installClaudeHooks } from "./claude-hooks";
import { installPiExtension } from "./pi-extension";
// @ts-ignore -- text import, bundled into the binary
import HELP from "./help.md" with { type: "text" };

const HOME = process.env.SHOJI_HOME ?? `${homedir()}/.local/share/shoji`;
const DEFAULT_PORT = 7717;
const USAGE = `usage:
  show page <path> [--slug S] [--title T]
  show card [--slug S] [--review] [--timeout SEC]   (JSON on stdin)
  show diff [--slug S] [--review] [--timeout SEC]   (JSON on stdin)
  show --await <rid> [--timeout SEC] [--json]
  show list
  show help                                         (full manual)
  shoji gateway [--ensure]
  shoji view <box|local>
  shoji install-claude-hooks                        (claude status hooks, for hc terminals)
  shoji install-pi-extension                        (pi status extension, for hc terminals)`;

class Exit extends Error {
  constructor(readonly code: number, msg = "") { super(msg); }
}

function parseArgs(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (["review", "json", "ensure"].includes(key) || next === undefined || next.startsWith("--")) flags[key] = true;
      else { flags[key] = next; i++; }
    } else pos.push(a);
  }
  return { pos, flags };
}

// ---------------- gateway process management ----------------

const portFile = () => `${HOME}/gateway.port`;
const pidFile = () => `${HOME}/gateway.pid`;

async function healthy(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
    return r.ok;
  } catch { return false; }
}

async function runningPort(): Promise<number | undefined> {
  if (!existsSync(portFile())) return undefined;
  const port = Number(readFileSync(portFile(), "utf8").trim());
  return port && (await healthy(port)) ? port : undefined;
}

function selfCommand(): string[] {
  // Compiled binaries embed the script under /$bunfs; then the executable is shoji itself.
  return import.meta.path.startsWith("/$bunfs") ? [process.execPath] : [process.execPath, import.meta.path];
}

async function ensureGateway(): Promise<number> {
  const up = await runningPort();
  if (up) return up;
  mkdirSync(HOME, { recursive: true });
  const log = openSync(`${HOME}/gateway.log`, "a");
  const p = Bun.spawn([...selfCommand(), "gateway"], { stdio: ["ignore", log, log], env: process.env });
  p.unref();
  for (let i = 0; i < 100; i++) {
    await Bun.sleep(50);
    const port = await runningPort();
    if (port) return port;
  }
  throw new Exit(1, `gateway did not start; see ${HOME}/gateway.log`);
}

async function gatewayCmd(flags: Record<string, string | true>) {
  if (flags.ensure) { console.log(await ensureGateway()); return; }
  const up = await runningPort();
  if (up) throw new Exit(1, `gateway already running on port ${up}`);
  mkdirSync(HOME, { recursive: true });
  const want = Number(process.env.SHOJI_PORT ?? DEFAULT_PORT);
  let gw;
  try { gw = startGateway({ home: HOME, port: want }); }
  catch { gw = startGateway({ home: HOME, port: 0 }); }
  writeFileSync(portFile(), String(gw.port));
  writeFileSync(pidFile(), String(process.pid));
  const stop = () => {
    gw.stop();
    for (const f of [portFile(), pidFile()]) try {
      if (f === pidFile() && readFileSync(f, "utf8").trim() !== String(process.pid)) continue;
      unlinkSync(f);
    } catch {}
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  console.log(`shoji gateway on 127.0.0.1:${gw.port}, home ${HOME}`);
}

// ---------------- show ----------------

function git(cwd: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args]);
  return { ok: r.exitCode === 0, out: r.stdout.toString(), err: r.stderr.toString() };
}

function project(cwd: string): string {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  return slugify(basename(top.ok ? top.out.trim() : cwd));
}

async function readStdinJson(): Promise<any> {
  const text = await Bun.stdin.text();
  if (!text.trim()) throw new Exit(1, "expected JSON on stdin");
  try { return JSON.parse(text); } catch (e) { throw new Exit(1, `stdin is not valid JSON: ${(e as Error).message}`); }
}

// Pinned so user config (diff.mnemonicPrefix, noprefix, color, external) cannot change the patch format.
const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"];

function resolvePatch(input: any, cwd: string): string {
  if (typeof input.patch === "string") return input.patch;
  const repo = resolve(cwd, input.repo ?? ".");
  const base = input.base ?? "HEAD";
  const d = git(repo, ["diff", ...DIFF_FLAGS, base]);
  if (!d.ok) throw new Exit(1, `git diff ${base} failed in ${repo}: ${d.err.trim()}`);
  let patch = d.out;
  // Untracked files are part of the change an agent made; include them as additions.
  const untracked = git(repo, ["ls-files", "--others", "--exclude-standard"]).out.split("\n").filter(Boolean);
  for (const f of untracked) patch += git(repo, ["diff", ...DIFF_FLAGS, "--no-index", "/dev/null", f]).out;
  return patch;
}

function formatAnswer(r: any): string {
  const a = r.answer;
  if (a.verdict) {
    const lines = [`${r.rid} answered: ${a.verdict}`];
    for (const c of a.comments ?? []) lines.push(`${c.file}${c.lines ? `:${c.lines[0]}-${c.lines[1]}` : ""}: ${c.text}`);
    return lines.join("\n");
  }
  const head = a.pick ? `${r.rid} answered: ${a.pick} (${a.label})` : `${r.rid} answered: comment only`;
  return a.comment ? `${head}\n${a.comment}` : head;
}

async function awaitReview(port: number, rid: string, timeout: number, asJson: boolean): Promise<never> {
  const res = await fetch(`http://127.0.0.1:${port}/api/reviews/${rid}/wait?timeout=${timeout}`);
  const r = (await res.json()) as any;
  if (!res.ok) throw new Exit(1, r.error ?? `HTTP ${res.status}`);
  if (r.state === "answered") {
    console.log(asJson ? JSON.stringify(r) : formatAnswer(r));
    throw new Exit(0);
  }
  if (r.state === "superseded") {
    if (asJson) console.log(JSON.stringify(r));
    const next = r.superseded_by?.rid;
    throw new Exit(1, `${rid} superseded: ${r.artifact} was shown again as v${r.superseded_by?.version}` +
      (next ? `; await ${next} instead` : "; that version has no review"));
  }
  console.log(asJson ? JSON.stringify(r) : `${rid} pending — run: show --await ${rid}`);
  throw new Exit(2);
}

async function showCmd(pos: string[], flags: Record<string, string | true>) {
  const timeout = flags.timeout === undefined ? 100 : Number(flags.timeout);
  if (!Number.isFinite(timeout) || timeout < 0) throw new Exit(1, "--timeout must be a number of seconds");
  const asJson = flags.json === true;

  if (typeof flags.await === "string") return awaitReview(await ensureGateway(), flags.await, timeout, asJson);

  const kind = pos[0];
  const cwd = process.cwd();
  if (kind === "help" || flags.help) { console.log(HELP); return; }
  if (kind === "list") {
    const port = await ensureGateway();
    const pend = (await (await fetch(`http://127.0.0.1:${port}/api/reviews?state=pending`)).json()) as any[];
    const arts = (await (await fetch(`http://127.0.0.1:${port}/api/artifacts`)).json()) as any[];
    for (const r of pend) console.log(`pending ${r.rid}  ${r.kind}  ${r.artifact}  ${r.title}`);
    for (const a of arts.filter((a) => !flags.project || a.project === flags.project).slice(0, 30))
      console.log(`${a.updated.slice(0, 16)}  ${a.kind}  ${a.id} v${a.versions}  ${a.title}`);
    return;
  }
  if (kind !== "card" && kind !== "diff" && kind !== "page") throw new Exit(1, USAGE);

  const body: Record<string, unknown> = {
    kind, project: project(cwd), agent: process.env.SHOJI_AGENT ?? process.env.HERDR_PANE_ID ?? "",
    review: flags.review === true,
  };
  if (body.review) body.herdr = herdrTargetFromEnv();
  if (typeof flags.slug === "string") body.slug = flags.slug;
  if (typeof flags.title === "string") body.title = flags.title;
  if (kind === "page") {
    if (!pos[1]) throw new Exit(1, "show page <path>");
    const src = resolve(cwd, pos[1]);
    if (!existsSync(src)) throw new Exit(1, `no such file: ${src}`);
    body.source = src;
  } else {
    const input = await readStdinJson();
    body.payload = kind === "diff" ? { ...input, patch: resolvePatch(input, cwd) } : input;
  }

  const port = await ensureGateway();
  const res = await fetch(`http://127.0.0.1:${port}/api/artifacts`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const r = (await res.json()) as any;
  if (!res.ok) throw new Exit(1, r.error ?? `HTTP ${res.status}`);
  // A review prints only its outcome (answer or pending + rid); otherwise say where it is.
  if (r.rid) return awaitReview(port, r.rid, timeout, asJson);
  console.log(`showed ${kind} ${r.id} v${r.version}: http://127.0.0.1:${port}${r.url}`);
}

// ---------------- view (runs on the daily driver) ----------------

const BROWSERS_LINUX = ["chromium", "chromium-browser", "brave", "brave-browser", "google-chrome-stable", "google-chrome"];
const BROWSERS_MAC = ["Chromium", "Brave Browser", "Google Chrome"].map((n) => `/Applications/${n}.app/Contents/MacOS/${n}`);

function findBrowser(): string {
  if (process.env.SHOJI_BROWSER) return process.env.SHOJI_BROWSER;
  const found = process.platform === "darwin" ? BROWSERS_MAC.find(existsSync) : BROWSERS_LINUX.map((b) => Bun.which(b)).find(Boolean);
  if (!found) throw new Exit(1, "no Chromium-family browser found; set SHOJI_BROWSER");
  return found;
}

async function freePort(preferred: number): Promise<number> {
  for (const p of [preferred, 0]) {
    try {
      const s = Bun.listen({ hostname: "127.0.0.1", port: p, socket: { data() {} } });
      const port = s.port; s.stop(true); return port;
    } catch {}
  }
  throw new Exit(1, "no free local port");
}

async function viewCmd(pos: string[]) {
  const box = pos[0];
  if (!box) throw new Exit(1, "shoji view <box|local>");
  const local = box === "local" || box === "localhost";
  let url: string;
  let tunnel: Tunnel | undefined;
  if (local) {
    url = `http://127.0.0.1:${await ensureGateway()}/`;
  } else {
    const lp = await freePort(DEFAULT_PORT);
    tunnel = new Tunnel(box, lp);
    if (!(await tunnel.open())) { tunnel.close(); throw new Exit(1, `tunnel to ${box} did not come up`); }
    url = `http://127.0.0.1:${lp}/`;
  }
  try {
    const profile = `${HOME}/viewer-profile`;
    mkdirSync(profile, { recursive: true });
    console.log(`viewer: ${url}`);
    const b = Bun.spawn([findBrowser(), `--app=${url}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check"], { stdio: ["ignore", "ignore", "ignore"] });
    tunnel?.supervise();
    process.on("SIGINT", () => { tunnel?.close(); b.kill(); process.exit(0); });
    await b.exited;
  } finally {
    tunnel?.close(); // also when the browser could not be started
  }
}

const SSH = () => process.env.SHOJI_SSH ?? "ssh";
// Keepalives make a connection that died silently (laptop sleep, network change) fail within ~45 s.
const SSH_OPTS = ["-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ConnectTimeout=10"];

/**
 * The port-forward to a box's gateway. It keeps the same local port for the life of the viewer
 * window, so the page's URL stays valid, and is reopened whenever ssh exits while the window is up.
 */
class Tunnel {
  private proc?: ReturnType<typeof Bun.spawn>;
  private closed = false;
  constructor(readonly box: string, readonly localPort: number) {}

  /** Ensures the gateway runs on the box and forwards to it; true once the gateway answers through it. */
  async open(): Promise<boolean> {
    const r = Bun.spawn([SSH(), ...SSH_OPTS, this.box, "~/.local/bin/shoji gateway --ensure"], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const out = await new Response(r.stdout).text();
    const err = await new Response(r.stderr).text();
    const remote = Number(out.trim().split("\n").pop());
    if ((await r.exited) !== 0 || !remote) { console.error(`could not reach gateway on ${this.box}: ${err.trim()}`); return false; }
    if (this.closed) return false;
    this.proc = Bun.spawn([SSH(), ...SSH_OPTS, "-N", "-o", "ExitOnForwardFailure=yes",
      "-L", `${this.localPort}:127.0.0.1:${remote}`, this.box], { stdio: ["ignore", "inherit", "inherit"] });
    for (let i = 0; i < 100; i++) {
      if (await healthy(this.localPort)) return true;
      if (this.proc.exitCode !== null) break;
      await Bun.sleep(100);
    }
    this.proc.kill();
    return false;
  }

  /** Reopens the tunnel each time ssh exits, backing off up to 10 s while the box is unreachable. */
  async supervise() {
    let delay = 1000;
    while (!this.closed) {
      await this.proc?.exited;
      if (this.closed) return;
      console.error(`tunnel to ${this.box} dropped; reconnecting…`);
      while (!this.closed && !(await this.open())) { await Bun.sleep(delay); delay = Math.min(delay * 2, 10_000); }
      if (!this.closed) { console.error(`tunnel to ${this.box} back`); delay = 1000; }
    }
  }

  close() { this.closed = true; this.proc?.kill(); }
}

// ---------------- main ----------------

async function main() {
  const invokedAs = basename(process.argv0 || "");
  let argv = process.argv.slice(2);
  if (invokedAs !== "show") {
    // `bun src/cli.ts show ...` or `shoji show ...`
  } else argv = ["show", ...argv];
  const { pos, flags } = parseArgs(argv);
  const cmd = pos.shift();
  if (cmd === "show") return showCmd(pos, flags);
  if (cmd === "gateway") return gatewayCmd(flags);
  if (cmd === "view") return viewCmd(pos);
  if (cmd === "install-claude-hooks") {
    try { console.log(installClaudeHooks({ shojiHome: HOME })); } catch (e) { throw new Exit(1, (e as Error).message); }
    return;
  }
  if (cmd === "install-pi-extension") {
    try { console.log(installPiExtension()); } catch (e) { throw new Exit(1, (e as Error).message); }
    return;
  }
  throw new Exit(cmd ? 1 : 0, USAGE);
}

main().catch((e) => {
  if (e instanceof Exit) {
    if (e.message) (e.code === 0 ? console.log : console.error)(e.message);
    process.exit(e.code);
  }
  console.error(e?.stack ?? String(e));
  process.exit(1);
});
