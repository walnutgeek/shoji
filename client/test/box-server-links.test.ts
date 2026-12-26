// Terminal links to box servers (ticket 49): which clicked links are an artifact, a box server or
// outside, and which box server targets the main process puts in a viewer's #server=.
import { describe, expect, test } from "vitest";
import { classifyLink, isServerTarget, serverFragment } from "../src/links/box-server";

// The port this machine reaches the box's gateway on, and the one the gateway listens on there.
const PORTS = [43117, 7717];
const server = (port: number, path: string) => ({ kind: "server", port, path });

describe("classifyLink", () => {
  test("localhost, 127.0.0.1 and [::1] with a port: a box server, with its path and query", () => {
    expect(classifyLink("http://localhost:3000/hello", PORTS)).toEqual(server(3000, "/hello"));
    expect(classifyLink("http://127.0.0.1:5173/", PORTS)).toEqual(server(5173, "/"));
    expect(classifyLink("http://[::1]:8080/app?x=1&y=2#top", PORTS)).toEqual(server(8080, "/app?x=1&y=2"));
    expect(classifyLink("http://LOCALHOST:3000", PORTS)).toEqual(server(3000, "/"));
  });

  test("without a port: the default one", () => {
    expect(classifyLink("http://localhost/", PORTS)).toEqual(server(80, "/"));
    expect(classifyLink("http://127.0.0.1/x", PORTS)).toEqual(server(80, "/x"));
    expect(classifyLink("http://[::1]", PORTS)).toEqual(server(80, "/"));
  });

  test("a path that starts with // stays a path on the box server", () => {
    expect(classifyLink("http://localhost:3000//evil.example/x", PORTS)).toEqual(server(3000, "/evil.example/x"));
  });

  test("the gateway's ports, forwarded or on the box, are never a box server", () => {
    for (const p of PORTS) {
      expect(classifyLink(`http://localhost:${p}/`, PORTS)).toEqual({ kind: "outside" });
      expect(classifyLink(`http://127.0.0.1:${p}/api/artifacts`, PORTS)).toEqual({ kind: "outside" });
      expect(classifyLink(`http://[::1]:${p}/`, PORTS)).toEqual({ kind: "outside" });
    }
  });

  test("a box whose gateway isn't known yet: any loopback port counts as box-local", () => {
    expect(classifyLink("http://localhost:3000/", [null, null])).toEqual(server(3000, "/"));
  });

  test("an artifact link wins over a box server", () => {
    expect(classifyLink("http://127.0.0.1:7717/a/demo/card/v1/", PORTS)).toEqual({ kind: "artifact", path: "/a/demo/card/v1/" });
    expect(classifyLink("http://127.0.0.1:43117/a/demo/card/v2/", PORTS)).toEqual({ kind: "artifact", path: "/a/demo/card/v2/" });
  });

  test("a hostname, a tailnet IP or a *.ts.net name goes outside", () => {
    for (const u of ["http://example.com:3000/", "http://devbox:3000/", "http://100.101.102.103:3000/", "http://devbox.tail1234.ts.net:3000/", "http://192.168.1.5:3000/", "http://127.0.0.2:3000/", "http://localhost.example.com:3000/"])
      expect(classifyLink(u, PORTS), u).toEqual({ kind: "outside" });
  });

  test("https, credentials and anything not http go outside", () => {
    for (const u of ["https://localhost:3000/", "http://user:pw@localhost:3000/", "ftp://localhost:21/", "not a url"])
      expect(classifyLink(u, PORTS), u).toEqual({ kind: "outside" });
  });
});

const ok = { port: 3000, path: "/hello", label: "local", url: "http://localhost:3000/hello" };

describe("isServerTarget", () => {
  test("a port, a path, a label and the original link", () => {
    expect(isServerTarget(ok)).toBe(true);
    expect(isServerTarget({ ...ok, port: 1, path: "/" })).toBe(true);
    expect(isServerTarget({ ...ok, port: 65535, path: "/a?b=c&d=%20" })).toBe(true);
  });

  test("a port that isn't an integer from 1 to 65535", () => {
    for (const port of [0, 65536, -1, 3000.5, NaN, "3000", null, undefined]) expect(isServerTarget({ ...ok, port }), String(port)).toBe(false);
  });

  test("a path that isn't one: no leading /, a leading //, not a string", () => {
    for (const path of ["", "hello", "//evil.example/", "http://x/", 1, null]) expect(isServerTarget({ ...ok, path }), String(path)).toBe(false);
  });

  test("a label or url that isn't a short string", () => {
    expect(isServerTarget({ ...ok, label: "x".repeat(65) })).toBe(false);
    expect(isServerTarget({ ...ok, label: 1 })).toBe(false);
    expect(isServerTarget({ ...ok, url: "x".repeat(2049) })).toBe(false);
    expect(isServerTarget({ ...ok, url: undefined })).toBe(false);
  });

  test("not an object", () => {
    for (const t of [null, undefined, "3000", 3000, []]) expect(isServerTarget(t), String(t)).toBe(false);
  });
});

describe("serverFragment", () => {
  test("#server=<port>&path=…&label=…&url=…, each part encoded", () => {
    expect(serverFragment({ port: 3000, path: "/a b?x=1&y=2", label: "my box", url: "http://localhost:3000/a b?x=1&y=2" })).toBe(
      "server=3000&path=%2Fa%20b%3Fx%3D1%26y%3D2&label=my%20box&url=http%3A%2F%2Flocalhost%3A3000%2Fa%20b%3Fx%3D1%26y%3D2",
    );
  });
});
