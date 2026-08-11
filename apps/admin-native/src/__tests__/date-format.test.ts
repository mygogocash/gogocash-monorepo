/**
 * Mirrors `apps/admin/src/lib/dateFormat.test.ts` case for case.
 *
 * That is the point rather than laziness: money-path screens are reconciled against
 * the web admin by comparing rendered output character by character, so these two
 * suites asserting the same expectations is what keeps the two implementations from
 * drifting. If one changes, the other should fail.
 *
 * A NOTE ON TIMEZONES, because it is easy to write a test here that passes on one
 * machine and fails in CI: every assertion involving a time of day builds its input
 * with `new Date(y, m, d, ...)`, which is a LOCAL-time constructor, so the expected
 * output is timezone-independent. Asserting a fixed string for a UTC input such as
 * `"2026-08-11T01:34:00.000Z"` would encode the runner's offset and break the moment
 * CI ran anywhere but the machine it was written on — so the ISO-with-Z cases below
 * assert relationships, not literals.
 */

import { describe, expect, it } from "vitest";

import {
  formatDate,
  formatDateTime,
  formatTime,
} from "@admin/format/dateFormat";

describe("formatDate", () => {
  it("given a yyyy-mm-dd string > then returns dd/mm/yyyy", () => {
    expect(formatDate("2026-06-04")).toBe("04/06/2026");
  });

  it("given a date-only string > then does not shift across timezones", () => {
    // A naive `new Date('2026-06-04')` is UTC midnight and can roll back a day in
    // negative-offset zones. The calendar date must be preserved verbatim.
    expect(formatDate("2026-01-01")).toBe("01/01/2026");
    expect(formatDate("2026-12-31")).toBe("31/12/2026");
  });

  it("given a Date object > then formats its local calendar date", () => {
    expect(formatDate(new Date(2026, 5, 4))).toBe("04/06/2026");
  });

  it("pads single-digit day and month", () => {
    expect(formatDate("2026-03-09")).toBe("09/03/2026");
  });

  it("given null/undefined/empty > then returns the fallback", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("")).toBe("—");
  });

  it("given an unparseable value > then returns the fallback", () => {
    expect(formatDate("not-a-date")).toBe("—");
  });

  it("honours a custom fallback", () => {
    expect(formatDate(null, "")).toBe("");
  });
});

describe("formatTime", () => {
  it("given a Date > then returns 24-hour HH:mm:ss", () => {
    expect(formatTime(new Date(2026, 5, 4, 9, 5, 7))).toBe("09:05:07");
  });

  it("given seconds:false > then returns HH:mm", () => {
    expect(formatTime(new Date(2026, 5, 4, 23, 0, 0), { seconds: false })).toBe(
      "23:00",
    );
  });

  it("uses 24-hour time, so 13:00 never renders as 1:00", () => {
    expect(formatTime(new Date(2026, 5, 4, 13, 0, 0), { seconds: false })).toBe(
      "13:00",
    );
  });

  it("given a date-only string (no time) > then returns the fallback", () => {
    expect(formatTime("2026-06-04")).toBe("");
  });
});

describe("formatDateTime", () => {
  it("given a Date > then returns dd/mm/yyyy HH:mm:ss (24h)", () => {
    expect(formatDateTime(new Date(2026, 5, 4, 9, 5, 7))).toBe(
      "04/06/2026 09:05:07",
    );
  });

  it("given seconds:false > then drops the seconds", () => {
    expect(
      formatDateTime(new Date(2026, 5, 4, 9, 5, 7), { seconds: false }),
    ).toBe("04/06/2026 09:05");
  });

  it("given a date-only string > then returns just the date (no time)", () => {
    expect(formatDateTime("2026-06-04")).toBe("04/06/2026");
  });

  it("given an invalid value > then returns the fallback", () => {
    expect(formatDateTime("nope")).toBe("—");
    expect(formatDateTime(null)).toBe("—");
  });
});

describe("the ISO timestamps this app actually receives", () => {
  // What the API sends, and what these screens rendered raw until now.
  const ISO = "2026-08-11T01:34:00.000Z";

  it("renders an ISO timestamp as dd/mm/yyyy HH:mm, not as an ISO string", () => {
    const rendered = formatDateTime(ISO, { seconds: false });
    // Relationship, not a literal: the exact hour depends on the runner's timezone,
    // and pinning it here would fail everywhere but one machine.
    expect(rendered).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    expect(rendered).not.toContain("T");
    expect(rendered).not.toContain("Z");
  });

  it("agrees with the Date the runtime parses, in local time", () => {
    const asDate = new Date(ISO);
    expect(formatDateTime(ISO, { seconds: false })).toBe(
      formatDateTime(asDate, { seconds: false }),
    );
    expect(formatDate(ISO)).toBe(formatDate(asDate));
  });

  it("keeps a missing timestamp as an em dash rather than inventing one", () => {
    // The failure this guards: `?? ""` or `String(undefined)` reaching a cell and
    // rendering "undefined" or a blank where an operator expects a date.
    expect(formatDateTime(undefined, { seconds: false })).toBe("—");
    expect(formatDateTime("", { seconds: false })).toBe("—");
  });
});
