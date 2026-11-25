import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piAgentDir } from "../src/pi-extension";

// `shoji install-pi-extension` in temp HOMEs: never the real ~/.pi.
const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const SOURCE = readFileSync(join(import.meta.dir, "..", "src", "pi", "shoji-status.ts"), "utf8");
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "shoji-piext-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function install(home: string, env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", CLI, "install-pi-extension"], { env: { PATH: process.env.PATH!, HOME: home, ...env }, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

test("pi's agent dir: PI_CODING_AGENT_DIR with ~ expanded, else ~/.pi/agent", () => {
  expect(piAgentDir({ HOME: "/h" })).toBe("/h/.pi/agent");
  expect(piAgentDir({ HOME: "/h", PI_CODING_AGENT_DIR: "~/pi-cfg" })).toBe("/h/pi-cfg");
  expect(piAgentDir({ HOME: "/h", PI_CODING_AGENT_DIR: "/etc/pi" })).toBe("/etc/pi");
});

test("install-pi-extension writes the extension beside the user's own; a rerun changes nothing", async () => {
  const h = mkdtempSync(join(work, "home-"));
  const exts = join(h, ".pi", "agent", "extensions");
  mkdirSync(exts, { recursive: true });
  writeFileSync(join(exts, "mine.ts"), "export default () => {};\n");
  const r = await install(h);
  expect(r).toMatchObject({ code: 0, err: "" });
  expect(r.out).toContain(join(exts, "shoji-status.ts"));
  expect(readFileSync(join(exts, "shoji-status.ts"), "utf8")).toBe(SOURCE);
  expect(readFileSync(join(exts, "mine.ts"), "utf8")).toBe("export default () => {};\n");
  const mtime = statSync(join(exts, "shoji-status.ts")).mtimeMs;

  const again = await install(h);
  expect(again.code).toBe(0);
  expect(again.out).toContain("already");
  expect(statSync(join(exts, "shoji-status.ts")).mtimeMs).toBe(mtime);
  expect(readdirSync(exts).sort()).toEqual(["mine.ts", "shoji-status.ts"]); // no temp file left
});

test("install-pi-extension: no ~/.pi yet; PI_CODING_AGENT_DIR; an older version is replaced", async () => {
  const fresh = mkdtempSync(join(work, "home-"));
  expect((await install(fresh)).code).toBe(0);
  expect(readFileSync(join(fresh, ".pi", "agent", "extensions", "shoji-status.ts"), "utf8")).toBe(SOURCE);

  const h = mkdtempSync(join(work, "home-"));
  expect((await install(h, { PI_CODING_AGENT_DIR: "~/cfg/pi" })).code).toBe(0);
  expect(readFileSync(join(h, "cfg", "pi", "extensions", "shoji-status.ts"), "utf8")).toBe(SOURCE);
  expect(existsSync(join(h, ".pi"))).toBe(false); // the env dir is used instead of ~/.pi (bun or macOS may add their own dirs)

  writeFileSync(join(h, "cfg", "pi", "extensions", "shoji-status.ts"), "// an old one\n");
  const r = await install(h, { PI_CODING_AGENT_DIR: "~/cfg/pi" });
  expect(r.out).toContain("written");
  expect(readFileSync(join(h, "cfg", "pi", "extensions", "shoji-status.ts"), "utf8")).toBe(SOURCE);
});

test("the installed file stands alone: it loads from pi's directory and registers its handlers", async () => {
  const h = mkdtempSync(join(work, "home-"));
  await install(h);
  const mod = await import(join(h, ".pi", "agent", "extensions", "shoji-status.ts"));
  const events: string[] = [];
  const before = process.env.HC_TERMINAL_ID;
  process.env.HC_TERMINAL_ID = "t1";
  try {
    mod.default({ on: (name: string) => events.push(name) });
  } finally {
    if (before === undefined) delete process.env.HC_TERMINAL_ID;
    else process.env.HC_TERMINAL_ID = before;
  }
  expect(events.sort()).toEqual(["agent_end", "agent_settled", "agent_start", "session_start", "ui_prompt_end", "ui_prompt_start"]);
});
