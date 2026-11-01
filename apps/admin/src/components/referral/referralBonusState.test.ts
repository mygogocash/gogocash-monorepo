import { describe, expect, it } from "vitest";

import type {
  ReferralBonusState,
  ReferralBonusTakenBack,
} from "@/types/adminModules";

import { bonusStateLabelOf } from "./referralBonusState";

/**
 * 18B (#4812, R119): a paid bonus the clawback took back stays paid and in
 * every total (founder, R119), so its words say both. Nothing else changes: a
 * waiting or voided bonus never reads as paid, taken back or not.
 */
describe("bonusStateLabelOf (R119)", () => {
  it("given a paid bonus taken back > says so, and says final once it is (R119)", () => {
    expect([
      bonusStateLabelOf("paid", "open"),
      bonusStateLabelOf("paid", "final"),
    ]).toEqual(["Paid, taken back", "Paid, taken back (final)"]);
  });

  it("given a bonus not taken back > reads its state as before (R119)", () => {
    expect([
      bonusStateLabelOf("paid"),
      bonusStateLabelOf("pending"),
      bonusStateLabelOf("voided"),
    ]).toEqual(["Paid", "Waiting for partner", "Voided"]);
  });

  it("given a waiting or voided bonus marked taken back > never reads it as paid (R119)", () => {
    const states: ReferralBonusState[] = ["pending", "voided"];
    const marks: ReferralBonusTakenBack[] = ["open", "final"];
    expect(
      states.flatMap((state) =>
        marks.map((mark) => bonusStateLabelOf(state, mark)),
      ),
    ).toEqual([
      "Waiting for partner",
      "Waiting for partner",
      "Voided",
      "Voided",
    ]);
  });

  it("given a mark the screen does not know > reads plain Paid (R119)", () => {
    expect(
      bonusStateLabelOf("paid", "closed" as unknown as ReferralBonusTakenBack),
    ).toBe("Paid");
  });
});
