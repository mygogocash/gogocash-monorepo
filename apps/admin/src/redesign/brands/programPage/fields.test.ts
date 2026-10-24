import { describe, expect, it } from "vitest";

import {
  memberNet,
  parseDisplayDate,
  parseMoney,
  parseRate,
  trackingPeriodBody,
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
