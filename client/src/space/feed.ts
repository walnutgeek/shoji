// What agents show on a box, as the client hears it (ticket 22): the box's gateway feed
// (`/api/feed`, server-sent events), read in the main process through the box's forwarded gateway
// port, so a space learns of a new review while it has no viewer tile open. One feed per box for
// all its spaces: each show names its project. Reconnects on its own when the feed drops (the
// gateway restarting, the line dropping) or goes silent (the gateway pings every 15 s). The feed
// keeps no backlog, so on each (re)connect the gateway's pending reviews are read too, and those
// not heard yet are told as shows: a review shown while the feed was down still brings its viewer back.

/** One show: an artifact for `project`, with a review (`show … --review`, its `rid`) or without. */
export interface FeedShown {
  project: string;
  review: boolean;
  rid?: string;
}

export interface FeedEvent {
  event: string;
  data: string;
}

/** Complete events in `buf` (each ends with a blank line), and what is left of an event still coming in. */
export function readEvents(buf: string): { events: FeedEvent[]; rest: string } {
  const parts = buf.replace(/\r\n?/g, "\n").split("\n\n");
  const rest = parts.pop()!;
  const events: FeedEvent[] = [];
  for (const part of parts) {
    let event = "message";
    const data: string[] = [];
    for (const line of part.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length > 0) events.push({ event, data: data.join("\n") });
  }
  return { events, rest };
}

/**
 * The show an event's data tells of. Every show sends one `artifact` event, with `rid` when it
 * carries a review (a new version of an artifact without one has none). `review` events also come
 * on answers and supersedes, so they are not used.
 */
export function shownOf(data: string): FeedShown | null {
  let ev: { type?: unknown; artifact?: { project?: unknown; rid?: unknown } };
  try {
    ev = JSON.parse(data);
  } catch {
    return null;
  }
  const a = ev?.type === "artifact" ? ev.artifact : undefined;
  if (!a || typeof a.project !== "string") return null;
  return typeof a.rid === "string" && a.rid !== "" ? { project: a.project, review: true, rid: a.rid } : { project: a.project, review: false };
}

/** The reviews in the gateway's `/api/reviews?state=pending` answer, as shows; anything malformed is left out. */
export function pendingOf(body: unknown): FeedShown[] {
  if (!Array.isArray(body)) return [];
  return body.flatMap((r: { rid?: unknown; project?: unknown; state?: unknown }) =>
    typeof r?.rid === "string" && r.rid !== "" && typeof r.project === "string" && r.state === "pending" ? [{ project: r.project, review: true, rid: r.rid }] : [],
  );
}

export interface WatchOptions {
  /** Wait before reading the feed again after it dropped or couldn't be reached (ms, default 1000). */
  retryMs?: number;
  /** A feed that sent nothing (not even a ping) for this long is read again (ms, default 40 000). */
  silenceMs?: number;
  /**
   * The feed is being read (true) or dropped (false). A plain artifact shown while it is down is
   * not heard (the gateway keeps no backlog of its feed); a review still pending is, on the next connect.
   */
  onLine?: (up: boolean) => void;
}

/**
 * Reads `http://127.0.0.1:<port>/api/feed` until stopped, calling `onShown` for each show. On each
 * connect it also reads the pending reviews and tells those it hasn't told yet. Each review is
 * told once per watch, by its rid, whether heard on the feed or read as pending; an answered or
 * superseded one is not pending, so it is never told late. Returns a stop.
 */
export function watchFeed(port: number, onShown: (s: FeedShown) => void, options: WatchOptions = {}): () => void {
  const retryMs = options.retryMs ?? 1000;
  const silenceMs = options.silenceMs ?? 40_000;
  let stopped = false;
  const told = new Set<string>();
  const tell = (s: FeedShown) => {
    if (stopped || (s.rid && told.has(s.rid))) return;
    if (s.rid) told.add(s.rid);
    onShown(s);
  };
  // After the feed is open, so a review shown meanwhile is on one or the other (or both: told once).
  const catchUp = async (signal: AbortSignal) => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/reviews?state=pending`, { signal });
      if (res.ok) for (const s of pendingOf(await res.json())) tell(s);
    } catch {
      // Not read this time: the next connect tries again.
    }
  };
  let ctl: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const read = async () => {
    ctl = new AbortController();
    const mine = ctl;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    let up = false;
    const heard = () => {
      if (quiet) clearTimeout(quiet);
      quiet = setTimeout(() => mine.abort(), silenceMs);
    };
    try {
      heard();
      const res = await fetch(`http://127.0.0.1:${port}/api/feed`, { signal: mine.signal, headers: { accept: "text/event-stream" } });
      if (!res.ok || !res.body) throw new Error(`feed: ${res.status}`);
      up = true;
      if (!stopped) options.onLine?.(true);
      void catchUp(mine.signal);
      const decoder = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        heard();
        const r = readEvents(buf + decoder.decode(chunk, { stream: true }));
        buf = r.rest;
        for (const e of r.events) {
          if (e.event !== "message") continue;
          const s = shownOf(e.data);
          if (s) tell(s);
        }
      }
    } catch {
      // Dropped, refused or gone silent: read it again below.
    } finally {
      if (quiet) clearTimeout(quiet);
      mine.abort();
      if (up && !stopped) options.onLine?.(false);
    }
    if (!stopped) retry = setTimeout(() => void read(), retryMs);
  };
  void read();
  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    ctl?.abort();
  };
}
