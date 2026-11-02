/**
 * Which of its four states a special bonus period is in, and how to say it.
 *
 * Four rather than three: a campaign whose dates are saved but whose window
 * has not opened yet looks identical to a running one unless the screen says
 * otherwise, and an operator who set one up in advance would believe it was
 * already paying.
 *
 * Pure so the wording can be proved without a clock. The caller passes `now`.
 */
import { BANGKOK_UTC_OFFSET_MS, bangkokDayKey } from "@gogocash/contracts";

export type BonusPeriodState = "not_set" | "scheduled" | "running" | "ended";

export interface BonusPeriodStatus {
  state: BonusPeriodState;
  /** The words on the pill. */
  label: string;
  /** Which Badge colour carries it. */
  tone: "light" | "warning" | "success";
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function describeBonusPeriod(input: {
  startsAt: Date | null;
  endsAt: Date | null;
  now: Date;
}): BonusPeriodStatus {
  const { startsAt, endsAt, now } = input;

  // Half a period is no period, which is exactly how the engine reads it.
  if (!startsAt || !endsAt) {
    return { state: "not_set", label: "Not set", tone: "light" };
  }

  if (now.getTime() < startsAt.getTime()) {
    return {
      state: "scheduled",
      label: `Starts in ${countDays(now, startsAt)}`,
      tone: "warning",
    };
  }

  if (now.getTime() > endsAt.getTime()) {
    return {
      state: "ended",
      label: `Ended ${formatBangkokDay(endsAt)}`,
      tone: "light",
    };
  }

  return {
    state: "running",
    label: `Running · ${countDays(now, endsAt)} left`,
    tone: "success",
  };
}

/**
 * Whole days between two moments, never below one.
 *
 * Rounded UP so a campaign closing in four hours reads "1 day left" rather
 * than "0 days left", which reads as already over.
 */
function countDays(from: Date, to: Date): string {
  const days = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / DAY_MS));
  return days === 1 ? "1 day" : `${days} days`;
}

/**
 * A stored `YYYY-MM-DD` as a date in the READER'S OWN timezone.
 *
 * `new Date("2026-09-15")` is parsed as UTC midnight, which renders as the
 * 14th for anyone west of Greenwich — a campaign appearing to start a day
 * early is a support ticket, and a wrong answer about who was eligible.
 */
export function fromDateInput(value: string): Date | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!parts) return null;
  const [, y, m, d] = parts;
  const parsed = new Date(Number(y), Number(m) - 1, Number(d));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** A date as a person reads it: `15 Sep 2026`. */
export function formatDay(value: Date): string {
  return value.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** `YYYY-MM-DD` for a date input, or "" when there is no date. */
export function toDateInput(value: Date | null): string {
  if (!value) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/**
 * The Bangkok calendar day (`YYYY-MM-DD`) of a stored period boundary, or ""
 * when there is none (#5239).
 *
 * A period covers whole Bangkok days, so the API stores a start of 1 Nov as
 * 00:00 Bangkok time, which is 17:00 on 31 Oct in UTC. Read in UTC, or in a
 * timezone west of Bangkok, that start would show a day early; read here it
 * shows the day the operator typed on every machine.
 */
export function bangkokDayOf(value: unknown): string {
  if (typeof value !== "string" && !(value instanceof Date)) return "";
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return bangkokDayKey(ms) ?? "";
}

/** 00:00 Bangkok time on a `YYYY-MM-DD` day, in ms, or null for anything else. */
function bangkokDayStartMs(day: string): number | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  if (!parts) return null;
  const ms =
    Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) -
    BANGKOK_UTC_OFFSET_MS;
  // Refuses a day that does not exist (2026-02-30), which Date.UTC rolls over.
  return bangkokDayKey(ms) === day.trim() ? ms : null;
}

/** The first instant of a typed day, as the API stores a period's start (#5239). */
export function bangkokDayStart(day: string): Date | null {
  const ms = bangkokDayStartMs(day);
  return ms === null ? null : new Date(ms);
}

/** The last instant of a typed day, as the API stores a period's end (#5239). */
export function bangkokDayEnd(day: string): Date | null {
  const ms = bangkokDayStartMs(day);
  return ms === null ? null : new Date(ms + DAY_MS - 1);
}

/** The Bangkok day of an instant as a person reads it, `30 Nov 2026`, on any machine. */
function formatBangkokDay(value: Date): string {
  const day = fromDateInput(bangkokDayOf(value));
  return day ? formatDay(day) : formatDay(value);
}
