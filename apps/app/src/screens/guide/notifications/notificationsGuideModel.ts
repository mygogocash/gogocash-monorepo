import type { NotificationActivityCategory } from "@gogocash/contracts";

/** Bangkok is UTC+07 all year (no daylight saving). Days are the member's days, not the server's. */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function bangkokDayNumber(ms: number): number {
  return Math.floor((ms + BANGKOK_OFFSET_MS) / DAY_MS);
}

/** "14:05" in Bangkok time. */
export function notificationTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const local = new Date(ms + BANGKOK_OFFSET_MS);
  return `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
}

/** Which day heading a row sits under: today, yesterday, or its date (as the page writes dates). */
export type NotificationDay = { key: string; kind: "today" | "yesterday" | "date"; ms: number };

export function notificationDay(iso: string, nowMs: number): NotificationDay {
  const ms = Date.parse(iso);
  const day = bangkokDayNumber(Number.isFinite(ms) ? ms : nowMs);
  const today = bangkokDayNumber(nowMs);
  return { key: String(day), kind: day === today ? "today" : day === today - 1 ? "yesterday" : "date", ms: day * DAY_MS };
}

/**
 * Rows grouped under their day, newest day first, keeping the feed's own
 * order inside a day (both feeds arrive newest first).
 */
export function groupByDay<T>(items: readonly T[], at: (item: T) => string, nowMs: number): Array<{ day: NotificationDay; items: T[] }> {
  const groups = new Map<string, { day: NotificationDay; items: T[] }>();
  for (const item of items) {
    const day = notificationDay(at(item), nowMs);
    const group = groups.get(day.key) ?? { day, items: [] };
    group.items.push(item);
    groups.set(day.key, group);
  }
  return [...groups.values()].sort((a, b) => b.day.ms - a.day.ms);
}

/** The disc a row wears: money, rewards or security (Activity), or news (Updates). */
export type NotificationTone = NotificationActivityCategory | "news";

/** Only same-app paths open from a row; anything else stays put. */
export function openablePath(path: string | null | undefined): string | null {
  return typeof path === "string" && /^\/(?!\/)/.test(path) ? path : null;
}
