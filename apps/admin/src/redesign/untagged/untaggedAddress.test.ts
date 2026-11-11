// @vitest-environment happy-dom
/**
 * The week in the address (#5707 S13). A bad `open` is the kit's to strip.
 */
import { describe, expect, it } from "vitest";

import type { UntaggedWeek } from "@/lib/api/untaggedOrdersApi";

import {
  WEEK_KEY,
  untaggedViewCorrection,
  untaggedWeekHref,
} from "./untaggedAddress";

const weeks: readonly UntaggedWeek[] = [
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
];

describe("untaggedViewCorrection", () => {
  it("drops a default or unknown week and leaves a real one", () => {
    expect(
      untaggedViewCorrection(new URLSearchParams(""), weeks),
    ).toBeUndefined();
    expect(
      untaggedViewCorrection(
        new URLSearchParams("week=2026-W39&kept=1"),
        weeks,
      ),
    ).toBeUndefined();
    expect(
      untaggedViewCorrection(new URLSearchParams("week=2026-W40"), weeks),
    ).toEqual({ week: null });
    expect(
      untaggedViewCorrection(
        new URLSearchParams("week=2026-W01&kept=1"),
        weeks,
      ),
    ).toEqual({ week: null });
    expect(
      untaggedViewCorrection(new URLSearchParams("week=2026-w39"), weeks),
    ).toEqual({ week: null });
  });

  it("does not name open, so a bad open stays the kit's to strip", () => {
    const kept = untaggedViewCorrection(
      new URLSearchParams("week=2026-W39&open=ada%40example.com&kept=1"),
      weeks,
    );
    expect(kept).toBeUndefined();
    const dropped = untaggedViewCorrection(
      new URLSearchParams("week=2026-W40&open=5030&kept=1"),
      weeks,
    );
    expect(dropped).toEqual({ week: null });
    expect(Object.keys(dropped ?? {})).toEqual(["week"]);
    expect(WEEK_KEY).toBe("week");
  });
});

describe("untaggedWeekHref", () => {
  it("patches the current address and keeps every other key", () => {
    window.history.replaceState(
      null,
      "",
      "/conversion/untagged?open=5030&kept=1#shops",
    );
    expect(untaggedWeekHref("2026-W39")).toBe(
      "/conversion/untagged?open=5030&kept=1&week=2026-W39#shops",
    );
    window.history.replaceState(
      null,
      "",
      "/conversion/untagged?week=2026-W39&open=5030&kept=1",
    );
    expect(untaggedWeekHref(null)).toBe(
      "/conversion/untagged?open=5030&kept=1",
    );
  });
});
