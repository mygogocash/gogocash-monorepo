import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screen = fs.readFileSync(
  path.resolve(testDir, "../screens/CustomerSpendScreen.tsx"),
  "utf8",
);
const picker = fs.readFileSync(
  path.resolve(testDir, "../components/SpendDatePicker.tsx"),
  "utf8",
);

function styleBlock(name: string): string {
  const start = screen.indexOf(`    ${name}: {`);
  if (start < 0) throw new Error(`no ${name} style in CustomerSpendScreen`);
  return screen.slice(start, screen.indexOf("\n    },", start));
}

/**
 * Recording a spend on the day it happened (owner call 2026-09-07).
 *
 * The panel always saved on today, so a lunch remembered on Monday was filed
 * as Monday. The date now sits under the money out / money in switch, filled in
 * with today and changeable — and whatever it says is the day the row is saved
 * on, so someone catching up on the weekend files each one where it belongs.
 */
describe("GoGoSpend add panel — the date", () => {
  it("given the panel > then the date sits under the money switch and above the amount", () => {
    const segment = screen.indexOf("<View style={styles.segment}>");
    const date = screen.indexOf("<View style={styles.entryDateRow}>");
    const entry = screen.indexOf("<View style={styles.entryGroup}>");
    expect(segment).toBeGreaterThan(-1);
    expect(date).toBeGreaterThan(segment);
    expect(entry).toBeGreaterThan(date);
  });

  it("given a date the member picked > then the row is saved on it, not on today", () => {
    // The whole point: `today` must not be what reaches the server any more.
    expect(screen).toContain("occurred_on: entryDate");
    expect(screen).not.toContain("occurred_on: slipDate ?? today");
  });

  it("given the picker > then it is our own calendar, not the browser's", () => {
    // The browser's <input type="date"> cannot be styled, differs between
    // Chrome and Safari, and becomes the OS wheel on a phone (owner call
    // 2026-09-07). Ours looks the same everywhere.
    expect(screen).toContain("SpendDatePicker");
    expect(screen).not.toContain("BirthDateField");
  });

  it("given the picker > then it is told the member's own today, so it never offers tomorrow", () => {
    const row = screen.slice(
      screen.indexOf("<View style={styles.entryDateRow}>"),
      screen.indexOf("<View style={styles.entryGroup}>"),
    );
    expect(row).toContain("today={bangkokToday()}");
    expect(row).toContain("value={entryDate}");
  });

  it("given the entry group > then it has the same air above and below it", () => {
    /*
     * It used to carry 6 above and 19 below, which read as the group drifting
     * toward Save. Equal air keeps it a unit — the reason the wrapper exists —
     * without leaning.
     */
    const group = styleBlock("entryGroup");
    const top = /marginTop:\s*([^,\n]+)/.exec(group)?.[1]?.trim();
    const bottom = /marginBottom:\s*([^,\n]+)/.exec(group)?.[1]?.trim();
    expect(top).toBeTruthy();
    expect(bottom).toBe(top);
  });
});

/**
 * Owner call 2026-09-07 (same day, second look): back to design C.
 *
 * The fortnight strip is gone. In its place, the word "Date", a field spelling
 * the chosen day out in full, and the calendar under it — open on arrival, as
 * drawn, folding away once a day is picked.
 */
describe("GoGoSpend date picker — the field and the calendar", () => {
  it("given the picker > then the heading is the word Date, not the month", () => {
    expect(picker).toContain('tc("Date")');
    expect(picker).not.toContain("spendStripMonthLabel");
  });

  it("given the picker > then the fortnight strip is gone", () => {
    expect(picker).not.toContain("spendDayStrip");
    expect(picker).not.toContain("ScrollView");
  });

  it("given the field > then it spells the whole day out beside the calendar mark", () => {
    expect(picker).toContain("spendFullDateLabel(value, locale)");
    expect(picker).toContain("📅");
  });

  it("given the panel opening > then the calendar is already showing", () => {
    expect(picker).toContain("useState(true)");
  });

  it("given a day picked > then the calendar folds away again", () => {
    expect(picker).toMatch(/onChange\(date\);\s*\n\s*setCalendarOpen\(false\);/);
  });

  it("given the calendar head > then the month carries its year", () => {
    expect(picker).toContain("spendCalendarMonthLabel(visibleMonth, locale)");
  });
});
