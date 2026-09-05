import { describe, expect, it } from "vitest";

import { formatUpsizeEndDate } from "../api/upsizeEndDate";

// The upsize box's "Now to {date}" line. A fixed month table rather than
// Intl: en-GB ICU prints "30 Sept 2026" (owner approved "30 Sep 2026"), and
// Hermes/Android Intl coverage for th-TH is not guaranteed.
describe("formatUpsizeEndDate", () => {
  it("given 2026-09-30 in English > then '30 Sep 2026'", () => {
    expect(formatUpsizeEndDate("2026-09-30", "en")).toBe("30 Sep 2026");
  });

  it("given 2027-01-01 in English > then no leading zero on the day", () => {
    expect(formatUpsizeEndDate("2027-01-01", "en")).toBe("1 Jan 2027");
  });

  it("given 2026-09-30 in Thai > then short Thai month and Buddhist year", () => {
    expect(formatUpsizeEndDate("2026-09-30", "th")).toBe("30 ก.ย. 2569");
  });

  it("given 2026-09-30 in Vietnamese > then day/month/year", () => {
    expect(formatUpsizeEndDate("2026-09-30", "vi")).toBe("30/09/2026");
  });

  it("given an unparseable or impossible value > then null", () => {
    expect(formatUpsizeEndDate("not-a-date", "en")).toBeNull();
    expect(formatUpsizeEndDate("2026-13-40", "en")).toBeNull();
    expect(formatUpsizeEndDate("2026-02-30", "en")).toBeNull();
    expect(formatUpsizeEndDate("", "en")).toBeNull();
    expect(formatUpsizeEndDate(null, "en")).toBeNull();
    expect(formatUpsizeEndDate(undefined, "en")).toBeNull();
  });

  it("given a full ISO timestamp > then reads the calendar date without a timezone shift", () => {
    expect(formatUpsizeEndDate("2026-09-30T23:59:00.000Z", "en")).toBe(
      "30 Sep 2026",
    );
  });
});
