import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

const testDir = path.dirname(fileURLToPath(import.meta.url));

import {
  spendCategoryLook,
  STARTER_EXPENSE_CATEGORIES,
  STARTER_INCOME_CATEGORIES,
  spendDonutArcs,
  spendMonthLabel,
  sortSpendSlices,
  previousMonth,
} from "@mobile/spend/spendFrontPage";

/**
 * The summary card the owner signed off on 2026-09-06: a month dropdown, a
 * money in / money out filter, three totals, a ring, then the category list.
 *
 * The ring and the list read the same slices, so they have to agree about
 * order and colour — a legend that names them in one order beside a ring drawn
 * in another is worse than no ring at all.
 */
describe("sortSpendSlices", () => {
  it("given slices in the order the server sent > then returns them biggest first", () => {
    expect(
      sortSpendSlices([
        { category: "Food", amount_minor: 62400 },
        { category: "Household", amount_minor: 1292000 },
        { category: "Travel", amount_minor: 26400 },
        { category: "Bills", amount_minor: 234900 },
      ]),
    ).toEqual([
      { category: "Household", amount_minor: 1292000 },
      { category: "Bills", amount_minor: 234900 },
      { category: "Food", amount_minor: 62400 },
      { category: "Travel", amount_minor: 26400 },
    ]);
  });

  it("given two categories on the same amount > then it settles them by name, so the order never flickers", () => {
    expect(
      sortSpendSlices([
        { category: "Travel", amount_minor: 5000 },
        { category: "Food", amount_minor: 5000 },
      ]),
    ).toEqual([
      { category: "Food", amount_minor: 5000 },
      { category: "Travel", amount_minor: 5000 },
    ]);
  });

  it("given the server's own array > then it is not reordered in place", () => {
    const sent = [
      { category: "Food", amount_minor: 100 },
      { category: "Bills", amount_minor: 900 },
    ];
    sortSpendSlices(sent);
    expect(sent[0]).toEqual({ category: "Food", amount_minor: 100 });
  });
});

describe("spendDonutArcs", () => {
  const colourFor = (category: string) =>
    ({ Household: "#B49BE8", Bills: "#F2857E", Food: "#F0A868" })[category] ??
    "#8A9A94";

  it("given three categories > then the arcs run biggest first and meet end to end", () => {
    const arcs = spendDonutArcs(
      [
        { category: "Food", amount_minor: 250 },
        { category: "Household", amount_minor: 500 },
        { category: "Bills", amount_minor: 250 },
      ],
      1000,
      colourFor,
    );

    expect(arcs.map((arc) => arc.category)).toEqual([
      "Household",
      "Bills",
      "Food",
    ]);
    expect(arcs.map((arc) => arc.length)).toEqual([500, 250, 250]);
    // Each arc starts where the one before it ended — no gaps, no overlap.
    expect(arcs.map((arc) => arc.offset)).toEqual([0, -500, -750]);
    expect(arcs[0].colour).toBe("#B49BE8");
  });

  it("given a category the member invented with no colour > then it falls back rather than going invisible", () => {
    const arcs = spendDonutArcs(
      [{ category: "Music", amount_minor: 199 }],
      360,
      colourFor,
    );
    expect(arcs[0].colour).toBe("#8A9A94");
    expect(arcs[0].length).toBeCloseTo(360);
  });

  it("given nothing recorded > then there are no arcs, rather than a divide by zero", () => {
    expect(spendDonutArcs([], 1000, colourFor)).toEqual([]);
    expect(
      spendDonutArcs([{ category: "Food", amount_minor: 0 }], 1000, colourFor),
    ).toEqual([]);
  });
});

/**
 * The dropdown names the month. "This month so far" could not survive it — the
 * moment a member picks August, that label is a lie.
 */
describe("spendMonthLabel", () => {
  it("given a month and English > then it reads as a person would say it", () => {
    expect(spendMonthLabel("2026-09", "en")).toBe("September 2026");
    expect(spendMonthLabel("2026-01", "en")).toBe("January 2026");
  });

  it("given Thai > then it uses Thai month names on the Western year, not the Buddhist one", () => {
    const label = spendMonthLabel("2026-09", "th");
    expect(label).toContain("กันยายน");
    expect(label).toContain("2026");
    expect(label).not.toContain("2569");
  });

  it("given Vietnamese > then it uses the Vietnamese form", () => {
    expect(spendMonthLabel("2026-09", "vi").toLowerCase()).toContain("tháng 9");
  });

  it("given something that is not a month > then it hands the input back rather than printing a wrong date", () => {
    expect(spendMonthLabel("", "en")).toBe("");
    expect(spendMonthLabel("2026-13", "en")).toBe("2026-13");
    expect(spendMonthLabel("nonsense", "en")).toBe("nonsense");
  });
});

describe("previousMonth", () => {
  it("given a mid-year month > then returns the month before", () => {
    expect(previousMonth("2026-09")).toBe("2026-08");
    expect(previousMonth("2026-02")).toBe("2026-01");
  });

  it("given January > then steps back to December of the previous year", () => {
    expect(previousMonth("2026-01")).toBe("2025-12");
  });

  it("given an invalid month > then returns the raw string", () => {
    expect(previousMonth("invalid")).toBe("invalid");
  });
});

/*
 * Owner call 2026-09-07: "All" drew the expense ring, so a month's income was
 * named in the frames and then vanished. It now compares the two directions,
 * and the list underneath keeps both.
 */
describe("the summary card on All shows both directions", () => {
  const screen = fs.readFileSync(
    path.resolve(testDir, "../screens/CustomerSpendScreen.tsx"),
    "utf8",
  );

  it("given All > then the chart is the two bars, not the ring", () => {
    expect(screen).toContain('summaryFilter === "all" ? (');
    expect(screen).toContain("directionBars.inWidth");
    expect(screen).toContain("directionBars.outWidth");
  });

  it("given All > then the ring is still what the other two modes use", () => {
    expect(screen).toContain("styles.donutWrap");
  });

  it("given All > then the list is grouped by direction", () => {
    expect(screen).toContain("sliceGroups.map");
    expect(screen).toContain("group.total_minor");
  });

  it("given a group > then its bars scale within the group", () => {
    // Shared scaling would flatten every expense beside a salary.
    expect(screen).not.toContain("totalSlicesAmount");
  });

  it("given a month that went over > then it says short, not left over", () => {
    expect(screen).toContain('tc(directionBars.short ? "Short by" : "Left over")');
  });

  it.each(["th", "vi"] as const)(
    "locale %s > then the new lines are translated, not silently English",
    (locale) => {
      for (const line of ["In and out", "Short by"]) {
        expect(translateCopy(line, locale), line).not.toBe(line);
      }
    },
  );
});

/*
 * Owner call 2026-09-07: the brand green belongs to Cashback and nothing else.
 * Salary was wearing #33D9AD, the mint, which made GoGoCash's own colour mean
 * "a category the member happens to have" — and left Cashback itself grey.
 */
describe("the GoGoCash green is Cashback's alone", () => {
  const BRAND = ["#00CC99", "#33D9AD"];

  it("given Cashback > then it wears the brand green", () => {
    expect(BRAND).toContain(spendCategoryLook("Cashback").hue);
  });

  it("given every other starter category > then none of them does", () => {
    for (const name of [
      ...STARTER_EXPENSE_CATEGORIES,
      ...STARTER_INCOME_CATEGORIES,
    ]) {
      if (name.toLowerCase() === "cashback") continue;
      expect(BRAND, name).not.toContain(spendCategoryLook(name).hue);
    }
  });

  it("given Salary > then it still has a colour of its own, not the neutral tag", () => {
    // Dropping the mint must not quietly demote it to "no colour".
    expect(spendCategoryLook("Salary").hue).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

/*
 * Owner call 2026-09-07: give the chart room above and below it, so the card
 * reads as bands — filters, then chart, then categories — at a glance.
 */
describe("the summary card breathes between its sections", () => {
  // Style blocks moved to `spend/spendStyles.ts` when the screen was split.
  const screen = fs.readFileSync(
    path.resolve(testDir, "../spend/spendStyles.ts"),
    "utf8",
  );

  function styleBlock(name: string): string {
    const match = screen.match(
      new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
    );
    if (!match) throw new Error(`no ${name} style`);
    return match[2];
  }

  it("given the chart heading > then it is pushed clear of the figures above", () => {
    expect(styleBlock("sectionLeadRow")).toContain("marginTop: spacing.md");
  });

  it.each(["duo", "donutWrap"])(
    "given the %s chart > then the categories below start a new band",
    (name) => {
      expect(styleBlock(name)).toContain("marginBottom: spacing.md");
    },
  );
});
