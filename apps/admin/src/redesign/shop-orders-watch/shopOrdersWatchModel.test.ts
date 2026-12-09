import { describe, expect, it } from "vitest";

import type { ShopOrdersWatchShop } from "@/lib/api/shopOrdersWatchApi";

import {
  readDay,
  readShown,
  watchViewCorrection,
} from "./shopOrdersWatchAddress";
import {
  dropWords,
  outcomeIsProblem,
  outcomeText,
  periodWords,
  rateWords,
  scoreWords,
  shownShops,
} from "./shopOrdersWatchModel";

function shop(
  verdict: ShopOrdersWatchShop["verdict"],
  offerId: number,
): ShopOrdersWatchShop {
  return {
    partner: "Involve Asia",
    offerId,
    shop: `Shop ${offerId}`,
    verdict,
    recentTaps: 100,
    recentOrders: 1,
    baselineRate: "",
    recentRate: "2%",
    expected: 5,
    drop: 0.805,
    // The API's z, cut to 2 places: a fall scores above 0.
    z: 3.01,
  };
}

describe("shopOrdersWatchModel", () => {
  it("keeps the classic outcome words", () => {
    expect(
      outcomeText({ status: "sent", flagged: 1, tapReadReason: null }),
    ).toBe("Emailed: 1 shop flagged.");
    expect(
      outcomeText({ status: "dry_run", flagged: 2, tapReadReason: null }),
    ).toBe("Dry run: 2 shops would have been emailed. Nothing was sent.");
    expect(
      outcomeText({
        status: "taps_unreadable",
        flagged: 0,
        tapReadReason: "missing_index",
      }),
    ).toBe(
      "Tap records could not be read: the tap index is missing (run migrate:tracking-tap-indexes).",
    );
    expect(
      outcomeText({
        status: "taps_unreadable",
        flagged: 0,
        tapReadReason: null,
      }),
    ).toBe("Tap records could not be read.");
  });

  it("calls only the runs someone should look at a problem", () => {
    expect(outcomeIsProblem("taps_unreadable")).toBe(true);
    expect(outcomeIsProblem("failed")).toBe(true);
    expect(outcomeIsProblem("nothing_judged")).toBe(true);
    expect(outcomeIsProblem("sent")).toBe(false);
    expect(outcomeIsProblem("noop")).toBe(false);
    expect(outcomeIsProblem("not_enough_history")).toBe(false);
  });

  it("shows flagged and near misses by default, every shop on All, in the API's order", () => {
    const shops = [shop("flagged", 1), shop("near_miss", 2), shop("ok", 3)];
    expect(shownShops(shops, "attention").map((s) => s.offerId)).toEqual([
      1, 2,
    ]);
    expect(shownShops(shops, "all").map((s) => s.offerId)).toEqual([1, 2, 3]);
  });

  it("writes the numbers as the classic page does", () => {
    expect(periodWords("24-11-2026 to 30-11-2026")).toBe(
      "24/11/2026 to 30/11/2026",
    );
    expect(dropWords(0.805)).toBe("81%");
    expect(scoreWords(3.01)).toBe("3.01");
    // An OK shop whose orders rose scores below 0.
    expect(scoreWords(-0.5)).toBe("-0.50");
    expect(rateWords(shop("ok", 1))).toBe("— → 2%");
  });
});

describe("shopOrdersWatchAddress", () => {
  it("reads a well-formed day and the All view only", () => {
    expect(readDay(new URLSearchParams("day=2026-12-01"))).toBe("2026-12-01");
    expect(readDay(new URLSearchParams("day=1/12/2026"))).toBeNull();
    // Well formed but not a real day.
    expect(readDay(new URLSearchParams("day=2026-02-30"))).toBeNull();
    expect(readDay(new URLSearchParams("day=2026-13-01"))).toBeNull();
    expect(readDay(new URLSearchParams("day=2026-00-10"))).toBeNull();
    expect(readDay(new URLSearchParams("day=2027-02-29"))).toBeNull();
    // A leap day is kept.
    expect(readDay(new URLSearchParams("day=2028-02-29"))).toBe("2028-02-29");
    expect(readShown(new URLSearchParams("show=all"))).toBe("all");
    expect(readShown(new URLSearchParams("show=ALL"))).toBe("attention");
  });

  it("drops a malformed day, the newest day and an unknown show; keeps the rest", () => {
    expect(
      watchViewCorrection(new URLSearchParams("day=bad"), "2026-12-02"),
    ).toEqual({ day: null });
    expect(
      watchViewCorrection(new URLSearchParams("day=2026-12-02"), "2026-12-02"),
    ).toEqual({
      day: null,
    });
    expect(
      watchViewCorrection(new URLSearchParams("show=x"), "2026-12-02"),
    ).toEqual({ show: null });
    expect(
      watchViewCorrection(
        new URLSearchParams("day=2026-12-01&show=all"),
        "2026-12-02",
      ),
    ).toBeUndefined();
  });
});
