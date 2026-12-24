import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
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

// Tests run inside herdr panes and hc terminals too: drop HERDR_* and HC_* so a test gateway can
// never nudge the real session or type into a real terminal.
const baseEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("HERDR_") && !k.startsWith("HC_"))),
  SHOJI_HERDR: "/bin/false", SHOJI_HC: "/bin/false",
};
const env = () => ({ ...baseEnv, SHOJI_HOME: home, SHOJI_PORT: "0", SHOJI_AGENT: "test-agent" });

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

test("show page renders a markdown file, titled by its first heading", async () => {
  const f = join(work, "notes.md");
  writeFileSync(f, "# Runner on cr02\n\nStatus: **ready**\n\n- [ ] step one\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  const r = await show(["page", f]).done;
  expect(r.code).toBe(0);
  expect(r.out).toContain("runner-on-cr02");
  const url = /http:\/\/\S+/.exec(r.out)![0];
  const html = await (await fetch(url)).text();
  expect(html).toContain("<title>Runner on cr02</title>");
  expect(html).toContain("<strong>ready</strong>");
  expect(html).toContain("<table>");
  expect(html).toContain('type="checkbox"');
  expect(html).not.toContain("# Runner on cr02");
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

test("an answer nobody awaits is typed into the agent's herdr pane once the agent is idle", async () => {
  // Its own home, so its gateway starts with the fake herdr below.
  const h = mkdtempSync(join(tmpdir(), "shoji-nudge-"));
  const log = join(h, "herdr.log");
  const fake = join(h, "herdr");
  // A fake herdr: reports an idle claude in pane w1:p1 and records every prompt it is asked to send.
  writeFileSync(fake, `#!/bin/sh
case "$1 $2" in
  "agent get") echo '{"result":{"agent":{"agent":"claude","agent_status":"idle","terminal_id":"term_1","pane_id":"w1:p1"}}}' ;;
  "agent prompt") echo "$3|$4|$HERDR_SOCKET_PATH" >> "${log}"; echo '{"result":{}}' ;;
esac
`, { mode: 0o755 });
  const e = { SHOJI_HOME: h, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/tmp/fake.sock", SHOJI_HERDR: fake };
  try {
    const first = await show(["card", "--review", "--timeout", "1"], { stdin: card, env: e }).done;
    expect(first.code).toBe(2);
    const rid = /^(r\d+) pending/.exec(first.out)![1]!;
    const port = readFileSync(join(h, "gateway.port"), "utf8").trim();
    await fetch(`http://127.0.0.1:${port}/api/reviews/${rid}/answer`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pick: "B" }),
    });
    for (let i = 0; i < 100 && !existsSync(log); i++) await Bun.sleep(100);
    expect(readFileSync(log, "utf8")).toBe(`w1:p1|shoji: ${rid} answered — run: show --await ${rid}|/tmp/fake.sock\n`);
  } finally {
    try { process.kill(Number(readFileSync(join(h, "gateway.pid"), "utf8")), "SIGTERM"); } catch {}
    rmSync(h, { recursive: true, force: true });
  }
}, 20_000);

test("show --review in an hc terminal records the terminal and its core's socket, not a herdr pane", async () => {
  const fake = join(work, "herdr-should-not-run");
  writeFileSync(fake, `#!/bin/sh\ntouch "${fake}.ran"\n`, { mode: 0o755 });
  const r = await show(["card", "--review", "--timeout", "0", "--slug", "in-hc"], {
    stdin: card,
    env: {
      HC_TERMINAL_ID: "t42", HC_TERMINAL_SOCKET: "/tmp/no-such-core/default.sock",
      // As in a core started from a herdr pane: the pane's variables reach the terminal too.
      HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_SOCKET_PATH: "/tmp/fake.sock", SHOJI_HERDR: fake,
    },
  }).done;
  expect(r.code).toBe(2);
  const rid = /^(r\d+) pending/.exec(r.out)![1]!;
  const { Store } = await import("../src/store");
  const stored = new Store(home).review(rid)!;
  expect(stored.hc).toEqual({ terminal: "t42", socket: "/tmp/no-such-core/default.sock" });
  expect(stored.herdr).toBeUndefined();
  expect(existsSync(`${fake}.ran`)).toBe(false);
});
