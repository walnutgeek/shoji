// Starting a terminal's program through the box's login, interactive shell (ticket 20), so a PATH
// set in `.profile`/`.bashrc` (nvm, mise, ~/.local/bin) applies, as when it is typed in a shell:
// `$SHELL -lic 'exec <argv…>'`. `-i` because many `.bashrc`s return early when not interactive.
// A shell tile (no argv) is that shell itself, login and interactive (see `loginShellArgv`).
// bash also reads `.bashrc` itself when the program isn't found yet (see `bashrcGuard`).
// `exec` replaces the shell, so the terminal's process (and its foreground) is the program itself.
// Pure: the adapter learns `$SHELL` and calls these.

/** Shells that take `-lic` (login, interactive, then the command) and POSIX quoting. */
const POSIX = new Set(["bash", "zsh", "sh", "dash", "ksh", "mksh", "yash"]);
const FALLBACK = "/bin/sh";

/** The flags before the script, per shell: `loginArgv` adds them, `startedProgram` looks for them. */
const POSIX_FLAGS = ["-lic"] as const;
const FISH_FLAGS = ["-l", "-i", "-c"] as const;
const FALLBACK_FLAGS = ["-lc"] as const;

/** Words that mean the same quoted or not, in sh and in fish. */
const BARE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** One word for a POSIX shell: as is when plain, else in single quotes (a quote inside as `'\''`). */
export function shQuote(word: string): string {
  return BARE.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** One word for fish, whose single quotes take `\\` and `\'` as escapes. */
export function fishQuote(word: string): string {
  return BARE.test(word) ? word : `'${word.replace(/[\\']/g, (c) => `\\${c}`)}'`;
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * How to start `argv` through `shell` (the box's `$SHELL`) as a login, interactive shell. A shell
 * that isn't an absolute path, or one whose flags or quoting differ (tcsh, nu, ...), falls back
 * to `/bin/sh -l`. No argv (a shell tile): the shell itself, login and interactive, with no
 * command (see `loginShellArgv`).
 */
export function loginArgv(shell: string | null, argv: readonly string[] | undefined): string[] | undefined {
  const known = shell?.startsWith("/") ? shell : null;
  const name = known ? basename(known) : "";
  if (!argv?.length) return loginShellArgv(known, name);
  const exec = `exec ${argv.map(shQuote).join(" ")}`;
  if (known && name === "bash") return [known, ...POSIX_FLAGS, bashrcGuard(argv[0]!) + exec];
  if (known && POSIX.has(name)) return [known, ...POSIX_FLAGS, exec];
  if (known && name === "fish") return [known, ...FISH_FLAGS, `exec ${argv.map(fishQuote).join(" ")}`];
  return [FALLBACK, ...FALLBACK_FLAGS, exec];
}

/** A shell tile's login, interactive shell: `$SHELL -l -i`, which reads the profile and the rc once each. */
const SHELL_FLAGS = ["-l", "-i"] as const;

/**
 * A shell tile: `$SHELL -l -i` for zsh, fish and the sh-likes. bash, as a login shell, reads
 * `.bashrc` only through `.bash_profile`/`.bash_login`/`.profile`; on a box with none of them it
 * would read no rc at all, so there it is started as a plain interactive bash instead (which
 * reads `.bashrc`, as hc's own shell did before). One rc read either way. A shell this doesn't
 * know: undefined, for hc's own shell (`$SHELL`, interactive).
 */
function loginShellArgv(known: string | null, name: string): string[] | undefined {
  if (known && name === "bash") return [known, "-c", bashShellScript(known)];
  if (known && (POSIX.has(name) || name === "fish")) return [known, ...SHELL_FLAGS];
  return undefined;
}

function bashShellScript(bash: string): string {
  const b = shQuote(bash);
  return `[ -e ~/.bash_profile ] || [ -e ~/.bash_login ] || [ -e ~/.profile ] || exec ${b} -i; exec ${b} -l -i`;
}

/**
 * A login bash reads `.bash_profile` (or `.profile`) but `.bashrc` only if that sources it, so a
 * PATH set only in `.bashrc` (nvm's installer puts it there) would be missed on a box without
 * such a profile. So before `exec`, bash reads `.bashrc` itself, but only when the program isn't
 * found yet: with the usual profile that sources it, `.bashrc` is still read once. zsh, fish and
 * the sh-likes read their interactive rc in a login, interactive shell already.
 */
function bashrcGuard(program: string): string {
  return `command -v ${shQuote(program)} >/dev/null 2>&1 || { [ -r ~/.bashrc ] && . ~/.bashrc; }; `;
}

/**
 * The program a terminal runs, given the argv it was started with: for one started by
 * `loginArgv`, the argv it execs (for a shell tile, the shell alone); anything else as it is.
 */
export function startedProgram(argv: readonly string[]): string[] {
  const [shell, ...flags] = argv;
  if (shell && argv.length === 3 && ((flags[0] === SHELL_FLAGS[0] && flags[1] === SHELL_FLAGS[1]) || (flags[0] === "-c" && flags[1] === bashShellScript(shell)))) return [shell];
  const script = flags.at(-1);
  const head = flags.slice(0, -1).join(" ");
  const fish = head === FISH_FLAGS.join(" ");
  if ((head === POSIX_FLAGS.join(" ") || head === FALLBACK_FLAGS.join(" ") || fish) && script) {
    const words = execWords(script, fish);
    if (words?.length) return words;
  }
  return [...argv];
}

/** The words of `exec …`, after bash's `.bashrc` guard if it has one for that program; null if not ours. */
function execWords(script: string, fish: boolean): string[] | null {
  const guarded = !fish && script.startsWith("command -v ");
  const at = guarded ? script.indexOf("; }; exec ") + "; }; ".length : 0;
  if ((guarded && at < "; }; ".length) || !script.startsWith("exec ", at)) return null;
  const words = unquote(script.slice(at + 5), fish);
  if (!words?.length || (guarded && script.slice(0, at) !== bashrcGuard(words[0]!))) return null;
  return words;
}

/** Splits what `shQuote` (or `fishQuote`) joined with spaces; null for anything else. */
function unquote(s: string, fish: boolean): string[] | null {
  const words: string[] = [];
  let i = 0;
  while (i < s.length) {
    let word = "";
    const start = i;
    while (i < s.length && s[i] !== " ") {
      if (s[i] === "'") {
        const end = fish ? fishQuoted(s, i + 1) : s.indexOf("'", i + 1);
        if (end === null || end === -1) return null;
        word += fish ? s.slice(i + 1, end).replace(/\\([\\'])/g, "$1") : s.slice(i + 1, end);
        i = end + 1;
      } else if (!fish && s.startsWith("\\'", i)) {
        word += "'";
        i += 2;
      } else {
        const m = BARE.exec(s.slice(i).match(/^[^ '\\]+/)?.[0] ?? "");
        if (!m) return null;
        word += m[0];
        i += m[0].length;
      }
    }
    if (i === start) return null; // two spaces, or one at an end
    words.push(word);
    i++; // the space
    if (i === s.length) return null;
  }
  return words;
}

/** The index of the quote closing a fish single-quoted word that opened before `from`; null if none. */
function fishQuoted(s: string, from: number): number | null {
  for (let i = from; i < s.length; i++) {
    if (s[i] === "\\" && (s[i + 1] === "\\" || s[i + 1] === "'")) i++;
    else if (s[i] === "'") return i;
  }
  return null;
}
