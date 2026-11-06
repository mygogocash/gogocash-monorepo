import { describe, it, expect } from "vitest";
import {
  customRangeToken,
  dashboardPresetDates,
  isCustomRange,
  parseCustomRange,
  parseIsoDateLocal,
  presetRangeDates,
} from "@/lib/insightRange";

/**
 * Runs `run` on a machine set to `zone`, then puts the zone back: zones a day
 * either side of Bangkok.
 */
const VIEWER_ZONES = [
  "UTC",
  "Asia/Bangkok",
  "America/Los_Angeles",
  "Pacific/Auckland",
] as const;

function inZone<T>(zone: string, run: () => T): T {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

describe("customRangeToken > given a from and to date", () => {
  it("encodes a custom: token", () => {
    expect(customRangeToken("2026-05-01", "2026-05-31")).toBe(
      "custom:2026-05-01:2026-05-31",
    );
  });
});

describe("parseCustomRange", () => {
  it("given a valid custom token > returns the from and to parts", () => {
    expect(parseCustomRange("custom:2026-05-01:2026-05-31")).toEqual({
      from: "2026-05-01",
      to: "2026-05-31",
    });
  });

  it("given a preset value > returns null", () => {
    expect(parseCustomRange("30d")).toBeNull();
  });

  it("given a malformed/overflow date > returns null", () => {
    expect(parseCustomRange("custom:2026-13-40:2026-05-31")).toBeNull();
  });

  it("given the wrong number of segments > returns null", () => {
    expect(parseCustomRange("custom:2026-05-01")).toBeNull();
  });

  it("given null or undefined > returns null", () => {
    expect(parseCustomRange(null)).toBeNull();
    expect(parseCustomRange(undefined)).toBeNull();
  });
});

describe("isCustomRange", () => {
  it("given a valid custom token > returns true", () => {
    expect(isCustomRange("custom:2026-05-01:2026-05-31")).toBe(true);
  });

  it("given a preset > returns false", () => {
    expect(isCustomRange("7d")).toBe(false);
  });
});

describe("presetRangeDates", () => {
  const now = new Date(2026, 5, 2, 12, 0, 0); // 2 Jun 2026, local

  it("given a day preset > sets To to today and From N days back", () => {
    expect(presetRangeDates("7d", now)).toEqual({
      from: "2026-05-26",
      to: "2026-06-02",
    });
    expect(presetRangeDates("30d", now)).toEqual({
      from: "2026-05-03",
      to: "2026-06-02",
    });
  });

  it("given 'all' > leaves From blank with To today", () => {
    expect(presetRangeDates("all", now)).toEqual({
      from: "",
      to: "2026-06-02",
    });
  });

  it("given a custom token > returns its own dates and ignores now", () => {
    expect(presetRangeDates("custom:2026-01-10:2026-02-20", now)).toEqual({
      from: "2026-01-10",
      to: "2026-02-20",
    });
  });
});

describe("dashboardPresetDates (#5540)", () => {
  // 00:30 and 23:30 on 15/10/2026 in Bangkok: UTC and Los Angeles still read
  // 14/10 at the first, Auckland already reads 16/10 at the second.
  const clocks = ["2026-10-14T17:30:00.000Z", "2026-10-15T16:30:00.000Z"];

  it("gives the API's window: From is Bangkok today minus N - 1 days, To is Bangkok today, on every viewer's clock", () => {
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        for (const clock of clocks) {
          const now = new Date(clock);
          expect([
            zone,
            clock,
            dashboardPresetDates("7d", now),
            dashboardPresetDates("30d", now),
            dashboardPresetDates("90d", now),
            dashboardPresetDates("all", now),
          ]).toEqual([
            zone,
            clock,
            { from: "2026-10-09", to: "2026-10-15" },
            { from: "2026-09-16", to: "2026-10-15" },
            { from: "2026-07-18", to: "2026-10-15" },
            { from: "", to: "2026-10-15" },
          ]);
        }
        // Over a month's end, one minute after midnight on 03/11 in Bangkok.
        expect([
          zone,
          dashboardPresetDates("7d", new Date("2026-11-02T17:01:00.000Z")),
        ]).toEqual([zone, { from: "2026-10-28", to: "2026-11-03" }]);
      });
    }
  });

  it("returns a custom token's own dates and ignores now", () => {
    expect(
      dashboardPresetDates(
        "custom:2026-01-10:2026-02-20",
        new Date("2026-10-15T05:00:00.000Z"),
      ),
    ).toEqual({ from: "2026-01-10", to: "2026-02-20" });
  });
});

describe("parseIsoDateLocal", () => {
  it("given a valid ISO date > returns a local Date on that calendar day", () => {
    const d = parseIsoDateLocal("2026-05-01");
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(4); // May (0-indexed)
    expect(d!.getDate()).toBe(1);
  });

  it("given an overflow date > returns null", () => {
    expect(parseIsoDateLocal("2026-02-31")).toBeNull();
  });
});
