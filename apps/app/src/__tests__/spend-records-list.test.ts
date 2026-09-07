import { describe, expect, it } from "vitest";

import {
  filterSpendRowsByDirection,
  spendDayLabel,
} from "@mobile/spend/spendFrontPage";
import type { SpendTxRow } from "@mobile/spend/spendResource";

function row(over: Partial<SpendTxRow>): SpendTxRow {
  return {
    id: "r1",
    occurred_on: "2026-09-06",
    type: "expense",
    amount_minor: 26000,
    category: "Fun",
    source: "manual",
    ...over,
  };
}

/**
 * "View all", rebuilt 2026-09-07 (design B). The list is flat now — the owner
 * dropped the day headers, so every row carries its own date and the money
 * filter above works on the rows themselves rather than on a day's total.
 */
describe("filterSpendRowsByDirection", () => {
  const rows = [
    row({ id: "out", type: "expense" }),
    row({ id: "in", type: "income" }),
    row({ id: "move", type: "transfer" }),
  ];

  it("given All > then every row stays, transfers included", () => {
    expect(filterSpendRowsByDirection(rows, "all").map((r) => r.id)).toEqual([
      "out",
      "in",
      "move",
    ]);
  });

  it("given Money in > then only money coming in", () => {
    expect(filterSpendRowsByDirection(rows, "in").map((r) => r.id)).toEqual([
      "in",
    ]);
  });

  it("given Money out > then only money going out, and never a transfer", () => {
    // A transfer moves the member's own money between their own wallets. It is
    // not money leaving them, and counting it here would disagree with the
    // "Money out" figure in the frame directly above the list.
    expect(filterSpendRowsByDirection(rows, "out").map((r) => r.id)).toEqual([
      "out",
    ]);
  });

  it("given the rows the server sent > then the order is untouched", () => {
    const sent = [row({ id: "a" }), row({ id: "b" })];
    const filtered = filterSpendRowsByDirection(sent, "all");
    expect(filtered.map((r) => r.id)).toEqual(["a", "b"]);
    expect(filtered).not.toBe(sent);
  });
});

describe("spendDayLabel", () => {
  it("given a date and English > then it reads the way a person says it", () => {
    expect(spendDayLabel("2026-09-06", "en")).toBe("6 Sep 2026");
  });

  it("given Thai > then Thai month, and the Western year beside every other date in the app", () => {
    const label = spendDayLabel("2026-09-06", "th");
    expect(label).toContain("2026");
    expect(label).not.toContain("2569");
  });

  it("given a date that is not a date > then it hands the input straight back", () => {
    expect(spendDayLabel("", "en")).toBe("");
    expect(spendDayLabel("2026-13-40", "en")).toBe("2026-13-40");
    expect(spendDayLabel("whenever", "en")).toBe("whenever");
  });
});
