import type { PrismaClient } from "@ovozai/database";

/**
 * Organization timezone + calendar helpers (pure, unit-tested in
 * `org-timezone.spec.ts`). There is no per-org timezone column: the business's
 * timezone lives in each agent's booking policy (`agent.config.booking.timezone`,
 * see `appointments/availability.ts`). An org's timezone is the first valid one
 * among its agents (oldest first), else Asia/Tashkent.
 */
export const DEFAULT_ORG_TIMEZONE = "Asia/Tashkent";

const DAY_MS = 86_400_000;

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** First valid `booking.timezone` among agent configs (in the given order), else the default. */
export function pickOrgTimezone(agentConfigs: readonly unknown[]): string {
  for (const config of agentConfigs) {
    if (typeof config !== "object" || config === null) continue;
    const booking = (config as Record<string, unknown>).booking;
    if (typeof booking !== "object" || booking === null) continue;
    const tz = (booking as Record<string, unknown>).timezone;
    if (isValidTimezone(tz)) return tz;
  }
  return DEFAULT_ORG_TIMEZONE;
}

/** Resolve an org's timezone from its agents (base client; explicit org). */
export async function resolveOrgTimezone(
  prisma: PrismaClient,
  organizationId: string,
): Promise<string> {
  const agents = await prisma.agent.findMany({
    where: { organizationId, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: { config: true },
    take: 25,
  });
  return pickOrgTimezone(agents.map((a) => a.config));
}

export interface ZonedParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Wall-clock parts of an instant in `timezone`. */
export function zonedParts(date: Date, timezone: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

/** Offset (ms) of `timezone` from UTC at the given instant (Tashkent → +5h). */
function offsetMs(date: Date, timezone: string): number {
  const p = zonedParts(date, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant of local midnight on `year-month-day` in `timezone` (DST-safe). */
export function zonedMidnight(year: number, month: number, day: number, timezone: string): Date {
  const guess = Date.UTC(year, month - 1, day);
  let instant = guess - offsetMs(new Date(guess), timezone);
  // Re-check at the candidate: crosses a DST change between guess and result.
  instant = guess - offsetMs(new Date(instant), timezone);
  return new Date(instant);
}

/** Org-local calendar date (`YYYY-MM-DD`) of an instant. */
export function localDateKey(date: Date, timezone: string): string {
  const p = zonedParts(date, timezone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Pure calendar arithmetic on a `YYYY-MM-DD` key. */
export function addDaysToKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return t.toISOString().slice(0, 10);
}

/** Local midnight (as a UTC instant) of a `YYYY-MM-DD` key in `timezone`. */
export function keyToInstant(key: string, timezone: string): Date {
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  return zonedMidnight(y, m, d, timezone);
}

/** The org-local calendar month containing `now`: [1st 00:00, next 1st 00:00). */
export function monthWindow(now: Date, timezone: string): { start: Date; end: Date } {
  const p = zonedParts(now, timezone);
  const start = zonedMidnight(p.year, p.month, 1, timezone);
  const nextYear = p.month === 12 ? p.year + 1 : p.year;
  const nextMonth = p.month === 12 ? 1 : p.month + 1;
  const end = zonedMidnight(nextYear, nextMonth, 1, timezone);
  return { start, end };
}

/** UTC `YYYY-MM` period keys (as stamped on UsageRecord) overlapping [start, end). */
export function utcPeriodKeysBetween(start: Date, end: Date): string[] {
  const keys: string[] = [];
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth();
  const last = new Date(end.getTime() - 1);
  const ly = last.getUTCFullYear();
  const lm = last.getUTCMonth();
  while (y < ly || (y === ly && m <= lm)) {
    keys.push(`${y}-${String(m + 1).padStart(2, "0")}`);
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  return keys;
}
