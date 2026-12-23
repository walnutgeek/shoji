// A claude entry's account (ticket 28): who is logged in, on what plan, until when, and how much
// of the plan's limits is used, read from what two commands print on the box with the entry's env:
// `claude auth status` (JSON; exits 1 when logged out) and `claude -p /usage` (text). Neither
// output is fully documented, so every field is optional and lines that don't match are ignored.
// Then what the + tile dialog shows (`accountLine`) and the tile badge (`usageBadge`). Pure: no hc, DOM
// or Electron (`account-checks.ts` runs the commands, through the runtime adapter).
//
// The email is shown in the + tile dialog only (the user's choice): never log it or send it anywhere else.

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
  /** As the + tile dialog says it: `5h`, `week`, `Opus week`. */
  short: string;
  percent: number;
  /** When it resets, as said, without the time zone in parentheses (`Nov 28, 1pm`); null when unsaid. */
  resets: string | null;
  /** The time zone that was in parentheses (`America/Los_Angeles`); null when unsaid. */
  zone: string | null;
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
    const zone = m[3] ? (/\(([^)]*)\)\s*$/.exec(m[3])?.[1]?.trim() ?? null) || null : null;
    const resets = m[3] ? m[3].replace(/\s*\([^)]*\)\s*$/, "").trim() || null : null;
    limits.push({ label, ...shortOf(label), percent: Number(m[2]), resets, zone });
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

/** A limit above this shows on its tile, and in the + tile dialog even when it isn't a main one. */
export const HIGH_PERCENT = 80;
/** A reading older than this says how old it is. */
export const STALE_MS = 15 * 60_000;

/**
 * The + tile dialog's line for a claude entry: `max_20x · <email> · 3h 17% · week(1d13h) 76%` (the time
 * left until each limit resets, when said), or `logged out`, `account unknown`, `usage unknown`,
 * `checking account…`.
 */
export function accountLine(r: AccountReading | null, now: number): string {
  if (!r) return "checking account…";
  const parts: string[] = [];
  if (!r.auth) parts.push("account unknown");
  else if (!r.auth.loggedIn) parts.push("logged out");
  else {
    if (r.auth.plan) parts.push(r.auth.plan);
    if (r.auth.email) parts.push(r.auth.email);
    if (!r.usage.length) parts.push("usage unknown");
    for (const l of r.usage) {
      if (!l.main && l.percent <= HIGH_PERCENT) continue;
      parts.push(`${limitName(l, r.at, now)} ${l.percent}%`);
    }
  }
  if (now - r.at > STALE_MS) parts.push(`checked ${age(now - r.at)} ago`);
  return parts.join(" · ");
}

/** The tile's badge: the highest limit above 80%, named as in the + tile dialog (`week(1d13h) 86%`), with all such in its title; null when none. No email. */
export function usageBadge(r: AccountReading | null, now: number): { text: string; title: string } | null {
  const high = (r?.auth?.loggedIn ? r.usage : []).filter((l) => l.percent > HIGH_PERCENT).sort((a, b) => b.percent - a.percent);
  if (!r || !high.length) return null;
  const name = (l: UsageLimit) => `${limitName(l, r.at, now)} ${l.percent}%`;
  return { text: name(high[0]!), title: high.map((l) => `${name(l)} used`).join("; ") };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const RESET_DATE = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:\s*,?\s+(.+))?$/;
const RESET_TIME = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i;

/**
 * A limit as the + tile dialog names it, with the time left until it resets: the session as whole hours
 * left (`3h`; 29 minutes is `0h`), a week as `week(1d13h)`. Without a reset it can read, as
 * `5h`/`week`.
 */
function limitName(l: UsageLimit, at: number, now: number): string {
  const when = l.resets ? resetsAt(l.resets, l.zone, at) : null;
  if (when === null) return l.short;
  const hours = Math.round(Math.max(0, when - now) / 3_600_000);
  if (l.short === "5h") return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${l.short}(${days ? `${days}d` : ""}${hours % 24}h)`;
}

/**
 * When a limit resets (ms), from how claude says it: `Nov 28, 1pm`, `Dec 1` (midnight) or `8:40pm`
 * (the next one after the reading), as a wall time in `zone` (else this machine's). A date comes
 * without a year: the one nearest the reading. Null for anything else.
 */
function resetsAt(when: string, zone: string | null, at: number): number | null {
  const z = zone && validZone(zone) ? zone : null;
  const today = wallOf(at, z);
  const date = RESET_DATE.exec(when);
  const month = date ? MONTHS.indexOf(date[1]!.toLowerCase()) : -1;
  const time = clock(date ? (date[3] ?? null) : when);
  if (!time || (date && month < 0)) return null;
  if (!date) {
    const t = epochOf(today.y, today.mo, today.d, time.h, time.mi, z);
    return t > at ? t : epochOf(today.y, today.mo, today.d + 1, time.h, time.mi, z);
  }
  return [today.y - 1, today.y, today.y + 1].map((y) => epochOf(y, month, Number(date[2]), time.h, time.mi, z)).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0]!;
}

/** `1pm`, `8:40pm`, `13:00` as hours and minutes; null (no time) as midnight; null for anything else. */
function clock(s: string | null): { h: number; mi: number } | null {
  if (s === null) return { h: 0, mi: 0 };
  const m = RESET_TIME.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]) % (m[3] ? 12 : 24) + (m[3]?.toLowerCase() === "pm" ? 12 : 0);
  const mi = Number(m[2] ?? 0);
  return h < 24 && mi < 60 ? { h, mi } : null;
}

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The wall clock at `t` in `zone` (null: this machine's), month from 0. */
function wallOf(t: number, zone: string | null): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  if (!zone) {
    const d = new Date(t);
    return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
  }
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, mo: p.month! - 1, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** A wall time in `zone` (null: this machine's) as ms since the epoch; days past the month's end roll over. */
function epochOf(y: number, mo: number, d: number, h: number, mi: number, zone: string | null): number {
  if (!zone) return new Date(y, mo, d, h, mi).getTime();
  const guess = Date.UTC(y, mo, d, h, mi);
  const offset = (t: number) => {
    const w = wallOf(t, zone);
    return Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000;
  };
  const t = guess - offset(guess);
  return guess - offset(t);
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
