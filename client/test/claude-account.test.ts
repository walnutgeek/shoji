// What a claude entry's two checks print (ticket 28), read: `claude auth status` (JSON) and
// `claude -p /usage` (text), then the picker line and the tile badge made from them.
import { describe, expect, test } from "vitest";
import { accountLine, parseAuthStatus, parseUsage, readingOf, usageBadge, type AccountReading } from "../src/space/claude-account";

// Shaped like `claude auth status` on a box (claude 2.1.x, 2026-11-27); the address is made up.
const LOGGED_IN = JSON.stringify(
  {
    loggedIn: true,
    authMethod: "claude.ai",
    apiProvider: "firstParty",
    email: "someone@example.com",
    subscriptionType: "max",
    planTier: "max_20x",
    loginExpiresAt: "2026-12-25T18:00:00.000Z",
    configDirectory: "/home/u/.claude-ultra",
  },
  null,
  2,
);
// As a scratch config dir that never logged in prints it (claude 2.1.326), exit 1.
const LOGGED_OUT = JSON.stringify(
  { loggedIn: false, authMethod: "none", apiProvider: "firstParty", analyticsDisabled: false, projectsDirectory: "/tmp/x/cfg/projects", configDirectory: "/tmp/x/cfg", loginExpiresAt: null, consoleProfileSignInOffered: true },
  null,
  2,
);
// `claude -p /usage`: the session block, then the plan's limits.
const USAGE = `Estimated cost:        $0.0000
Total duration (API):  0s
Total duration (wall): 0s
Total code changes:    0 lines added, 0 lines removed
Usage:                 0 input, 0 output, 0 cache read, 0 cache write

Current session: 17% used · resets Nov 27, 8:40pm (America/Los_Angeles)
Current week (all models): 76% used · resets Nov 28, 1pm (America/Los_Angeles)
Current week (Sonnet only): 3% used · resets Nov 28, 1pm (America/Los_Angeles)
`;
// An account with no session line.
const NO_SESSION = `Current week (all models): 20% used · resets Dec 2, 9am (Europe/Berlin)\nCurrent week (Opus): 85% used · resets Dec 2, 9am (Europe/Berlin)\n`;

// Friday, 27 Nov 2026, 9pm local.
const NOW = new Date(2026, 10, 27, 21, 0).getTime();

describe("parseAuthStatus", () => {
  test("logged in: email, plan tier, when the login ends", () => {
    expect(parseAuthStatus(LOGGED_IN, 0)).toEqual({ loggedIn: true, email: "someone@example.com", plan: "max_20x", loginEndsAt: Date.parse("2026-12-25T18:00:00.000Z") });
  });

  test("each field is optional: the subscription type stands in for the tier; epoch seconds or ms", () => {
    expect(parseAuthStatus('{"loggedIn": true, "subscriptionType": "pro"}', 0)).toEqual({ loggedIn: true, email: null, plan: "pro", loginEndsAt: null });
    expect(parseAuthStatus('{"loggedIn": true, "loginExpiresAt": 1798221600}', 0)?.loginEndsAt).toBe(1798221600_000);
    expect(parseAuthStatus('{"loggedIn": true, "loginExpiresAt": 1798221600000}', 0)?.loginEndsAt).toBe(1798221600_000);
    expect(parseAuthStatus('{"loggedIn": true, "loginExpiresAt": "soon", "email": 3}', 0)).toEqual({ loggedIn: true, email: null, plan: null, loginEndsAt: null });
  });

  test("rc output around the JSON is skipped", () => {
    expect(parseAuthStatus(`welcome to the box\n${LOGGED_IN}\nbye\n`, 0)?.plan).toBe("max_20x");
  });

  test("logged out: loggedIn false (exit 1), or exit 1 with something else printed", () => {
    expect(parseAuthStatus(LOGGED_OUT, 1)).toEqual({ loggedIn: false, email: null, plan: null, loginEndsAt: null });
    expect(parseAuthStatus("Not logged in. Run claude auth login.\n", 1)).toEqual({ loggedIn: false, email: null, plan: null, loginEndsAt: null });
    expect(parseAuthStatus('{"authMethod": "none"}', 1)?.loggedIn).toBe(false);
  });

  test("garbage, a missing program or a timeout: unknown", () => {
    expect(parseAuthStatus("garbage {{{", 0)).toBeNull();
    expect(parseAuthStatus("", 0)).toBeNull();
    expect(parseAuthStatus("sh: claude: not found", 127)).toBeNull();
    expect(parseAuthStatus("", null)).toBeNull();
    expect(parseAuthStatus("[1, 2]", 0)).toBeNull();
  });
});

describe("parseUsage", () => {
  test("each `<label>: <N>% used · resets <when>` line; the rest is ignored", () => {
    expect(parseUsage(USAGE)).toEqual([
      { label: "Current session", short: "5h", percent: 17, resets: "Nov 27, 8:40pm", main: true },
      { label: "Current week (all models)", short: "week", percent: 76, resets: "Nov 28, 1pm", main: true },
      { label: "Current week (Sonnet only)", short: "Sonnet week", percent: 3, resets: "Nov 28, 1pm", main: false },
    ]);
  });

  test("no session line", () => {
    expect(parseUsage(NO_SESSION).map((l) => [l.short, l.percent, l.main])).toEqual([
      ["week", 20, true],
      ["Opus week", 85, false],
    ]);
  });

  test("a line without a reset, other separators, decimals", () => {
    expect(parseUsage("Current session: 4.5% used\nCurrent week (all models): 9% used - Resets Dec 1\n")).toEqual([
      { label: "Current session", short: "5h", percent: 4.5, resets: null, main: true },
      { label: "Current week (all models)", short: "week", percent: 9, resets: "Dec 1", main: true },
    ]);
  });

  test("garbage, or a logged-out session block only: nothing", () => {
    expect(parseUsage("garbage\n%%% used\n: 5% used\n")).toEqual([]);
    expect(parseUsage("")).toEqual([]);
    expect(parseUsage(USAGE.split("\n\n")[0]!)).toEqual([]);
  });
});

const reading = (auth: string, code: number | null, usage: string | null, at = NOW): AccountReading => readingOf(at, { code, stdout: auth }, usage === null ? null : { code: 0, stdout: usage });

describe("accountLine: what the picker shows for an entry", () => {
  test("plan, email, login end, the main limits, a reset beside one at 50% or more", () => {
    expect(accountLine(reading(LOGGED_IN, 0, USAGE), NOW)).toBe("max_20x · someone@example.com · login ends 25 Dec · 5h 17% · week 76% (resets Sat 1pm)");
  });

  test("no session line; another limit shows only above 80%", () => {
    expect(accountLine(reading(LOGGED_IN, 0, NO_SESSION), NOW)).toBe("max_20x · someone@example.com · login ends 25 Dec · week 20% · Opus week 85% (resets Wed 9am)");
  });

  test("logged out; unknown account; usage unknown; not checked yet", () => {
    expect(accountLine(reading(LOGGED_OUT, 1, null), NOW)).toBe("logged out");
    expect(accountLine(reading("garbage", 0, null), NOW)).toBe("account unknown");
    expect(accountLine(reading(LOGGED_IN, 0, "garbage"), NOW)).toBe("max_20x · someone@example.com · login ends 25 Dec · usage unknown");
    expect(accountLine(null, NOW)).toBe("checking account…");
  });

  test("a reading older than 15 minutes says how old", () => {
    expect(accountLine(reading(LOGGED_OUT, 1, null, NOW - 14 * 60_000), NOW)).toBe("logged out");
    expect(accountLine(reading(LOGGED_OUT, 1, null, NOW - 20 * 60_000), NOW)).toBe("logged out · checked 20 min ago");
    expect(accountLine(reading(LOGGED_OUT, 1, null, NOW - 3 * 3600_000), NOW)).toBe("logged out · checked 3 h ago");
  });

  test("a reset far off shows its date; one in another form as said, without the zone", () => {
    const far = "Current week (all models): 90% used · resets Dec 20, 1pm (UTC)\nCurrent session: 60% used · resets 8:40pm (UTC)\n";
    expect(accountLine(reading('{"loggedIn": true}', 0, far), NOW)).toBe("week 90% (resets 20 Dec 1pm) · 5h 60% (resets 8:40pm)");
  });

  test("a login that has ended", () => {
    expect(accountLine(reading('{"loggedIn": true, "loginExpiresAt": "2026-11-01T12:00:00Z"}', 0, null), NOW)).toBe("login ended 1 Nov · usage unknown");
  });
});

describe("usageBadge: shown on an agent tile only above 80%", () => {
  test("none at or below 80%", () => {
    expect(usageBadge(reading(LOGGED_IN, 0, USAGE))).toBeNull();
    expect(usageBadge(reading(LOGGED_IN, 0, "Current week (all models): 80% used\n"))).toBeNull();
    expect(usageBadge(null)).toBeNull();
    expect(usageBadge(reading(LOGGED_OUT, 1, null))).toBeNull();
  });

  test("the highest limit above 80%, of any kind; never the email", () => {
    const b = usageBadge(reading(LOGGED_IN, 0, "Current session: 81% used · resets 8:40pm (UTC)\nCurrent week (Opus): 95% used · resets Dec 2, 9am (UTC)\n"));
    expect(b).toEqual({ text: "Opus week 95%", title: "Opus week 95% used, resets Dec 2, 9am; 5h 81% used, resets 8:40pm" });
    expect(JSON.stringify(b)).not.toContain("@");
  });
});
