// A claude entry's account (ticket 28): who is logged in, on what plan, until when, and how much
// of the plan's limits is used, read from what two commands print on the box with the entry's env:
// `claude auth status` (JSON; exits 1 when logged out) and `claude -p /usage` (text). Neither
// output is fully documented, so every field is optional and lines that don't match are ignored.
// Then what the picker shows (`accountLine`) and the tile badge (`usageBadge`). Pure: no hc, DOM
// or Electron (`account-checks.ts` runs the commands, through the runtime adapter).
//
// The email is shown in the picker only (the user's choice): never log it or send it anywhere else.

export interface ClaudeAuth {
  loggedIn: boolean;
  email: string | null;
  /** `planTier` (`max_20x`), else `subscriptionType` (`pro`). */
  plan: string | null;
  /** When the login ends (ms since the epoch). */
  loginEndsAt: number | null;
}

/** One of the plan's limits, from a line like `Current week (all models): 76% used · resets Nov 28, 1pm (…)`. */
export interface UsageLimit {
  /** As claude says it: `Current session`. */
  label: string;
  /** As the picker says it: `5h`, `week`, `Opus week`. */
  short: string;
  percent: number;
  /** When it resets, as said, without the time zone in parentheses (`Nov 28, 1pm`); null when unsaid. */
  resets: string | null;
  /** The session or the all-models week: always shown. Others (per model) only when high. */
  main: boolean;
}

/** One check of an entry: when, and what was read (auth null: unknown; usage empty: none read). */
export interface AccountReading {
  at: number;
  auth: ClaudeAuth | null;
  usage: UsageLimit[];
}

/** What a command printed, as far as reading it goes. */
export interface Printed {
  code: number | null;
  stdout: string;
}

const LOGGED_OUT: ClaudeAuth = { loggedIn: false, email: null, plan: null, loginEndsAt: null };

/**
 * `claude auth status`'s output. JSON (found amid any rc output) with a boolean `loggedIn` says
 * so; exit 1 otherwise means logged out (as it does with `loggedIn: false`). Anything else
 * (garbage, no claude, a timeout): null, unknown.
 */
export function parseAuthStatus(stdout: string, code: number | null): ClaudeAuth | null {
  const v = jsonObject(stdout);
  const loggedIn = typeof v?.loggedIn === "boolean" ? v.loggedIn : code === 1 ? false : null;
  if (loggedIn === null) return null;
  if (!loggedIn || !v) return { ...LOGGED_OUT };
  const str = (x: unknown) => (typeof x === "string" && x ? x : null);
  return { loggedIn: true, email: str(v.email), plan: str(v.planTier) ?? str(v.subscriptionType), loginEndsAt: instant(v.loginExpiresAt) };
}

const LIMIT = /^\s*([A-Za-z][^:]*?)\s*:\s*(\d+(?:\.\d+)?)\s*%\s*used\b(?:\s*[·•|,-]\s*resets\s+(.+?))?\s*$/i;

/** `claude -p /usage`'s limit lines, in order; every other line is ignored. Empty: none read. */
export function parseUsage(text: string): UsageLimit[] {
  const limits: UsageLimit[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = LIMIT.exec(line);
    if (!m) continue;
    const label = m[1]!;
    const resets = m[3] ? m[3].replace(/\s*\([^)]*\)\s*$/, "").trim() || null : null;
    limits.push({ label, ...shortOf(label), percent: Number(m[2]), resets });
  }
  return limits;
}

function shortOf(label: string): { short: string; main: boolean } {
  const l = label.replace(/^current\s+/i, "");
  if (/^session$/i.test(l)) return { short: "5h", main: true };
  const week = /^week(?:\s*\((.*)\))?$/i.exec(l);
  if (week) {
    const of = (week[1] ?? "").replace(/\s+only$/i, "").trim();
    return !of || /^all models$/i.test(of) ? { short: "week", main: true } : { short: `${of} week`, main: false };
  }
  return { short: l, main: false };
}

/** A check's reading from what its two commands printed (`usage` null: not asked, as when logged out). */
export function readingOf(at: number, auth: Printed, usage: Printed | null): AccountReading {
  return { at, auth: parseAuthStatus(auth.stdout, auth.code), usage: usage ? parseUsage(usage.stdout) : [] };
}

/** A limit above this shows on its tile, and in the picker even when it isn't a main one. */
export const HIGH_PERCENT = 80;
/** A limit at or above this shows when it resets. */
const RESETS_PERCENT = 50;
/** A reading older than this says how old it is. */
export const STALE_MS = 15 * 60_000;

/**
 * The picker's line for a claude entry: `max_20x · <email> · login ends 25 Dec · 5h 17% · week 76%
 * (resets Sat 1pm)`, or `logged out`, `account unknown`, `usage unknown`, `checking account…`.
 */
export function accountLine(r: AccountReading | null, now: number): string {
  if (!r) return "checking account…";
  const parts: string[] = [];
  if (!r.auth) parts.push("account unknown");
  else if (!r.auth.loggedIn) parts.push("logged out");
  else {
    if (r.auth.plan) parts.push(r.auth.plan);
    if (r.auth.email) parts.push(r.auth.email);
    if (r.auth.loginEndsAt !== null) parts.push(`login ${r.auth.loginEndsAt < now ? "ended" : "ends"} ${dayMonth(new Date(r.auth.loginEndsAt))}`);
    if (!r.usage.length) parts.push("usage unknown");
    for (const l of r.usage) {
      if (!l.main && l.percent <= HIGH_PERCENT) continue;
      parts.push(`${l.short} ${l.percent}%${l.resets && l.percent >= RESETS_PERCENT ? ` (resets ${resetsShort(l.resets, now)})` : ""}`);
    }
  }
  if (now - r.at > STALE_MS) parts.push(`checked ${age(now - r.at)} ago`);
  return parts.join(" · ");
}

/** The tile's badge: the highest limit above 80% (`week 86%`), with all such in its title; null when none. No email. */
export function usageBadge(r: AccountReading | null): { text: string; title: string } | null {
  const high = (r?.auth?.loggedIn ? r.usage : []).filter((l) => l.percent > HIGH_PERCENT).sort((a, b) => b.percent - a.percent);
  if (!high.length) return null;
  return { text: `${high[0]!.short} ${high[0]!.percent}%`, title: high.map((l) => `${l.short} ${l.percent}% used${l.resets ? `, resets ${l.resets}` : ""}`).join("; ") };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RESET_DATE = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:\s*,?\s+(.+))?$/;

/** `Nov 28, 1pm` as `Sat 1pm` within the coming week, else `28 Nov 1pm`; any other form as said. */
function resetsShort(when: string, now: number): string {
  const m = RESET_DATE.exec(when);
  const month = m ? MONTHS.findIndex((x) => x.toLowerCase() === m[1]!.toLowerCase()) : -1;
  if (!m || month < 0) return when;
  const day = Number(m[2]);
  const today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  // The year that puts it nearest to now (it's said without one).
  const date = [-1, 0, 1].map((dy) => new Date(today.getFullYear() + dy, month, day)).sort((a, b) => Math.abs(a.getTime() - start) - Math.abs(b.getTime() - start))[0]!;
  const time = m[3] ? ` ${m[3]}` : "";
  const ahead = (date.getTime() - start) / 86_400_000;
  return ahead >= 0 && ahead < 7 ? `${DAYS[date.getDay()]}${time}` : `${dayMonth(date)}${time}`;
}

function dayMonth(d: Date): string {
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

function age(ms: number): string {
  const min = Math.round(ms / 60_000);
  return min < 120 ? `${min} min` : `${Math.round(min / 60)} h`;
}

/** An ISO date, or epoch seconds or ms; null for anything else. */
function instant(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string" && v) {
    const t = /^\d+$/.test(v) ? instant(Number(v)) : Date.parse(v);
    return t !== null && Number.isFinite(t) ? t : null;
  }
  return null;
}

/** The JSON object in `text`, from its first `{` to its last `}` (rc output may come before or after); null when none. */
function jsonObject(text: string): Record<string, unknown> | null {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to < from) return null;
  try {
    const v: unknown = JSON.parse(text.slice(from, to + 1));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
