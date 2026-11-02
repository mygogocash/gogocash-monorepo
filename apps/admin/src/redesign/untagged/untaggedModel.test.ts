import { describe, expect, it } from "vitest";

import type {
  UntaggedOrdersReport,
  UntaggedShopWeek,
  UntaggedWeek,
} from "@/lib/api/untaggedOrdersApi";

import {
  againstWeekBefore,
  alertFactsLine,
  defaultWeekId,
  overAlertWords,
  previousWeek,
  shopsForWeek,
  shopsOverAlert,
  weekOptions,
} from "./untaggedModel";

const weeks: UntaggedWeek[] = [
  {
    week: "2026-W40",
    startsOn: "2026-09-28",
    endsOn: "2026-10-04",
    total: 8,
    inProgress: true,
  },
  {
    week: "2026-W39",
    startsOn: "2026-09-21",
    endsOn: "2026-09-27",
    total: 3,
    inProgress: false,
  },
  {
    week: "2026-W38",
    startsOn: "2026-09-14",
    endsOn: "2026-09-20",
    total: 0,
    inProgress: false,
  },
];

const rows: UntaggedShopWeek[] = [
  {
    week: "2026-W40",
    network: "Involve Asia",
    offerId: 5030,
    shop: "Lazada Talent",
    count: 6,
    previousCount: 1,
    brandPageId: "brand-lazada",
  },
  {
    week: "2026-W40",
    network: "Involve Asia",
    offerId: 7,
    shop: "Shopee TH",
    count: 2,
    previousCount: 3,
    brandPageId: null,
  },
];

describe("untaggedModel", () => {
  it("formats trend and alert words without order or member ids", () => {
    expect(againstWeekBefore(rows[0]!)).toBe("Up 5 on the week before");
    expect(againstWeekBefore(rows[1]!)).toBe("Down 1 on the week before");
    expect(againstWeekBefore({ ...rows[0]!, previousCount: 0, count: 2 })).toBe(
      "None the week before",
    );
    expect(overAlertWords(6, 5)).toBe("Over the alert level");
    expect(overAlertWords(2, 5)).toBeNull();
  });

  it("builds alert facts and week options", () => {
    const report: UntaggedOrdersReport = {
      threshold: 5,
      alertEnabled: false,
      weeks,
      rows,
    };
    expect(alertFactsLine(report)).toBe(
      "Alert level: 5 untagged orders per shop in one week. Alert email: off.",
    );
    expect(weekOptions(weeks)[0]?.label).toContain("This week so far");
    expect(defaultWeekId(weeks)).toBe("2026-W40");
  });

  it("counts shops over alert and finds the previous week", () => {
    expect(shopsOverAlert(rows, "2026-W40", 5)).toBe(1);
    expect(shopsForWeek(rows, "2026-W40").map((r) => r.shop)).toEqual([
      "Lazada Talent",
      "Shopee TH",
    ]);
    expect(previousWeek(weeks, weeks[0]!)?.week).toBe("2026-W39");
    expect(previousWeek(weeks, weeks[2]!)).toBeNull();
  });
});
