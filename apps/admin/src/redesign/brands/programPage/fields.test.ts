import { describe, expect, it } from "vitest";

import {
  memberNet,
  parseDisplayDate,
  parseMoney,
  parseRate,
  trackingPeriodBody,
  upsizeBody,
} from "./fields";

function entries(body: FormData): Record<string, string> {
  return Object.fromEntries(
    [...body.entries()].map(([key, value]) => [key, String(value)]),
  );
}

describe("program field parsers", () => {
  it("accepts a rate and a money amount, and refuses the rest", () => {
    expect(parseRate("10")).toBe(10);
    expect(parseRate("10.25")).toBe(10.25);
    expect(parseRate("0")).toBeNull();
    expect(parseRate("100.01")).toBeNull();
    expect(parseRate("10.256")).toBeNull();
    expect(parseMoney("1,290.00")).toBe(1290);
    expect(parseMoney("0")).toBeNull();
  });

  it("reads dd/mm/yyyy and refuses a day that does not exist", () => {
    expect(parseDisplayDate("11/11/2026")).toBe("2026-11-11");
    expect(parseDisplayDate("31/02/2026")).toBeNull();
    expect(parseDisplayDate("2026-11-11")).toBeNull();
  });

  it("keeps a manual rate and takes the fee off an auto rate", () => {
    expect(memberNet("manual", "10", 30)).toBe(10);
    expect(memberNet("auto", "10", 30)).toBe(7);
    expect(memberNet("auto", "nope", 30)).toBeNull();
  });

  // #5525: Auto takes the fee off the partner rate as the partner gives it,
  // once, and cuts the result: the member-rate limit's own formula. Cut to 2
  // decimals first, 1.4286 gave 0.99 against a limit of 1.00.
  it("takes the fee off an auto partner rate with the partner's own decimals once, and keeps a manual rate to 2 decimals", () => {
    expect(memberNet("auto", "1.4286", 30)).toBe(1);
    expect(memberNet("auto", "4.2857", 30)).toBe(2.99);
    expect(memberNet("auto", "1.4285714285714286", 30)).toBe(1);
    expect(memberNet("auto", "4.2857", 5)).toBe(4.07);
    expect(memberNet("auto", "100", 30)).toBe(70);
    expect(memberNet("auto", "100.0001", 30)).toBeNull();
    expect(memberNet("auto", "0", 30)).toBeNull();
    expect(memberNet("auto", "4.2.8", 30)).toBeNull();
    expect(memberNet("auto", "4.2857%", 30)).toBeNull();
    expect(memberNet("manual", "1.4286", 30)).toBeNull();
    expect(memberNet("manual", "2.99", 30)).toBe(2.99);
  });

  it("sends a manual tracking window and leaves auto days off the patch", () => {
    const manual = trackingPeriodBody({
      flow: "three_step",
      trackingMode: "manual",
      confirmMode: "auto",
      trackingDays: "12",
      confirmDays: "45",
      trackingNote: "Shows within a day",
      confirmNote: "",
    });
    expect("body" in manual).toBe(true);
    if (!("body" in manual)) return;
    expect(entries(manual.body)).toMatchObject({
      tracking_period_mode: "manual",
      tracking_mode: "manual",
      confirm_mode: "auto",
      tracking_days: "12",
      flow_type: "three_step",
      tracking_subtitle: "Shows within a day",
    });
    expect(entries(manual.body).confirm_days).toBeUndefined();

    const bad = trackingPeriodBody({
      flow: "three_step",
      trackingMode: "manual",
      confirmMode: "auto",
      trackingDays: "0",
      confirmDays: "45",
      trackingNote: "",
      confirmNote: "",
    });
    expect("error" in bad).toBe(true);
  });
});

// #4365, review round 3, finding M2: the upsize Max cap goes with the currency
// the admin was shown, so the API checks it against the payout's rule.
describe("upsizeBody", () => {
  const event = {
    upsize_start_date: "2026-11-10",
    upsize_end_date: "2026-11-20",
    upsize_start_time: "00:00",
    upsize_end_time: "23:59",
    upsize_all_product_types: true,
    upsize_special_commission: 10,
    upsize_product_types: [],
  };

  it("sends the cap's currency once with a positive cap", () => {
    const body = upsizeBody({ ...event, upsize_max_cap: 0.01 }, "USD");
    expect(body.get("upsize_max_cap")).toBe("0.01");
    expect(body.getAll("upsize_max_cap_currency")).toEqual(["USD"]);
    expect(
      upsizeBody({ ...event, upsize_max_cap: 500 }, "THB").getAll(
        "upsize_max_cap_currency",
      ),
    ).toEqual(["THB"]);
  });

  it.each([[null], [0]])(
    "sends no currency with a cap of %j, so a cleared cap needs none",
    (cap) => {
      const body = upsizeBody({ ...event, upsize_max_cap: cap }, "USD");
      expect(body.has("upsize_max_cap_currency")).toBe(false);
    },
  );
});
