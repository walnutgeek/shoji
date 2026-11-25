// The hc nudge against a real hc at the pinned version, in a scratch core (its own HOME, XDG dirs
// and HC_SESSION, so never the developer's). The "agents" are shell stand-ins that report their
// status with OSC 7501, as claude and pi do, and echo every line typed into them.
// hc: $SHOJI_HC, else ~/.local/bin/herdr-core (where CI installs it); the tests skip without one.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { startGateway, type Gateway } from "../src/gateway";
import { hcRunner, nudgeText } from "../src/nudge";
import { Store } from "../src/store";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const pin = /^HC_VERSION = "([^"]+)"$/m.exec(readFileSync(join(import.meta.dir, "..", "mise.toml"), "utf8"))![1]!;

/** Every variable that could point hc, herdr or a gateway at the developer's own, dropped. */
function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith("HC_") || k.startsWith("HERDR_") || k.startsWith("SHOJI_") || k.startsWith("XDG_")) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

// /tmp, not tmpdir(): hc's Unix socket lives in here, and macOS's tmpdir() is too long for one.
const dir = mkdtempSync("/tmp/shoji-nh-");
const scratch = cleanEnv({ HOME: dir, XDG_RUNTIME_DIR: dir, XDG_STATE_HOME: `${dir}/state`, XDG_CONFIG_HOME: `${dir}/config`, HC_SESSION: "shoji-test" });

function findHc(): string | undefined {
  const path = process.env.SHOJI_HC || join(homedir(), ".local", "bin", "herdr-core");
  if (!existsSync(path)) return void console.warn(`skipping hc nudge tests: no hc at ${path} (set SHOJI_HC, or run scripts/install-hc.sh)`);
  const have = execFileSync(path, ["--version"], { env: scratch, encoding: "utf8" }).trim();
  if (have !== `hc ${pin}`) return void console.warn(`skipping hc nudge tests: ${path} is ${have}, the pin is hc ${pin}`);
  return path;
}
const HC = findHc();
if (!HC) rmSync(dir, { recursive: true, force: true });

const hc = (...args: string[]) => execFileSync(HC!, args, { env: scratch, encoding: "utf8", timeout: 15_000 });
const screen = (t: string) => hc("read", t);
async function until(what: string, ok: () => boolean, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (ok()) return;
  throw new Error(`timed out waiting for ${what}`);
}

/** Starts `script` (bash) in a new terminal of the scratch core; returns its address. */
function run(name: string, script: string): string {
  const f = join(dir, `${name}.sh`);
  writeFileSync(f, `#!/bin/bash\n${script}\n`, { mode: 0o755 });
  return JSON.parse(hc("run", "--bg", "--json", f)).address;
}
const report = (state: string) => `printf '\\033]7501;state=${state}:app=pi\\033\\\\'`;
const echoLines = `while IFS= read -r line; do echo "GOT[$line]"; done`;

describe.skipIf(!HC)("nudge over a real hc", () => {
  let socket: string;
  // Another agent, whose id a gateway `show` started from it inherits. hc tags what an agent
  // sends (`<hc from="t1">…</hc>`), so the gateway must not send as it.
  let bystander: string;

  beforeAll(async () => {
    bystander = run("bystander", `${report("idle")}; echo "SOCK=$HC_TERMINAL_SOCKET"; ${echoLines}`);
    await until("the bystander's socket line", () => /SOCK=\S+/.test(screen(bystander)));
    socket = /SOCK=(\S+)/.exec(screen(bystander))![1]!;
  });

  afterAll(() => {
    try { hc("server", "stop"); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  test("show --review from an agent's terminal: the answer is sent in once the turn is done", async () => {
    const home = join(dir, "shoji-e2e");
    writeFileSync(join(dir, "card.json"), JSON.stringify({ title: "Pick", options: [{ key: "A", label: "a" }, { key: "B", label: "b" }] }));
    // `show` here starts the gateway, which so inherits this agent's HC_TERMINAL_ID: the nudge must
    // still arrive as plain text, not as a message from this terminal to itself.
    const agent = run("agent", [
      report("working"),
      `env SHOJI_HOME='${home}' SHOJI_PORT=0 SHOJI_HC='${HC}' SHOJI_HERDR=/bin/false '${process.execPath}' '${CLI}' show card --review --timeout 0 < '${dir}/card.json'`,
      report("done"),
      echoLines,
    ].join("\n"));
    try {
      await until("the review to be pending", () => /r\d+ pending/.test(screen(agent)));
      const rid = /(r\d+) pending/.exec(screen(agent))![1]!;
      expect(new Store(home).review(rid)!.hc).toEqual({ terminal: agent, socket });
      const port = readFileSync(join(home, "gateway.port"), "utf8").trim();
      const res = await fetch(`http://127.0.0.1:${port}/api/reviews/${rid}/answer`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pick: "B" }),
      });
      expect(res.status).toBe(200);
      await until("the nudge in the agent's terminal", () => screen(agent).includes(`GOT[${nudgeText(rid)}]`));
      expect(screen(agent)).not.toContain("<hc");
      expect(screen(bystander)).not.toContain("shoji:");
      await until("the outcome", () => new Store(home).review(rid)?.nudge === "sent");
    } finally {
      try { process.kill(Number(readFileSync(join(home, "gateway.pid"), "utf8")), "SIGTERM"); } catch {}
    }
  }, 30_000);

  describe("an in-process gateway with the real hc runner", () => {
    let home: string;
    let gw: Gateway;
    let base: string;
    beforeAll(() => {
      home = mkdtempSync(join(dir, "gw-"));
      // The gateway was started from the bystander's terminal: hc must not run as that terminal.
      const env = { ...scratch, HC_TERMINAL_ID: bystander, HC_TERMINAL_SOCKET: socket };
      gw = startGateway({ home, port: 0, nudge: { hc: hcRunner(HC!, env), run: async () => ({ ok: false, json: null }), everyMs: 100, graceMs: 50, maxMs: 20_000 } });
      base = `http://127.0.0.1:${gw.port}`;
    });
    afterAll(() => gw?.stop());

    async function answered(terminal: string, sock = socket) {
      const { rid } = (await (await fetch(`${base}/api/artifacts`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "card", project: "p", review: true, payload: { title: "Pick", options: [{ key: "A", label: "a" }, { key: "B", label: "b" }] }, hc: { terminal, socket: sock } }),
      })).json()) as any;
      await fetch(`${base}/api/reviews/${rid}/answer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pick: "A" }) });
      return rid as string;
    }
    const outcome = (rid: string) => new Store(home).review(rid)?.nudge;

    test("nothing is typed while the agent works; its idle gets the nudge (--if idle)", async () => {
      // Working until a line "go" arrives, then idle.
      const agent = run("worker", `${report("working")}\nwhile IFS= read -r line; do echo "GOT[$line]"; [ "$line" = go ] && ${report("idle")}; done`);
      await until("the worker to report", () => hc("get", "--json", agent).includes('"state":"working"'));
      const rid = await answered(agent);
      await Bun.sleep(1000);
      expect(screen(agent)).not.toContain("shoji:");
      expect(outcome(rid)).toBeUndefined();
      hc("send", "--json", agent, "go");
      await until("the nudge", () => screen(agent).includes(`GOT[${nudgeText(rid)}]`));
      await until("the outcome", () => outcome(rid) === "sent");
      expect(screen(agent)).not.toContain("<hc");
    }, 30_000);

    test("no nudge when the agent fetches the answer itself", async () => {
      const agent = run("fetcher", `${report("working")}\nwhile IFS= read -r line; do echo "GOT[$line]"; [ "$line" = go ] && ${report("idle")}; done`);
      await until("the fetcher to report", () => hc("get", "--json", agent).includes('"state":"working"'));
      const rid = await answered(agent);
      await Bun.sleep(300);
      await fetch(`${base}/api/reviews/${rid}/wait?timeout=1`); // what `show --await` does
      await until("the outcome", () => outcome(rid) === "delivered");
      hc("send", "--json", agent, "go"); // its turn ends after it fetched the answer
      await Bun.sleep(500);
      expect(screen(agent)).not.toContain("shoji:");
    }, 30_000);

    test("no nudge into a terminal that is gone, or one on a core that isn't there", async () => {
      const agent = run("leaver", `${report("working")}\n${echoLines}`);
      await until("the leaver to report", () => hc("get", "--json", agent).includes('"state":"working"'));
      const rid = await answered(agent);
      await Bun.sleep(300);
      hc("kill", "--json", agent);
      await until("the outcome", () => outcome(rid) === "gone");

      const nowhere = await answered(bystander, join(dir, "no-core.sock"));
      await until("the outcome", () => outcome(nowhere) === "gone");
      expect(screen(bystander)).not.toContain("shoji:");
    }, 30_000);
  });
});
