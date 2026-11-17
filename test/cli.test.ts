import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
let home: string;
let work: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "shoji-home-"));
  work = mkdtempSync(join(tmpdir(), "shoji-work-"));
});

afterAll(() => {
  try { process.kill(Number(readFileSync(join(home, "gateway.pid"), "utf8")), "SIGTERM"); } catch {}
  rmSync(home, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const env = () => ({ ...process.env, SHOJI_HOME: home, SHOJI_PORT: "0", SHOJI_AGENT: "test-agent" });

function show(args: string[], opts: { stdin?: unknown; cwd?: string; env?: Record<string, string> } = {}) {
  const p = Bun.spawn(["bun", CLI, "show", ...args], {
    cwd: opts.cwd ?? work, env: { ...env(), ...opts.env }, stdout: "pipe", stderr: "pipe",
    stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(JSON.stringify(opts.stdin)),
  });
  return {
    done: (async () => ({
      code: await p.exited,
      out: await new Response(p.stdout).text(),
      err: await new Response(p.stderr).text(),
    }))(),
  };
}

function gw() {
  return `http://127.0.0.1:${readFileSync(join(home, "gateway.port"), "utf8").trim()}`;
}

async function answerFirstPending(answer: unknown) {
  for (let i = 0; i < 100; i++) {
    try {
      const pending = (await (await fetch(gw() + "/api/reviews?state=pending")).json()) as any[];
      if (pending.length) {
        const res = await fetch(`${gw()}/api/reviews/${pending[0].rid}/answer`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(answer),
        });
        expect(res.status).toBe(200);
        return pending[0].rid as string;
      }
    } catch {}
    await Bun.sleep(50);
  }
  throw new Error("no pending review appeared");
}

const card = {
  title: "Storage for job queue",
  options: [{ key: "A", label: "SQLite" }, { key: "B", label: "Postgres" }],
  recommend: "B",
};

test("show card --review auto-starts the gateway and prints the answer", async () => {
  const run = show(["card", "--review", "--timeout", "10"], { stdin: card });
  const rid = await answerFirstPending({ pick: "B", comment: "go with it" });
  const r = await run.done;
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  expect(r.out).toBe(`${rid} answered: B (Postgres)\ngo with it\n`);
});

test("an unanswered review exits 2 with an await hint, and --await returns the answer later", async () => {
  const r = await show(["card", "--review", "--timeout", "0.3", "--slug", "later"], { stdin: card }).done;
  expect(r.code).toBe(2);
  const rid = /^(r\d+) pending — run: show --await \1$/m.exec(r.out)?.[1];
  expect(rid).toBeDefined();

  await answerFirstPending({ pick: "A" });
  const a = await show(["--await", rid!, "--json"]).done;
  expect(a.code).toBe(0);
  expect(JSON.parse(a.out)).toEqual({ rid, state: "answered", answer: { pick: "A", label: "SQLite" } });
});

test("show card without --review prints where it is and tags the project and agent", async () => {
  const r = await show(["card", "--slug", "plain"], { stdin: card }).done;
  expect(r.code).toBe(0);
  const proj = work.split("/").pop()!.toLowerCase();
  expect(r.out).toContain(`showed card ${proj}/plain v1`);
  const list = (await (await fetch(gw() + "/api/artifacts")).json()) as any[];
  const a = list.find((x) => x.id === `${proj}/plain`);
  expect(a.agent).toBe("test-agent");
});

test("show diff computes the diff from git, including untracked files", async () => {
  const repo = join(work, "repo");
  mkdirSync(repo);
  const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, ...a], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "upload.ts"), "export const retries = 0;\n");
  git("add", "."); git("commit", "-qm", "init");
  writeFileSync(join(repo, "upload.ts"), "export const retries = 3;\n");
  writeFileSync(join(repo, "backoff.ts"), "export const backoffMs = 250;\n");

  const r = await show(["diff", "--slug", "retry"], {
    cwd: repo,
    // A user setting that changes diff prefixes must not break file matching.
    env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "diff.mnemonicPrefix", GIT_CONFIG_VALUE_0: "true" },
    stdin: { title: "Retry logic", base: "HEAD", steps: [{ file: "upload.ts", note: "Raise **retries** to 3" }] },
  }).done;
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  const url = /http:\/\/\S+/.exec(r.out)![0];
  const html = await (await fetch(url)).text();
  expect(html).toContain("<strong>retries</strong>"); // the note is rendered as markdown
  const text = html.replace(/<[^>]+>/g, "");
  expect(text).toContain("retries = 3");
  expect(text).toContain("Also changed (1)");
  expect(text).toContain("backoffMs = 250");
  expect(text).not.toContain("No changes to upload.ts");
  expect(text).toContain("backoff.ts");
  expect(text).not.toMatch(/\b[12iwco]\/backoff\.ts/);
});

test("show page serves a freeform HTML file", async () => {
  const f = join(work, "chart.html");
  writeFileSync(f, "<h1>Bench results</h1>");
  const r = await show(["page", f, "--title", "Bench"]).done;
  expect(r.code).toBe(0);
  const url = /http:\/\/\S+/.exec(r.out)![0];
  expect(await (await fetch(url)).text()).toBe("<h1>Bench results</h1>");
});

test("show help prints the manual with the input formats", async () => {
  const r = await show(["help"]).done;
  expect(r.code).toBe(0);
  expect(r.out).toContain("card.json");
  expect(r.out).toContain("diff.json");
  expect(r.out).toContain("show --await <rid>");
});

test("invalid input exits 1 with the reason on stderr", async () => {
  const r = await show(["card"], { stdin: { title: "x", options: [{ key: "A", label: "only one" }] } }).done;
  expect(r.code).toBe(1);
  expect(r.err).toContain("at least 2 options");
});
