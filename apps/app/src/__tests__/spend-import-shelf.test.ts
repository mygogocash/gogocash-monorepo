import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { translateCopy } from "@mobile/i18n/messages";
import {
  SPEND_IMPORT_APPS,
  SPEND_IMPORT_FINAL_STEP,
  SPEND_IMPORT_HERE_LABEL,
  SPEND_SHELF_SLOTS,
  spendImportShelf,
} from "@mobile/spend/spendImportApps";

/**
 * The shelf shows what can move across. It is a fixed eight slots wide, so a
 * growing app list can never push it into a second row or a sideways scroll —
 * the eighth slot turns into a counter instead (owner rule, 2026-08-30).
 */
describe("spendImportShelf", () => {
  const apps = (count: number) =>
    Array.from({ length: count }, (_, at) => ({
      id: `app-${at}`,
      code: "APP",
      name: `App ${at}`,
      hue: "#123456",
      whereLabel: `In App ${at}`,
      theirSteps: [] as readonly string[],
      note: null,
    }));

  it("given fewer apps than slots > then every app is on the shelf", () => {
    const shelf = spendImportShelf(apps(3));
    expect(shelf.shown).toHaveLength(3);
    expect(shelf.hiddenCount).toBe(0);
  });

  it("given exactly eight apps > then all eight show and nothing is counted", () => {
    const shelf = spendImportShelf(apps(SPEND_SHELF_SLOTS));
    expect(shelf.shown).toHaveLength(SPEND_SHELF_SLOTS);
    expect(shelf.hiddenCount).toBe(0);
  });

  it("given nine apps > then seven show and the counter reads two", () => {
    // The eighth slot IS the counter, so it costs a logo: 9 apps means 7 shown
    // and 2 counted, never 8 shown and 1 counted.
    const shelf = spendImportShelf(apps(9));
    expect(shelf.shown).toHaveLength(SPEND_SHELF_SLOTS - 1);
    expect(shelf.hiddenCount).toBe(2);
  });

  it("given twelve apps > then seven show and the counter reads five", () => {
    const shelf = spendImportShelf(apps(12));
    expect(shelf.shown.map((app) => app.name)).toEqual([
      "App 0",
      "App 1",
      "App 2",
      "App 3",
      "App 4",
      "App 5",
      "App 6",
    ]);
    expect(shelf.hiddenCount).toBe(5);
  });

  it("given any list > then shown plus hidden is the whole list", () => {
    for (const count of [0, 1, 7, 8, 9, 20, 100]) {
      const shelf = spendImportShelf(apps(count));
      expect(shelf.shown.length + shelf.hiddenCount).toBe(count);
    }
  });

  it("given the shelf is full > then it never exceeds its slots", () => {
    for (const count of [8, 9, 40]) {
      const shelf = spendImportShelf(apps(count));
      const drawn = shelf.shown.length + (shelf.hiddenCount > 0 ? 1 : 0);
      expect(drawn).toBeLessThanOrEqual(SPEND_SHELF_SLOTS);
    }
  });
});

describe("SPEND_IMPORT_APPS", () => {
  it("given today's list > then it is the three spreadsheet apps", () => {
    expect(SPEND_IMPORT_APPS.map((app) => app.name)).toEqual([
      "MeowJot",
      "Spendee",
      "Money Lover",
    ]);
  });

  it("given each app > then it carries steps done in that app", () => {
    for (const app of SPEND_IMPORT_APPS) {
      expect(app.theirSteps.length).toBeGreaterThan(0);
    }
    expect(SPEND_IMPORT_APPS[0].theirSteps[0]).toBe(
      "Human menu → Saved items → Export data",
    );
  });

  it("given each app > then the where-label names that app", () => {
    // Built into the string, not concatenated: Thai wraps the app name inside a
    // phrase, which "In " + name cannot produce.
    for (const app of SPEND_IMPORT_APPS) {
      expect(app.whereLabel).toContain(app.name);
    }
  });

  it("given a warning > then it is a note, never a numbered step", () => {
    const notes = SPEND_IMPORT_APPS.map((app) => app.note).filter(Boolean);
    expect(notes).toHaveLength(2);
    for (const app of SPEND_IMPORT_APPS) {
      for (const step of app.theirSteps) {
        expect(step).not.toMatch(/only goes back|More than a year/);
      }
    }
  });

  /*
   * Two lines quote the other app's OWN menu, which is English inside that app:
   * Spendee's "More → Export" is what a Thai member sees on their Spendee
   * screen, so translating it would send them hunting for a menu that does not
   * exist. They are listed here so "identical" stays a decision rather than an
   * oversight.
   */
  const VERBATIM_MENU_PATHS: Readonly<Record<string, readonly string[]>> = {
    th: ["More → Export"],
    vi: ["Human menu → Saved items → Export data", "More → Export"],
  };

  const guidelineLines = () => [
    SPEND_IMPORT_FINAL_STEP,
    SPEND_IMPORT_HERE_LABEL,
    ...SPEND_IMPORT_APPS.flatMap((app) => [
      app.whereLabel,
      ...app.theirSteps,
      ...(app.note ? [app.note] : []),
    ]),
  ];

  it.each(["th", "vi"] as const)(
    "given locale %s > then every line that should translate does",
    (locale) => {
      const untranslated = guidelineLines()
        .filter((line) => !VERBATIM_MENU_PATHS[locale].includes(line))
        .filter((line) => translateCopy(line, locale) === line);
      expect(untranslated).toEqual([]);
    },
  );

  it.each(["th", "vi"] as const)(
    "given locale %s > then a quoted menu path is left alone on purpose",
    (locale) => {
      for (const path of VERBATIM_MENU_PATHS[locale]) {
        expect(guidelineLines()).toContain(path);
        expect(translateCopy(path, locale)).toBe(path);
      }
    },
  );

  it("given the placeholder marks > then each is distinct", () => {
    const codes = SPEND_IMPORT_APPS.map((app) => app.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe("the n+ tile's ground", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((at) => {
      const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
      return channel <= 0.03928
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const onWhiteText = (hex: string) => 1.05 / (luminance(hex) + 0.05);

  it.each([
    ["dark", darkColors.primarySoft],
    ["light", lightColors.accentSoft],
  ])("given the %s theme > then white text reads on it", (_theme, ground) => {
    // The tile is a faded green square with white text. The light theme cannot
    // use its own `primarySoft` — that is a pale mint, and white vanishes on it.
    expect(onWhiteText(ground)).toBeGreaterThanOrEqual(4.5);
  });

  it("given the light theme's primarySoft > then white would have been unreadable", () => {
    // Pins WHY the light theme takes a different token, so nobody "tidies" it
    // back to one value.
    expect(onWhiteText(lightColors.primarySoft)).toBeLessThan(4.5);
  });
});

describe("the shelf and the list draw from different sources", () => {
  it("given the picker > then the row is capped and the menu is not", async () => {
    // Two different sources on purpose: the ROW is capped at eight slots, while
    // the MENU must offer every app — including any the row had to hide. A row
    // built from the raw list would pass every rule test above and still grow a
    // ninth tile.
    const fs = await import("node:fs");
    const path = await import("node:path");
    const source = fs.readFileSync(
      path.join(process.cwd(), "src/screens/CustomerSpendImportScreen.tsx"),
      "utf8",
    );
    const row = source.slice(
      source.indexOf("styles.shelf}"),
      source.indexOf("styles.selectWrap}"),
    );
    const menu = source.slice(source.indexOf("styles.selectMenu}"));

    expect(row).toContain("shelf.shown.map(");
    expect(row).toContain("shelf.hiddenCount > 0");
    expect(row).not.toContain("SPEND_IMPORT_APPS.map(");
    expect(menu).toContain("SPEND_IMPORT_APPS.map(");
  });
});
