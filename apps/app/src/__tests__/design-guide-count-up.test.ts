import { describe, expect, it } from "vitest";

import { countUpDurationFor, countUpDurationMs } from "@mobile/design/guide/countUpModel";

// A chip-set Withdraw amount counts up on the menu bar's quick feel (founder
// option B, 2026-10-23), shorter than a points figure's 600–900 ms count.
describe("countUpDurationFor", () => {
  it("countUpDurationFor > given a duration > then the count runs for it", () => {
    expect(countUpDurationFor(0, 500, 320)).toBe(320);
  });

  it("countUpDurationFor > given no change > then nothing counts, whatever the duration", () => {
    expect(countUpDurationFor(500, 500, 320)).toBe(0);
  });

  it("countUpDurationFor > given no duration > then the points figures' own length applies", () => {
    expect(countUpDurationFor(0, 500)).toBe(countUpDurationMs(0, 500));
  });
});
