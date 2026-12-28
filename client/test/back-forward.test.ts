// A box server tab's back and forward list (#53): kept by Electron main per tab, since the tab's
// frame is cross-origin and its own history.back() would walk the whole page's session history.
import { describe, expect, test } from "vitest";
import { BackForward, leavesBoxServer, serverHost, serverPortOf } from "../src/viewer/back-forward";

const HOST = "p3000.localhost:40123";
const at = (path: string) => `http://${HOST}${path}`;

describe("a box server tab's back and forward list", () => {
  test("starts empty, with nowhere to go", () => {
    const l = new BackForward(HOST);
    expect(l.state()).toEqual({ canBack: false, canForward: false, url: null });
    expect(l.back()).toBeNull();
    expect(l.forward()).toBeNull();
  });

  test("each page visited is pushed; back and forward walk them and say where to go", () => {
    const l = new BackForward(HOST);
    l.visit(at("/"));
    l.visit(at("/a"));
    l.visit(at("/b"));
    expect(l.state()).toEqual({ canBack: true, canForward: false, url: at("/b") });
    expect(l.back()).toBe(at("/a"));
    expect(l.back()).toBe(at("/"));
    expect(l.state()).toEqual({ canBack: false, canForward: true, url: at("/") });
    expect(l.back()).toBeNull();
    expect(l.forward()).toBe(at("/a"));
    expect(l.state()).toEqual({ canBack: true, canForward: true, url: at("/a") });
  });

  test("the load that back or forward causes (the same URL again) pushes nothing, nor does a reload", () => {
    const l = new BackForward(HOST);
    l.visit(at("/"));
    l.visit(at("/a"));
    l.visit(at("/b"));
    l.back();
    expect(l.visit(at("/a"))).toBe(false);
    expect(l.state()).toEqual({ canBack: true, canForward: true, url: at("/a") });
  });

  test("a new page after going back drops the pages ahead", () => {
    const l = new BackForward(HOST);
    l.visit(at("/"));
    l.visit(at("/a"));
    l.visit(at("/b"));
    l.back();
    l.back();
    expect(l.visit(at("/c"))).toBe(true);
    expect(l.state()).toEqual({ canBack: true, canForward: false, url: at("/c") });
    expect(l.back()).toBe(at("/"));
  });

  test("an in-page route change (pushState, a #fragment) is a page like any other", () => {
    const l = new BackForward(HOST);
    l.visit(at("/app"));
    l.visit(at("/app/users?page=2"));
    l.visit(at("/app/users?page=2#row-7"));
    expect(l.back()).toBe(at("/app/users?page=2"));
    expect(l.back()).toBe(at("/app"));
  });

  test("only the tab's own host is kept: another port, the gateway's page or an error page is ignored", () => {
    const l = new BackForward(HOST);
    l.visit(at("/"));
    expect(l.visit("http://p3001.localhost:40123/x")).toBe(false);
    expect(l.visit("http://127.0.0.1:40123/?project=p")).toBe(false);
    expect(l.visit("http://p3000.localhost:7717/x")).toBe(false);
    expect(l.visit("chrome-error://chromewebdata/")).toBe(false);
    expect(l.visit("not a url")).toBe(false);
    expect(l.state()).toEqual({ canBack: false, canForward: false, url: at("/") });
  });

  test("is capped: past the cap the oldest page goes", () => {
    const l = new BackForward(HOST, 3);
    for (const p of ["/1", "/2", "/3", "/4", "/5"]) l.visit(at(p));
    expect(l.back()).toBe(at("/4"));
    expect(l.back()).toBe(at("/3"));
    expect(l.back()).toBeNull();
    expect(l.forward()).toBe(at("/4"));
  });

  test("the cap is 50 by default", () => {
    const l = new BackForward(HOST);
    for (let i = 0; i < 60; i++) l.visit(at("/" + i));
    let steps = 0;
    while (l.back()) steps++;
    expect(steps).toBe(49);
    expect(l.state().url).toBe(at("/10"));
  });
});

describe("which box server tab a frame's URL is", () => {
  test("p<port>.localhost on the gateway's port gives the port", () => {
    expect(serverPortOf("http://p3000.localhost:40123/a?b#c", 40123)).toBe(3000);
    expect(serverPortOf("http://p65535.localhost:40123/", 40123)).toBe(65535);
  });

  test("anything else gives null", () => {
    expect(serverPortOf("http://p3000.localhost:7717/", 40123)).toBeNull();
    expect(serverPortOf("http://127.0.0.1:40123/a/p/s/v1/", 40123)).toBeNull();
    expect(serverPortOf("http://p0.localhost:40123/", 40123)).toBeNull();
    expect(serverPortOf("http://p70000.localhost:40123/", 40123)).toBeNull();
    expect(serverPortOf("http://x.p3000.localhost:40123/", 40123)).toBeNull();
    expect(serverPortOf("https://p3000.localhost:40123/", 40123)).toBeNull();
    expect(serverPortOf("about:blank", 40123)).toBeNull();
    expect(serverPortOf("nonsense", 40123)).toBeNull();
  });
});

describe("a box server tab's frame stays on its own host", () => {
  test("serverHost is the host serverPortOf reads", () => {
    expect(serverHost(3000, 40123)).toBe("p3000.localhost:40123");
    expect(serverPortOf(`http://${serverHost(3000, 40123)}/x`, 40123)).toBe(3000);
  });

  test("leaving: to the gateway's own origin, another port's host, or anywhere else", () => {
    const from = "http://p3000.localhost:40123/a";
    expect(leavesBoxServer(from, "http://127.0.0.1:40123/a/p/s/v1/", 40123)).toBe(true);
    expect(leavesBoxServer(from, "http://p4000.localhost:40123/", 40123)).toBe(true);
    expect(leavesBoxServer(from, "https://example.com/", 40123)).toBe(true);
    expect(leavesBoxServer(from, "about:blank", 40123)).toBe(true);
  });

  test("not leaving: the same host (any path, a reload), or a frame that wasn't a box server's", () => {
    expect(leavesBoxServer("http://p3000.localhost:40123/a", "http://p3000.localhost:40123/b?q#h", 40123)).toBe(false);
    expect(leavesBoxServer("http://p3000.localhost:40123/a", "http://p3000.localhost:40123/a", 40123)).toBe(false);
    expect(leavesBoxServer("http://127.0.0.1:40123/a/p/s/v1/", "https://example.com/", 40123)).toBe(false);
    expect(leavesBoxServer("", "http://127.0.0.1:40123/", 40123)).toBe(false);
  });
});
