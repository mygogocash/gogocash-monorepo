import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
/*
 * The screen's markup and its stylesheet now live in two files — the styles
 * moved to `spend/spendStyles.ts` when the 2,549-line screen was split. These
 * assertions are about the spend screen as a whole, so they read both. Nothing
 * about what they assert changed; only where the source sits.
 */
const screen = [
  fs.readFileSync(
    path.resolve(testDir, "../screens/CustomerSpendScreen.tsx"),
    "utf8",
  ),
  fs.readFileSync(path.resolve(testDir, "../spend/spendStyles.ts"), "utf8"),
].join("\n");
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
    // Its own symbols, not "no ScrollView" — the month list scrolls too.
    expect(picker).not.toContain("spendDayStrip");
    expect(picker).not.toContain("dayCard");
    expect(picker).not.toContain("stripRow");
  });

  it("given the field > then it spells the whole day out beside the calendar mark", () => {
    expect(picker).toContain("spendFullDateLabel(value, locale)");
    /*
     * The mark was the calendar emoji until 2026-09-11, when the simulator
     * showed what Apple actually draws for it: a page torn off at JUL 17,
     * contradicting the date spelled out beside it. Now the app's own icon —
     * see `spend-uiux-round`, which pins that it stays an icon.
     */
    expect(picker).toContain("<CalendarDays");
  });

  it("given the panel opening > then the calendar is folded away", () => {
    /*
     * Owner call 2026-09-07, after seeing it open on the preview: the panel
     * arrived with Save below the fold, and almost every record is for today,
     * which is already filled in. The calendar is now one tap away instead of
     * in the way.
     */
    expect(picker).toContain("useState(false)");
    expect(picker).not.toContain("useState(true)");
  });

  it("given a day picked > then the calendar folds away again", () => {
    expect(picker).toMatch(/onChange\(date\);\s*\n\s*setCalendarOpen\(false\);/);
  });

  it("given the calendar head > then the month carries its year", () => {
    expect(picker).toContain("spendCalendarMonthLabel(visibleMonth, locale)");
  });
});

/*
 * Owner call 2026-09-07, third look — "too many space with tiny text", and make
 * it float. Design B of three.
 *
 * The grid told every day to be a perfect square: seven across the panel makes
 * each 42pt wide, so `aspectRatio: 1` made it 42pt tall. Nobody chose that
 * height — it fell out of the width — and the 11.5px number inside filled 27%
 * of its box. B gives the cell the app's own 44pt finger target and the app's
 * own text size, and lifts the whole calendar out of the panel into a sheet.
 */
describe("GoGoSpend calendar — the card, floating under the date", () => {
  it("given the calendar > then it floats over the screen, not inside the panel", () => {
    expect(picker).toContain("<Modal");
    expect(picker).toContain("styles.scrim");
  });

  it("given the sheet > then tapping outside it closes the calendar", () => {
    expect(picker).toMatch(/styles\.scrim[\s\S]{0,200}?onPress=\{closeCalendar\}|onPress=\{closeCalendar\}[\s\S]{0,200}?styles\.scrim/);
  });

  it("given a day cell > then it is a finger target, not a square that fell out of the width", () => {
    const cell = styleBlock2("calCell");
    expect(cell).toContain("height: CONTROL_HEIGHT");
    expect(cell).not.toContain("aspectRatio");
  });

  it("given a day number > then it is the app's own text size, not a shrunken one", () => {
    expect(styleBlock2("calCellText")).toContain("fontSize: typography.body");
  });

  it("given the weekday letters > then they use the caption token, not 9.5", () => {
    const head = styleBlock2("weekHeadCell");
    expect(head).toContain("fontSize: typography.caption");
    expect(head).not.toContain("9.5");
  });

  it("given the month name > then it opens a list of months", () => {
    expect(picker).toContain('tc("Choose a month")');
  });

  it("given a day picked > then nothing else is left to press", () => {
    // Two taps, so the footer went with the redesign.
    expect(picker).not.toContain("Back to today");
  });
});

/*
 * Owner call 2026-09-07, fourth look — design A of three.
 *
 * The bottom sheet was the wrong object: full width, square bottom corners,
 * welded to the screen edge, with a grab handle. The owner asked for the CARD
 * they already had — rounded all round, inset — simply lifted off the page.
 *
 * It is anchored under the date field so the two read as one control, and the
 * field stays visible above it, so whoever just tapped a day can check the
 * answer without closing anything. Nothing dims: design A of the three drawn.
 */
describe("GoGoSpend calendar — attached to the field it belongs to", () => {
  it("given the calendar > then it is a card, not a bottom sheet", () => {
    const card = styleBlock2("card");
    expect(card).toContain("borderRadius: radii.lg");
    // A sheet's tells: square bottom corners, full bleed, a grab handle.
    expect(card).not.toContain("borderTopLeftRadius");
    expect(picker).not.toContain("grabber");
  });

  it("given the card > then it is placed from the field's own position", () => {
    // Measured rather than guessed, so it lands under the field on any screen.
    expect(picker).toContain("measureInWindow");
    expect(picker).toContain("anchor");
  });

  it("given design A > then nothing behind it is dimmed", () => {
    expect(styleBlock2("scrim")).toContain("backgroundColor: \"transparent\"");
  });

  it("given the calendar is open > then the field shows it is the one that opened it", () => {
    expect(picker).toContain("calendarOpen && styles.fieldOn");
    expect(styleBlock2("fieldOn")).toContain("colors.primary");
  });

  it("given the card > then it carries the same edge as the open field", () => {
    // What makes the two read as one object rather than two that overlap.
    expect(styleBlock2("card")).toContain("colors.primary");
  });

  it("given a field near the bottom of the screen > then the card flips above it", () => {
    expect(picker).toContain("flipAbove");
  });
});

function styleBlock2(name: string): string {
  const match = picker.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`no ${name} style in SpendDatePicker`);
  return match[2];
}
