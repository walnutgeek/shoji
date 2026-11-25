// A space's project name, worked out on the box the way the gateway names projects
// (`project()` in src/cli.ts): the git top-level's basename, else the directory's, slugified.
// The viewer filters by this name, so the two must agree.
import type { BoxRuntime } from "../runtime/runtime";

/** Mirrors `slugify` in src/store.ts (the gateway's); keep the two the same. */
export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "artifact"
  );
}

/** The last path segment, as node's `basename` gives it. */
function basename(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() ?? "";
}

// On the box: expand a leading ~, enter the directory, print where that is (physically, as a
// process's cwd is) and the git top-level, if any.
const RESOLVE = `d=$1
case $d in "~"|"~/"*) d=$HOME\${d#"~"} ;; esac
cd -- "$d" 2>/dev/null || { echo "no directory $1 on the box" >&2; exit 1; }
pwd -P
git rev-parse --show-toplevel 2>/dev/null || true`;

/** The directory as the box resolves it, and the project name the gateway would give it. */
export async function resolveProject(rt: BoxRuntime, dir: string): Promise<{ dir: string; project: string }> {
  const r = await rt.exec(["sh", "-c", RESOLVE, "sh", dir], { timeoutS: 15 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `no directory ${dir} on the box`);
  const [resolved, top] = r.stdout.split("\n");
  if (!resolved) throw new Error(`no directory ${dir} on the box`);
  return { dir: resolved, project: slugify(basename(top || resolved)) };
}

// On the box: expand a leading ~ in the parent part, enter it, and print its subdirectories,
// NUL-separated (a name may hold anything but NUL and /).
const SUBDIRS = `d=$1
case $d in "~"|"~/"*) d=$HOME\${d#"~"} ;; esac
cd -- "\${d:-.}" 2>/dev/null || exit 0
for f in * .*; do
  case $f in .|..) continue ;; esac
  [ -d "$f" ] && printf '%s\\0' "$f"
done
exit 0`;

/** At most this many completions are offered. */
const MAX_COMPLETIONS = 200;

/**
 * Directories on the box that complete what was typed: `parent/leaf` gives the subdirectories of
 * `parent` starting with `leaf`, as typed (a leading ~ stays ~) with a trailing /. Hidden ones
 * only when `leaf` starts with a dot. A relative path is relative to where the box's core runs,
 * as `resolveProject` takes it. A parent that isn't there completes to nothing.
 */
export async function completeDir(rt: BoxRuntime, typed: string): Promise<string[]> {
  const cut = typed.lastIndexOf("/");
  const parent = cut < 0 ? "" : typed.slice(0, cut + 1);
  const leaf = cut < 0 ? typed : typed.slice(cut + 1);
  if (parent === "" && leaf.startsWith("~")) return "~".startsWith(leaf) ? ["~/"] : [];
  const r = await rt.exec(["sh", "-c", SUBDIRS, "sh", parent], { timeoutS: 10 });
  if (r.code !== 0) return [];
  return r.stdout
    .split("\0")
    .filter((name) => name !== "" && name.startsWith(leaf) && (leaf.startsWith(".") || !name.startsWith(".")))
    .sort()
    .slice(0, MAX_COMPLETIONS)
    .map((name) => `${parent}${name}/`);
}
