// The client's watch on a box's gateway feed (ticket 22): what was shown, for which project, read
// from the gateway's `/api/feed` (SSE) through the box's forwarded port, reconnecting when it drops.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { readEvents, shownOf, watchFeed, type FeedShown } from "../src/space/feed";

describe("reading the feed", () => {
  test("data lines of complete events; the rest waits for more", () => {
    const r = readEvents(': hello\n\ndata: {"a":1}\n\nevent: ping\ndata: {}\n\ndata: {"b"');
    expect(r.events).toEqual([{ event: "message", data: '{"a":1}' }, { event: "ping", data: "{}" }]);
    expect(r.rest).toBe('data: {"b"');
    expect(readEvents(r.rest + ":2}\r\n\r\n").events).toEqual([{ event: "message", data: '{"b":2}' }]);
  });

  test("an artifact event says its project, and whether it came with a review", () => {
    expect(shownOf(JSON.stringify({ type: "artifact", artifact: { project: "web", rid: "r3" } }))).toEqual({ project: "web", review: true });
    expect(shownOf(JSON.stringify({ type: "artifact", artifact: { project: "web" } }))).toEqual({ project: "web", review: false });
    // Review events (also answers and supersedes) are not a show: the artifact event of the same show is.
    expect(shownOf(JSON.stringify({ type: "review", review: { project: "web", state: "pending" } }))).toBeNull();
    expect(shownOf("not json")).toBeNull();
    expect(shownOf(JSON.stringify({ type: "artifact", artifact: {} }))).toBeNull();
  });
});

describe("watching a gateway", () => {
  let stop: (() => void) | null = null;
  let close: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    close?.();
  });

  test("hears each show, and reconnects after the gateway drops the feed", async () => {
    const clients: ServerResponse[] = [];
    let connects = 0;
    const server = createServer((req, res) => {
      if (req.url !== "/api/feed") return void res.writeHead(404).end();
      connects++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": hello\n\n");
      clients.push(res);
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    close = () => server.close();
    const port = (server.address() as AddressInfo).port;
    const heard: FeedShown[] = [];
    const line: boolean[] = [];
    stop = watchFeed(port, (s) => heard.push(s), { retryMs: 50, onLine: (up) => line.push(up) });
    await expect.poll(() => clients.length).toBe(1);
    await expect.poll(() => line).toEqual([true]);
    const send = (ev: unknown) => clients.at(-1)!.write(`data: ${JSON.stringify(ev)}\n\n`);
    send({ type: "review", review: { project: "web", state: "pending" } });
    send({ type: "artifact", artifact: { project: "web", rid: "r1" } });
    send({ type: "artifact", artifact: { project: "api" } });
    await expect.poll(() => heard).toEqual([{ project: "web", review: true }, { project: "api", review: false }]);
    // The gateway restarts: the feed is read again.
    clients.at(-1)!.end();
    await expect.poll(() => connects).toBe(2);
    await expect.poll(() => line).toEqual([true, false, true]);
    send({ type: "artifact", artifact: { project: "web", rid: "r2" } });
    await expect.poll(() => heard.length).toBe(3);
    stop();
    stop = null;
    for (const c of clients) c.end();
  });

  test("a feed gone silent (no pings) is read again", async () => {
    let connects = 0;
    const server = createServer((_req, res) => {
      connects++;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(": hello\n\n");
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    close = () => {
      server.closeAllConnections();
      server.close();
    };
    stop = watchFeed((server.address() as AddressInfo).port, () => {}, { retryMs: 20, silenceMs: 100 });
    await expect.poll(() => connects, { timeout: 2000 }).toBeGreaterThanOrEqual(2);
  });

  test("nothing listening: it keeps trying, quietly, until stopped", async () => {
    const server = createServer();
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((ok) => server.close(() => ok()));
    const line: boolean[] = [];
    stop = watchFeed(port, () => {}, { retryMs: 20, onLine: (up) => line.push(up) });
    await new Promise((ok) => setTimeout(ok, 100));
    expect(line).toEqual([]);
  });
});
