import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { SPEND_BANKS } from "@mobile/spend/spendFrontPage";

import { jsxElementWhere } from "../test-support/jsxSource";

/*
 * Owner's GoGoSpend pass, 2026-09-11. Five separate complaints from one walk
 * through the pages, pinned together because each is a single decision that a
 * later tidy-up would quietly undo:
 *
 * 1 · the slip camera could only reach the file browser, never the camera roll
 * 2 · "View all" was a 15px link under a card full of numbers
 * 3 · the records page could read spending but not record any
 * 4 · the add panel said "Money out" where it means "Expense"
 * 5 · the bank row was five white squares with small coloured lettering
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const FRONT = "src/screens/CustomerSpendScreen.tsx";
const ALL = "src/screens/CustomerSpendAllScreen.tsx";
const IMPORT = "src/screens/CustomerSpendImportScreen.tsx";
const PICKER = "src/spend/pickSpendImportFile.ts";
const DATE_PICKER = "src/components/SpendDatePicker.tsx";

describe("GoGoSpend slip photo — three sources, not just the file browser", () => {
  const picker = read(PICKER);
  const front = read(FRONT);

  it("offers the camera roll and the camera itself", () => {
    expect(picker).toContain("export async function pickSpendSlipFromPhotos");
    expect(picker).toContain("export async function takeSpendSlipPhoto");
    expect(picker).toContain("launchImageLibraryAsync");
    expect(picker).toContain("launchCameraAsync");
  });

  it("loads the native module on demand so older binaries still read slips", () => {
    /*
     * `expo-image-picker` is native: this JS ships over the air, the module
     * does not. A static import would make the whole screen fail to load on a
     * binary built before the dependency landed.
     */
    expect(picker).toContain('await import("expo-image-picker")');
    expect(picker).not.toMatch(/^import .* from "expo-image-picker"/m);
    // The fallback is the file browser, not a dead end.
    const fallback = picker.slice(picker.indexOf("fromImagePicker"));
    expect(fallback).toContain("return pick([...SPEND_SLIP_MIME]");
  });

  it("asks before it reads, and recovers via Open Settings when denied (#2651)", () => {
    expect(picker).toContain("requestMediaLibraryPermissionsAsync");
    expect(picker).toContain("requestCameraPermissionsAsync");
    expect(picker).toContain('reason: "denied"');
    // Old inline-only deny hint is gone — denied recovery uses T7 media copy +
    // Open Settings (see Spend screen + spendMediaPermissionCopy).
    expect(front).not.toContain('tc("Allow photo access to pick a slip.")');
    expect(front).toContain("spendMediaPermissionCopy.deniedBody");
    expect(front).toContain("openAppSettings()");
    expect(front).toContain("SpendMediaPermissionPrimer");
  });

  it("puts photos first in the menu the camera button opens", () => {
    // Read inside the menu itself (#2666): an empty slice used to pass here.
    const menu = jsxElementWhere(front, "View", (head) =>
      /\bstyles\.slipMenu\b/.test(head),
    );
    expect(menu).toContain("onReadSlip(source)");
    const photos = menu.indexOf('["photos", "Choose from photos"]');
    expect(photos).toBeGreaterThanOrEqual(0);
    expect(photos).toBeLessThan(menu.indexOf('["camera", "Take a photo"]'));
    expect(photos).toBeLessThan(menu.indexOf('["files", "Browse files"]'));
  });
});

describe("GoGoSpend summary card — the whole body is View all", () => {
  const front = read(FRONT);
  /*
   * The card body, found by its opening tag and closed on its matching
   * `</Pressable>` (#2666). This used to be an `indexOf` slice between the
   * literal `style={styles.summaryBody}` and `style={styles.viewAll}` texts,
   * which kept both controls from taking a pressed state: the pressed form
   * moved the text, the slice came back empty, and the `not.toContain` below
   * went green over nothing. Read per test, so a lost anchor fails these
   * tests by name rather than the whole file at collection.
   */
  const summaryBody = () =>
    jsxElementWhere(front, "Pressable", (head) =>
      /\bstyles\.summaryBody\b/.test(head),
    );

  it("wraps the frames, the chart and the list in one navigating Pressable", () => {
    const body = summaryBody();
    expect(body).toContain("styles.framesRow");
    expect(body).toContain("sliceGroups.map");
  });

  it("leaves the month dropdown and the direction filters outside it", () => {
    /*
     * On web a Pressable renders a <button>, and a button inside a button is
     * invalid markup whose handlers both fire — picking "Money in" would also
     * navigate to the records page.
     */
    const body = summaryBody();
    for (const control of [
      "styles.monthDropdown",
      "setSummaryFilter",
      "styles.segmentButton",
    ]) {
      // On the screen, so not finding it in the body means something.
      expect(front).toContain(control);
      expect(body).not.toContain(control);
    }
    // The rule itself: no control of any kind inside this one.
    expect(body).not.toMatch(/<(Animated)?Pressable\b/);
  });

  it("keeps the View all line as the thing that says so", () => {
    expect(front).toContain('tc("View all")');
  });
});

describe("GoGoSpend records page — add one from here", () => {
  const all = read(ALL);

  it("saves a new expense on this page instead of sending the member away", () => {
    expect(all).toContain("addSpendTx");
    expect(all).toContain('type: "expense"');
    expect(all).toContain("occurred_on: bangkokToday()");
    expect(all).toContain('tc("Add expense")');
    // The old empty state pointed at another screen; the CTA is here now.
    expect(all).not.toContain("Add something on the GoGoSpend page");
  });

  it("offers the member's own categories before our starters", () => {
    expect(all).toContain("STARTER_EXPENSE_CATEGORIES");
    const block = all.slice(all.indexOf("const addCategories"));
    expect(block.slice(0, 500)).toContain('row.type !== "income"');
  });

  it("refreshes the list after a save, so the new row is visible", () => {
    const handler = all.slice(
      all.indexOf("const onAdd"),
      all.indexOf("/*\n   * The conversion id"),
    );
    expect(handler).toContain("await refresh()");
    expect(handler).toContain("trackSpendTxAdded");
  });
});

describe("GoGoSpend add panel — Expense and Income", () => {
  const front = read(FRONT);

  it("names what is being recorded on the panel's own switch", () => {
    const panel = jsxElementWhere(front, "View", (head) =>
      /\bstyles\.segment\b/.test(head),
    );
    expect(panel).toContain('tc("Expense")');
    expect(panel).toContain('tc("Income")');
    expect(panel).not.toContain('tc("Money out")');
    expect(panel).not.toContain('tc("Money in")');
  });

  it("names the summary filters the same way as the panel", () => {
    /*
     * REVERSED on the owner's call 2026-09-11. #2628 renamed the panel's switch
     * and deliberately left these alone, on the reasoning that they answer a
     * different question — "what am I recording" versus "which way did the
     * month's money move". The owner asked for one vocabulary across the whole
     * surface instead: a member reading "Expense" on the switch and "Money out"
     * on the filter has to work out that they mean the same thing.
     *
     * Both wordings were already translated, so nothing was orphaned by the
     * rename — `Income` and `Expense` resolve through spendCtaIncome and
     * spendCtaExpense, which have shipped since #2628.
     */
    expect(front).toContain('tc("Expense")');
    expect(front).toContain('tc("Income")');
    expect(front).not.toContain('tc("Money out")');
    expect(front).not.toContain('tc("Money in")');
  });

  it.each(["th", "vi"] as const)(
    "given locale %s > then the new CTA is translated",
    (locale) => {
      for (const english of ["Expense", "Income"]) {
        expect(translateCopy(english, locale)).not.toBe(english);
      }
    },
  );
});

describe("GoGoSpend amount field — the digits are not clipped", () => {
  // The #2630 line-box pin reads the stylesheet, which moved to
  // `spend/spendStyles.ts` when the screen was split.
  const front = [read(FRONT), read("src/spend/spendStyles.ts")].join("\n");

  /*
   * Seen on the iPhone 17 Pro simulator 2026-09-11: at `headline + 8` with no
   * line box of its own, the field clipped the TOP of its own digits — the
   * grey placeholder nought came out as a bare "u". Only a device shows this;
   * happy-dom lays text out with no font metrics at all, so no mounted test
   * can catch a regression here. Hence a style pin.
   */
  it("gives the amount input a line box that clears its type", () => {
    const style = front.slice(
      front.indexOf("    amountInput: {"),
      front.indexOf("slipMenu: {"),
    );
    expect(style).toContain("lineHeight: CONTROL_HEIGHT + AMOUNT_TYPE_LIFT");
    expect(style).toContain("paddingVertical: 0");
    // The line box has to be at least as tall as the glyphs in it.
    expect(style).toContain("fontSize: typography.headline + AMOUNT_TYPE_LIFT");
  });
});

describe("GoGoSpend date field — an icon, not an emoji", () => {
  const datePicker = read(DATE_PICKER);

  /*
   * Seen on the simulator 2026-09-11: the field used 📅, which Apple draws as
   * a page torn off at JUL 17. Next to "11 September 2026" that is a second,
   * contradicting date — it read as a rendering fault, not a button.
   */
  it("draws the calendar with the app's icon set", () => {
    expect(datePicker).toContain('from "@mobile/theme/icons"');
    expect(datePicker).toContain("<CalendarDays");
    expect(datePicker).not.toContain("📅");
  });
});

describe("GoGoSpend bank row — the bank's own colour", () => {
  const importScreen = read(IMPORT);

  it("fills the tile with the hue and puts the mark on it in white", () => {
    expect(importScreen).toContain("backgroundColor: bank.hue");
    const slot = importScreen.slice(
      importScreen.indexOf("bankSlot: {"),
      importScreen.indexOf("bankName: {"),
    );
    expect(slot).not.toContain('backgroundColor: "#FFFFFF"');
    expect(slot).toContain('color: "#FFFFFF"');
  });

  it("keeps every mark readable on its own tile", () => {
    // White-on-hue needs the same 4.5:1 the old hue-on-white needed.
    for (const bank of SPEND_BANKS) {
      const [r, g, b] = [1, 3, 5].map((at) => {
        const channel = parseInt(bank.hue.slice(at, at + 2), 16) / 255;
        return channel <= 0.03928
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expect(1.05 / (luminance + 0.05), bank.name).toBeGreaterThanOrEqual(4.5);
    }
  });
});
