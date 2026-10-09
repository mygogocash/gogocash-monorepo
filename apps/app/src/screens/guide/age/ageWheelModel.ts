import { parseDmyDate } from "@mobile/lib/birthdate";
import {
  walletLocale,
  walletMonthLong,
} from "@mobile/screens/guide/wallet/walletGuideModel";

/**
 * The age check's day / month / year wheel (owner picked B, 2026-10-09).
 * The pick travels as today's DD-MM-YYYY string, so isOver20 and the save
 * in CustomerAgeVerificationScreen stay exactly as they are. Month is 0-based.
 */
export type BirthParts = { day: number; month: number; year: number };

/** Where the wheel opens when nothing is picked: today's date box opens on 1 Jan 2000 too. */
export const AGE_WHEEL_START: BirthParts = { day: 1, month: 0, year: 2000 };

const YEARS_BACK = 100;

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

export function partsToDmy({ day, month, year }: BirthParts): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(day)}-${two(month + 1)}-${year}`;
}

export function partsFromDmy(dmy: string): BirthParts | null {
  const date = parseDmyDate(dmy);
  return date
    ? { day: date.getUTCDate(), month: date.getUTCMonth(), year: date.getUTCFullYear() }
    : null;
}

/** One wheel moved; the day drops to the month's last day when it no longer exists (31 Jan → Feb). */
export function wheelPick(current: BirthParts, change: Partial<BirthParts>): BirthParts {
  const next = { ...current, ...change };
  return { ...next, day: Math.min(next.day, daysInMonth(next.year, next.month)) };
}

/** The last 100 years up to this one, oldest first (the wheel reads top to bottom). */
export function wheelYears(now: Date): number[] {
  const last = now.getFullYear();
  return Array.from({ length: YEARS_BACK + 1 }, (_, index) => last - YEARS_BACK + index);
}

/** Thai reads the Buddhist year (2538); the stored date keeps the Western one. */
export function yearLabel(year: number, locale: string): string {
  return String(walletLocale(locale) === "th" ? year + 543 : year);
}

export function monthLabel(month: number, locale: string): string {
  return walletMonthLong(month, walletLocale(locale));
}

/** "18 กุมภาพันธ์ 2538" / "18 February 1995"; "" when nothing is picked. */
export function birthDateLabel(dmy: string, locale: string): string {
  const parts = partsFromDmy(dmy);
  if (!parts) return "";
  return `${parts.day} ${monthLabel(parts.month, locale)} ${yearLabel(parts.year, locale)}`;
}
