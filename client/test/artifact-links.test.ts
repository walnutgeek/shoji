// Terminal links to artifacts (ticket 45): which links are the box's artifacts, reduced to their
// gateway path, and which paths the main process puts in a viewer's #open=.
import { describe, expect, test } from "vitest";
import { artifactPath, isArtifactPath, openFragment, withFragment, withoutFragment } from "../src/links/artifact";

// The port this machine reaches the box's gateway on, and the one `show` on the box prints.
const PORTS = [43117, 7717];

describe("artifactPath", () => {
  test("an artifact on this box's forwarded port: its gateway path", () => {
    expect(artifactPath("http://127.0.0.1:43117/a/demo/card/v2/", PORTS)).toBe("/a/demo/card/v2/");
  });

  test("an artifact as `show` on the box printed it, on the box's own port", () => {
    expect(artifactPath("http://127.0.0.1:7717/a/demo/card/v1/index.html", PORTS)).toBe("/a/demo/card/v1/index.html");
  });

  test("the path only: no query, no fragment; an encoded segment stays encoded", () => {
    expect(artifactPath("http://127.0.0.1:7717/a/my%20proj/card/v1/?x=1#top", PORTS)).toBe("/a/my%20proj/card/v1/");
  });

  test("another port: some other server on this machine, or another box's gateway", () => {
    expect(artifactPath("http://127.0.0.1:3000/a/demo/card/v1/", PORTS)).toBeNull();
    expect(artifactPath("http://127.0.0.1/a/demo/card/v1/", [...PORTS, 80])).toBeNull();
  });

  test("not under /a/<project>/<slug>/: the viewer page, the API, a bare project", () => {
    expect(artifactPath("http://127.0.0.1:7717/?project=demo", PORTS)).toBeNull();
    expect(artifactPath("http://127.0.0.1:7717/api/artifacts", PORTS)).toBeNull();
    expect(artifactPath("http://127.0.0.1:7717/a/demo/", PORTS)).toBeNull();
    expect(artifactPath("http://127.0.0.1:7717/b/demo/card/v1/", PORTS)).toBeNull();
  });

  test("other hosts and schemes", () => {
    expect(artifactPath("http://localhost:7717/a/demo/card/v1/", PORTS)).toBeNull();
    expect(artifactPath("http://example.com:7717/a/demo/card/v1/", PORTS)).toBeNull();
    expect(artifactPath("https://127.0.0.1:7717/a/demo/card/v1/", PORTS)).toBeNull();
    expect(artifactPath("http://user@127.0.0.1:7717/a/demo/card/v1/", PORTS)).toBeNull();
    expect(artifactPath("not a url", PORTS)).toBeNull();
  });

  test("a box with no gateway: no port matches", () => {
    expect(artifactPath("http://127.0.0.1:7717/a/demo/card/v1/", [null, null])).toBeNull();
  });
});

describe("isArtifactPath", () => {
  test("a gateway artifact path", () => {
    expect(isArtifactPath("/a/demo/card/v1/")).toBe(true);
    expect(isArtifactPath("/a/my%20proj/card/v3/page.html")).toBe(true);
  });

  test("anything else: a URL, another host, a way out, a query, not a string", () => {
    for (const p of ["http://127.0.0.1:7717/a/demo/card/v1/", "//evil.example/a/x/y/", "/a/demo/../../etc/", "/a/demo/card/v1/?x", "/a/demo/card/v1/#x", "/a/demo/", "/a//card/", "/api/x", "", 42, null])
      expect(isArtifactPath(p), String(p)).toBe(false);
  });
});

describe("withFragment", () => {
  test("sets the fragment to #open=<path>, encoded, replacing any fragment there was", () => {
    expect(withFragment("http://127.0.0.1:43117/?project=demo", openFragment("/a/demo/card/v1/"))).toBe("http://127.0.0.1:43117/?project=demo#open=%2Fa%2Fdemo%2Fcard%2Fv1%2F");
    expect(withFragment("http://127.0.0.1:43117/?project=demo#open=x", openFragment("/a/b/c/v1/"))).toBe("http://127.0.0.1:43117/?project=demo#open=%2Fa%2Fb%2Fc%2Fv1%2F");
  });

  test("withoutFragment: the same page whatever its fragment", () => {
    expect(withoutFragment("http://127.0.0.1:1/?project=demo#open=x")).toBe("http://127.0.0.1:1/?project=demo");
    expect(withoutFragment("http://127.0.0.1:1/?project=demo")).toBe("http://127.0.0.1:1/?project=demo");
  });
});
