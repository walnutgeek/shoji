// Filesystem-backed artifacts and reviews under the shoji home directory.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, cpSync, statSync } from "node:fs";
import { join } from "node:path";

export type Kind = "card" | "diff" | "page";

export interface ArtifactMeta {
  id: string; // <project>/<slug>
  project: string;
  slug: string;
  dir: string; // <YYYY-MM-DD>-<slug>
  kind: Kind;
  title: string;
  agent: string;
  created: string;
  updated: string;
  versions: number;
  rid?: string; // review attached to the latest version
}

export interface Review {
  rid: string;
  artifact: string;
  version: number;
  kind: Kind;
  title: string;
  project: string;
  agent: string;
  created: string;
  state: "pending" | "answered" | "superseded";
  options?: { key: string; label: string }[];
  answer?: Record<string, unknown>;
  answered?: string;
  /** Set when the artifact was shown again before this review was answered. */
  superseded_by?: { version: number; rid: string | null };
  /** The agent's herdr pane, for nudging it when the answer comes while nobody awaits. */
  herdr?: { pane: string; terminal: string; socket: string };
  /** The agent's hc terminal (`t7`) and its core's socket, for the same nudge through hc. */
  hc?: { terminal: string; socket: string };
  /** The agent has received the answer (through `--await`). */
  delivered?: boolean;
  /** Outcome of the nudge, if one ran: sent, delivered, gone or expired. */
  nudge?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "artifact";
}

export class Store {
  constructor(readonly home: string) {
    mkdirSync(join(home, "artifacts"), { recursive: true });
    mkdirSync(join(home, "reviews"), { recursive: true });
  }

  private projectDir(project: string) {
    return join(this.home, "artifacts", project);
  }

  private findDir(project: string, slug: string): string | undefined {
    const pd = this.projectDir(project);
    if (!existsSync(pd)) return undefined;
    return readdirSync(pd).find((d) => d.slice(11) === slug);
  }

  get(project: string, slug: string): ArtifactMeta | undefined {
    const dir = this.findDir(project, slug);
    if (!dir) return undefined;
    return JSON.parse(readFileSync(join(this.projectDir(project), dir, "meta.json"), "utf8"));
  }

  /** Adds a new version of (project, slug); `write` fills the version directory. */
  addVersion(
    input: { project: string; slug: string; kind: Kind; title: string; agent: string },
    write: (versionDir: string) => void,
  ): ArtifactMeta {
    if (!SLUG_RE.test(input.project) || !SLUG_RE.test(input.slug)) {
      throw new Error(`invalid project or slug: ${input.project}/${input.slug}`);
    }
    const now = new Date().toISOString();
    const prev = this.get(input.project, input.slug);
    const meta: ArtifactMeta = prev
      ? { ...prev, kind: input.kind, title: input.title, agent: input.agent, updated: now, versions: prev.versions + 1, rid: undefined }
      : {
          id: `${input.project}/${input.slug}`, project: input.project, slug: input.slug,
          dir: `${now.slice(0, 10)}-${input.slug}`, kind: input.kind, title: input.title,
          agent: input.agent, created: now, updated: now, versions: 1,
        };
    const adir = join(this.projectDir(meta.project), meta.dir);
    const vdir = join(adir, `v${meta.versions}`);
    mkdirSync(vdir, { recursive: true });
    write(vdir);
    this.saveMeta(meta);
    return meta;
  }

  saveMeta(meta: ArtifactMeta) {
    writeFileSync(join(this.projectDir(meta.project), meta.dir, "meta.json"), JSON.stringify(meta, null, 2));
  }

  /** Resolves a served path `<project>/<slug>/v<N>/<file>` to a file on disk. */
  resolve(project: string, slug: string, version: number, file: string): string | undefined {
    const dir = this.findDir(project, slug);
    if (!dir || file.split("/").includes("..")) return undefined;
    const p = join(this.projectDir(project), dir, `v${version}`, file || "index.html");
    if (!existsSync(p)) return undefined;
    return statSync(p).isDirectory() ? join(p, "index.html") : p;
  }

  list(): ArtifactMeta[] {
    const root = join(this.home, "artifacts");
    const out: ArtifactMeta[] = [];
    for (const project of readdirSync(root)) {
      for (const dir of readdirSync(join(root, project))) {
        const m = join(root, project, dir, "meta.json");
        if (existsSync(m)) out.push(JSON.parse(readFileSync(m, "utf8")));
      }
    }
    return out.sort((a, b) => b.updated.localeCompare(a.updated));
  }

  // --- reviews ---

  private reviewPath(rid: string) {
    return join(this.home, "reviews", `${rid}.json`);
  }

  nextRid(): string {
    const nums = readdirSync(join(this.home, "reviews"))
      .map((f) => /^r(\d+)\.json$/.exec(f)?.[1])
      .filter(Boolean)
      .map(Number);
    return `r${(nums.length ? Math.max(...nums) : 0) + 1}`;
  }

  saveReview(r: Review) {
    writeFileSync(this.reviewPath(r.rid), JSON.stringify(r, null, 2));
  }

  review(rid: string): Review | undefined {
    if (!/^r\d+$/.test(rid)) return undefined;
    const p = this.reviewPath(rid);
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined;
  }

  reviews(state?: Review["state"]): Review[] {
    return readdirSync(join(this.home, "reviews"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(this.home, "reviews", f), "utf8")) as Review)
      .filter((r) => !state || r.state === state)
      .sort((a, b) => a.created.localeCompare(b.created));
  }
}

export function copyInto(src: string, vdir: string) {
  if (statSync(src).isDirectory()) cpSync(src, vdir, { recursive: true });
  else cpSync(src, join(vdir, "index.html"));
}
