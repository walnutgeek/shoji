// The session id an agent leaves on its terminal, and the argv that resumes it: pure.
import { describe, expect, test } from "vitest";
import { resumes, resumeStart, sessionLabels, sessionOf } from "../src/space/sessions";

const ID = "d0528a73-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const start = { argv: ["sh", "-c", 'exec claude "$@"', "claude"], env: { CLAUDE_CONFIG_DIR: "/home/me/.ultra" } };

describe("resuming a session", () => {
  test("the id is the one an agent of the entry's own kind left", () => {
    expect(sessionOf({ "shoji-session": `claude:${ID}`, "shoji-session-pid": "7", other: "x" }, "claude")).toBe(ID);
    expect(sessionOf({ "shoji-session": "pi:0199-a.b_c" }, "pi")).toBe("0199-a.b_c");
    expect(sessionOf({ "shoji-session": `pi:${ID}` }, "claude")).toBeNull();
    expect(sessionOf({ "shoji-session": `claude:${ID}` }, "pi")).toBeNull();
    for (const labels of [undefined, {}, { "shoji-session": "" }, { "shoji-session": ID }] as (Record<string, string> | undefined)[]) expect(sessionOf(labels, "claude")).toBeNull();
  });

  test("any program on the box can set the label: what isn't a plain id counts as unknown", () => {
    for (const id of ["", "-p", "--dangerously-skip-permissions", "a b", "a\n", "../x", "/etc/passwd", "$(id)", "a:b", "x.jsonl", "é", "x".repeat(129)]) {
      expect(sessionOf({ "shoji-session": `claude:${id}` }, "claude")).toBeNull();
    }
  });

  test("the entry's own command and env, with the kind's option after it", () => {
    expect(resumeStart(start, "claude", ID)).toEqual({ argv: [...start.argv, "--resume", ID], env: start.env });
    expect(resumeStart({ argv: ["pi"], env: {} }, "pi", "0199-a")).toEqual({ argv: ["pi", "--session", "0199-a"], env: {} });
  });

  test("without an id, the agent's own list of sessions", () => {
    expect(resumeStart(start, "claude", null).argv).toEqual([...start.argv, "--resume"]);
    expect(resumeStart({ argv: ["pi"], env: {} }, "pi", null).argv).toEqual(["pi", "--resume"]);
  });

  test("the label for the new terminal reads back as that session; only claude and pi have sessions", () => {
    expect(sessionLabels("claude", ID)).toEqual({ "shoji-session": `claude:${ID}` });
    expect(sessionOf(sessionLabels("pi", "0199-a"), "pi")).toBe("0199-a");
    expect([resumes("claude"), resumes("pi"), resumes("other"), resumes(null)]).toEqual([true, true, false, false]);
  });
});
