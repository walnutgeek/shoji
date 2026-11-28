// Starting a terminal's program through the box's login, interactive shell (ticket 20).
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { findArgv, fishQuote, foundPrograms, loginArgv, shQuote, startedProgram } from "../src/runtime/login-shell";

const NASTY = ["plain", "two words", "it's", `say "hi"`, "$HOME", "`id`", "a\\b", "", "*", "semi;colon", "new\nline", "tab\there", "ünï", "-x", "'", "''", "\\'"];

describe("quoting", () => {
  test("plain words stay bare", () => {
    expect(shQuote("pi")).toBe("pi");
    expect(shQuote("/usr/bin/claude")).toBe("/usr/bin/claude");
    expect(shQuote("--model=opus-4")).toBe("--model=opus-4");
    expect(fishQuote("pi")).toBe("pi");
  });

  test("anything else is single-quoted, for sh with '\\'' and for fish with backslash escapes", () => {
    expect(shQuote("")).toBe("''");
    expect(shQuote("two words")).toBe("'two words'");
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
    expect(fishQuote("")).toBe("''");
    expect(fishQuote("it's")).toBe(`'it\\'s'`);
    expect(fishQuote("a\\b")).toBe(`'a\\\\b'`);
  });

  const scratch = mkdtempSync(join(tmpdir(), "shoji-quote-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test.each(["/bin/sh", "/bin/bash"])("%s gets back exactly the words that were quoted", (sh) => {
    const script = `printf '%s\\0' ${NASTY.map(shQuote).join(" ")}`;
    // A scratch HOME and no ENV: no rc file of the developer's runs.
    const out = execFileSync(sh, ["-c", script], { env: { PATH: process.env.PATH, HOME: scratch }, encoding: "utf8" });
    expect(out.split("\0").slice(0, -1)).toEqual(NASTY);
  });
});

describe("loginArgv", () => {
  const argv = ["pi", "--say", "it's"];

  test("bash, zsh and sh-likes: -lic 'exec …'; bash reads .bashrc first if the program isn't found", () => {
    expect(loginArgv("/bin/bash", argv)).toEqual([
      "/bin/bash",
      "-lic",
      `command -v pi >/dev/null 2>&1 || { [ -r ~/.bashrc ] && . ~/.bashrc; }; exec pi --say 'it'\\''s'`,
    ]);
    expect(loginArgv("/bin/bash", ["two words"])![2]).toBe(`command -v 'two words' >/dev/null 2>&1 || { [ -r ~/.bashrc ] && . ~/.bashrc; }; exec 'two words'`);
    expect(loginArgv("/usr/bin/zsh", argv)).toEqual(["/usr/bin/zsh", "-lic", `exec pi --say 'it'\\''s'`]);
    expect(loginArgv("/bin/dash", ["pi"])).toEqual(["/bin/dash", "-lic", "exec pi"]);
    expect(loginArgv("/bin/ksh", ["pi"])).toEqual(["/bin/ksh", "-lic", "exec pi"]);
  });

  test("fish: -l -i -c, with fish's own quoting", () => {
    expect(loginArgv("/usr/bin/fish", argv)).toEqual(["/usr/bin/fish", "-l", "-i", "-c", `exec pi --say 'it\\'s'`]);
  });

  test("a shell it doesn't know, or none, falls back to /bin/sh -l", () => {
    expect(loginArgv("/usr/bin/tcsh", ["pi"])).toEqual(["/bin/sh", "-lc", "exec pi"]);
    expect(loginArgv("/usr/bin/nu", ["pi"])).toEqual(["/bin/sh", "-lc", "exec pi"]);
    expect(loginArgv(null, ["pi"])).toEqual(["/bin/sh", "-lc", "exec pi"]);
    expect(loginArgv("", ["pi"])).toEqual(["/bin/sh", "-lc", "exec pi"]);
    expect(loginArgv("bash", ["pi"])).toEqual(["/bin/sh", "-lc", "exec pi"]); // not a path: not trusted
  });

  test("a shell tile (no argv) is the login, interactive shell itself, with no command", () => {
    expect(loginArgv("/usr/bin/zsh", undefined)).toEqual(["/usr/bin/zsh", "-l", "-i"]);
    expect(loginArgv("/usr/bin/fish", undefined)).toEqual(["/usr/bin/fish", "-l", "-i"]);
    expect(loginArgv("/bin/dash", [])).toEqual(["/bin/dash", "-l", "-i"]);
    // bash: a login shell only when a profile exists to read .bashrc through, else plain interactive.
    expect(loginArgv("/bin/bash", undefined)).toEqual([
      "/bin/bash",
      "-c",
      "[ -e ~/.bash_profile ] || [ -e ~/.bash_login ] || [ -e ~/.profile ] || exec /bin/bash -i; exec /bin/bash -l -i",
    ]);
    // A shell it doesn't know, or none: hc's own shell, as before.
    expect(loginArgv("/usr/bin/tcsh", undefined)).toBeUndefined();
    expect(loginArgv(null, undefined)).toBeUndefined();
  });

  test.each([
    ["a .bash_profile", ".bash_profile", "login"],
    ["only a .bashrc", null, "plain"],
  ])("a bash shell tile with %s: rc read once", (_, profile, kind) => {
    const home = mkdtempSync(join(tmpdir(), "shoji-login-"));
    try {
      writeFileSync(join(home, ".bashrc"), `echo rc >> "$HOME/count"\n`);
      if (profile) writeFileSync(join(home, profile), `. ~/.bashrc\n`);
      const [file, ...args] = loginArgv("/bin/bash", undefined)!;
      // Swap the final interactive shell for one that says whether it is a login shell, then exits.
      const script = args[1]!.replace(/-i(;|$)/g, `-ic 'shopt -q login_shell && echo login || echo plain'$1`);
      const out = execFileSync(file!, [args[0]!, script], { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      expect(out.trim()).toBe(kind);
      expect(readFileSync(join(home, "count"), "utf8")).toBe("rc\n");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test.each(["/bin/bash", null])("through %s, the program gets exactly its argv", (shell) => {
    const home = mkdtempSync(join(tmpdir(), "shoji-login-"));
    try {
      const [file, ...args] = loginArgv(shell, ["printf", "%s\\0", ...NASTY])!;
      const out = execFileSync(file!, args, { env: { PATH: process.env.PATH, HOME: home }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      expect(out.split("\0").slice(0, -1)).toEqual(NASTY);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

});

describe("startedProgram", () => {
  test.each(["/bin/bash", "/usr/bin/zsh", "/usr/bin/fish", "/usr/bin/tcsh", null])("gives back the program behind %s's wrapper, exactly", (shell) => {
    for (const a of [["pi"], ["claude", "--resume"], ["sh", "-c", "echo stand-in-in-$(pwd); exec sleep 600"], ["prog", ...NASTY]]) {
      expect(startedProgram(loginArgv(shell, a)!)).toEqual(a);
    }
  });

  test.each(["/bin/bash", "/usr/bin/zsh", "/usr/bin/fish"])("a shell tile through %s reads as the shell alone", (shell) => {
    expect(startedProgram(loginArgv(shell, undefined)!)).toEqual([shell]);
  });

  test("anything else stays as it was started", () => {
    expect(startedProgram(["pi"])).toEqual(["pi"]);
    expect(startedProgram(["/bin/bash"])).toEqual(["/bin/bash"]);
    expect(startedProgram(["/bin/bash", "-l"])).toEqual(["/bin/bash", "-l"]);
    expect(startedProgram(["/bin/bash", "-l", "-i", "x"])).toEqual(["/bin/bash", "-l", "-i", "x"]);
    expect(startedProgram(["/bin/zsh", "-c", "exec /bin/zsh -i"])).toEqual(["/bin/zsh", "-c", "exec /bin/zsh -i"]);
    expect(startedProgram(["bash", "-lic", "pi && ls"])).toEqual(["bash", "-lic", "pi && ls"]);
    expect(startedProgram(["bash", "-lic", "exec pi; ls"])).toEqual(["bash", "-lic", "exec pi; ls"]);
    expect(startedProgram(["bash", "-lic", "exec 'unclosed"])).toEqual(["bash", "-lic", "exec 'unclosed"]);
    expect(startedProgram(["bash", "-c", "exec pi"])).toEqual(["bash", "-c", "exec pi"]);
    // A guard for another program, or with something else in it, isn't ours.
    const guarded = loginArgv("/bin/bash", ["pi"])!;
    const other = [guarded[0]!, guarded[1]!, guarded[2]!.replace("exec pi", "exec claude")];
    expect(startedProgram(other)).toEqual(other);
    const extra = [guarded[0]!, guarded[1]!, `rm -rf x; ${guarded[2]}`];
    expect(startedProgram(extra)).toEqual(extra);
    expect(startedProgram(["bash", "-lic", "command -v pi; exec pi"])).toEqual(["bash", "-lic", "command -v pi; exec pi"]);
  });
});

describe("finding programs through the login shell (ticket 27's detection)", () => {
  test("each shell checks every program with command -v and prints a marked line per one found", () => {
    const sh = findArgv("/bin/dash", ["claude", "pi"]);
    expect(sh.slice(0, 2)).toEqual(["/bin/dash", "-lic"]);
    expect(sh[2]).toBe(`for p in claude pi; do command -v "$p" >/dev/null 2>&1 && printf 'shoji-found %s\\n' "$p"; done; true`);
    // bash reads .bashrc itself first when one isn't found yet, as `loginArgv` does.
    expect(findArgv("/bin/bash", ["claude", "pi"])[2]).toBe(
      `m=; for p in claude pi; do command -v "$p" >/dev/null 2>&1 || m=1; done; [ -z "$m" ] || { [ -r ~/.bashrc ] && . ~/.bashrc; }; for p in claude pi; do command -v "$p" >/dev/null 2>&1 && printf 'shoji-found %s\\n' "$p"; done; true`,
    );
    expect(findArgv("/usr/bin/fish", ["claude", "it's"])).toEqual(["/usr/bin/fish", "-l", "-i", "-c", `for p in claude 'it\\'s'; command -v $p >/dev/null 2>&1; and printf 'shoji-found %s\\n' $p; end; true`]);
    expect(findArgv(null, ["pi"]).slice(0, 2)).toEqual(["/bin/sh", "-lc"]);
  });

  test("the marked lines are read back; rc output around them is not", () => {
    expect(foundPrograms("welcome!\nshoji-found claude\nshoji-found pi\n", ["claude", "pi"])).toEqual(["claude", "pi"]);
    expect(foundPrograms("shoji-found pi\nshoji-found vim\n", ["claude", "pi"])).toEqual(["pi"]);
    expect(foundPrograms("", ["claude"])).toEqual([]);
  });

  const home = mkdtempSync(join(tmpdir(), "shoji-find-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("real bash, a program on PATH only through .bashrc and no profile: found; one that isn't: not", () => {
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "pi"), "#!/bin/sh\n");
    chmodSync(join(home, "bin", "pi"), 0o755);
    writeFileSync(join(home, ".bashrc"), `[[ $- != *i* ]] && return\necho rc says hi\nexport PATH="$HOME/bin:$PATH"\n`);
    const [cmd, ...args] = findArgv("/bin/bash", ["shoji-no-such-agent", "pi"]);
    const out = execFileSync(cmd!, args, { env: { PATH: "/usr/bin:/bin", HOME: home }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    expect(foundPrograms(out, ["shoji-no-such-agent", "pi"])).toEqual(["pi"]);
  });
});
