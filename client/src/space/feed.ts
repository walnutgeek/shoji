// What agents show on a box, as the client hears it (ticket 22): the box's gateway feed
// (`/api/feed`, server-sent events), read in the main process through the box's forwarded gateway
// port, so a space learns of a new review while it has no viewer tile open. One feed per box for
// all its spaces: each show names its project. Reconnects on its own when the feed drops (the
// gateway restarting, the line dropping) or goes silent (the gateway pings every 15 s).

/** One show: an artifact for `project`, with a review (`show … --review`) or without. */
export interface FeedShown {
  project: string;
  review: boolean;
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
  return { project: a.project, review: typeof a.rid === "string" && a.rid !== "" };
}

export interface WatchOptions {
  /** Wait before reading the feed again after it dropped or couldn't be reached (ms, default 1000). */
  retryMs?: number;
  /** A feed that sent nothing (not even a ping) for this long is read again (ms, default 40 000). */
  silenceMs?: number;
  /**
   * The feed is being read (true) or dropped (false). A show made while it is down is not heard:
   * the gateway keeps no backlog of its feed.
   */
  onLine?: (up: boolean) => void;
}

/** Reads `http://127.0.0.1:<port>/api/feed` until stopped, calling `onShown` for each show. Returns a stop. */
export function watchFeed(port: number, onShown: (s: FeedShown) => void, options: WatchOptions = {}): () => void {
  const retryMs = options.retryMs ?? 1000;
  const silenceMs = options.silenceMs ?? 40_000;
  let stopped = false;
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
      const decoder = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        heard();
        const r = readEvents(buf + decoder.decode(chunk, { stream: true }));
        buf = r.rest;
        for (const e of r.events) {
          if (e.event !== "message") continue;
          const s = shownOf(e.data);
          if (s && !stopped) onShown(s);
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
