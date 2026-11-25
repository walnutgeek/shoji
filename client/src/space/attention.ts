// What an agent's status shows on this screen (pure; per client, like folding). The agent's own
// words (OSC 7501) mostly show as said, except `done`, which follows herdr's meaning: the agent
// finished a turn while you weren't looking at it. Once you look, it reads idle. A space shows its
// most urgent tile.

/** What a tile or a space shows, most urgent first. */
export type Shown = "blocked" | "error" | "done" | "working" | "idle";
/**
 * blocked (it waits on you) > error (it stopped on a failure: needs you too, but asked for nothing)
 * > done (finished, unseen) > working > idle.
 */
export const URGENCY: readonly Shown[] = ["blocked", "error", "done", "working", "idle"];

const BUSY = new Set(["working", "blocked", "error"]);

interface Seen {
  word: string | null;
  /** A turn ended while you weren't looking, and you haven't looked since. */
  unseen: boolean;
}

/** Tiles' attention, by tile id. */
export class Attention {
  private seen = new Map<string, Seen>();

  /** The tile's agent reported `word` (null: nothing, or it ended). `looking`: you are looking at the tile now. */
  observe(id: string, word: string | null, looking: boolean): void {
    const prev = this.seen.get(id);
    if (!prev) {
      // First sight (a window opened after the turn ended): a done you haven't seen yet.
      this.seen.set(id, { word, unseen: word === "done" && !looking });
      return;
    }
    if (prev.word === word) return;
    let unseen = prev.unseen;
    if (word !== null && BUSY.has(word)) unseen = false;
    else if (word !== null && (word === "done" || (prev.word !== null && BUSY.has(prev.word)))) unseen = !looking;
    this.seen.set(id, { word, unseen });
  }

  /** You looked at the tile: a finished turn there is seen. */
  look(id: string): void {
    const s = this.seen.get(id);
    if (s?.unseen) this.seen.set(id, { ...s, unseen: false });
  }

  /** What the tile shows; null when its program says nothing. */
  of(id: string): Shown | null {
    const s = this.seen.get(id);
    if (!s || s.word === null) return null;
    if (s.word === "working" || s.word === "blocked" || s.word === "error") return s.word;
    return s.unseen ? "done" : "idle";
  }

  /** Forgets every tile but these. */
  keep(ids: Iterable<string>): void {
    const keep = new Set(ids);
    for (const id of [...this.seen.keys()]) if (!keep.has(id)) this.seen.delete(id);
  }
}

/** The most urgent of these (null for tiles that say nothing). */
export function mostUrgent(shown: Iterable<Shown | null>): Shown | null {
  let best: Shown | null = null;
  for (const s of shown) if (s && (best === null || URGENCY.indexOf(s) < URGENCY.indexOf(best))) best = s;
  return best;
}
