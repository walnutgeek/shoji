// Ticket 20 against a real hc: an agent that is on PATH only through the box's `.bashrc` starts,
// reads as itself (agent detection, the program label), and a shell tile reads its rc once.
// The "agent" is a stand-in script named `pi`, never a real pi.
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectBox } from "../src/runtime/connect";
import type { BoxRuntime } from "../src/runtime/runtime";
import { agentKindOf } from "../src/space/doc";
import { programOf } from "../src/space/label";
import { BoxSpaces } from "../src/space/spaces";
import { findHc, scratchHc } from "./hc";

const hc = findHc();
if ("missing" in hc) console.warn(`skipping login shell tests: ${hc.missing}`);

describe.skipIf("missing" in hc)("terminals start through the box's login shell", () => {
  const path = (hc as { path: string }).path;
  let scratch: ReturnType<typeof scratchHc>;
  let rt: BoxRuntime;
  let spaces: BoxSpaces;
  let project: string;

  beforeAll(async () => {
    scratch = scratchHc(path);
    const home = scratch.dir;
    mkdirSync(join(home, "agents"));
    writeFileSync(join(home, "agents", "pi"), `#!/bin/sh\necho "fake-pi-in-$(pwd):" "$@"\nwhile :; do sleep 1; done\n`);
    chmodSync(join(home, "agents", "pi"), 0o755);
    // Like omarchy's: .bashrc stops early unless interactive, and a login bash reads it through .bash_profile.
    writeFileSync(
      join(home, ".bashrc"),
      `[[ $- != *i* ]] && return\nexport PATH="$HOME/agents:$PATH"\nPS1='rc$ '\necho x >> "$HOME/rc.count"\n`,
    );
    writeFileSync(join(home, ".bash_profile"), `[[ -f ~/.bashrc ]] && . ~/.bashrc\n`);
    // The core's own PATH can't find it, and its shell is bash.
    scratch.env.PATH = "/usr/bin:/bin";
    scratch.env.SHELL = "/bin/bash";
    project = realpathSync(join(home, "agents"));
    rt = await connectBox("local", { kind: "local", command: path, env: scratch.env });
    spaces = await BoxSpaces.open(rt, { agents: { claude: ["claude"], pi: ["pi", "--say", "it's here"] }, viewer: false });
  });
  afterAll(() => {
    spaces?.close();
    rt?.close();
    scratch?.stop();
  });

  test("without the login shell the agent can't be found", async () => {
    await expect(rt.run({ argv: ["pi"] })).rejects.toThrow(/pi/);
  });

  test("an agent on PATH only through .bashrc starts, and reads as itself", async () => {
    const space = await spaces.createSpace({ dir: project, agent: "pi", size: { cols: 100, rows: 30 } });
    const tile = space.tiles[0]!;
    await expect.poll(() => rt.read(tile.address!), { timeout: 10_000 }).toContain(`fake-pi-in-${project}: --say it's here`);
    const t = (await rt.get(tile.address!))!;
    expect(t.state).toBe("live");
    // hc keeps the start argv (`/bin/bash -lic 'exec pi …'`); the adapter gives the program's.
    expect(t.argv).toEqual(["pi", "--say", "it's here"]);
    expect(agentKindOf(t.argv)).toBe("pi");
    // After `exec` the shell is gone: the terminal's own process, and its foreground, is pi.
    await expect.poll(async () => (await rt.get(tile.address!))?.foreground, { timeout: 5_000 }).toEqual({ pid: t.pid, name: "pi" });
    expect(programOf(await rt.get(tile.address!))).toBe("pi");
  });

  test("a shell tile is the box's own interactive shell: rc read once, its own prompt, no program", async () => {
    const space = spaces.spaces()[0]!;
    const shell = await spaces.addShell(space.id, { size: { cols: 100, rows: 30 } });
    await expect.poll(() => rt.read(shell.address!), { timeout: 10_000 }).toContain("rc$");
    const t = (await rt.get(shell.address!))!;
    expect(t.argv).toEqual(["/bin/bash"]);
    await expect.poll(async () => (await rt.get(shell.address!))?.foreground, { timeout: 5_000 }).toEqual({ pid: t.pid, name: "bash" });
    expect(programOf(await rt.get(shell.address!))).toBeNull();
    // Each start appends one line: the agent's shell (exec'd away) and this one.
    expect(readFileSync(join(scratch.dir, "rc.count"), "utf8")).toBe("x\nx\n");
  });
});
