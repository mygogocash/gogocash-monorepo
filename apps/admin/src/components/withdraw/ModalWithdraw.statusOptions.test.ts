/**
 * The withdraw modal opens for every row, not just pending ones, but its Status
 * menu only ever listed approved/rejected/pending. A `paid` or legacy `completed`
 * row therefore matched no option and the native select rendered BLANK — an
 * operator inspecting a settled payout saw an empty Status field rather than
 * "Paid".
 *
 * Two properties matter and are easy to get wrong:
 *   1. The appended entry's `value` must be the RAW stored string, because that is
 *      what `defaultValue` receives. A trimmed value would not match an untrimmed
 *      selected value, and the field would still be blank.
 *   2. It must stay non-selectable. `paid` is written by the mark-paid flow with a
 *      verified tx hash; offering it in this menu would be a second route to a
 *      payout state that skips that evidence.
 */
import { describe, expect, it } from "vitest";

import { withdrawStatusSelectOptions } from "./ModalWithdraw";

const SETTABLE = ["approved", "rejected", "pending"];

describe("withdrawStatusSelectOptions", () => {
  it("offers exactly the three settable statuses for a pending row", () => {
    const options = withdrawStatusSelectOptions("pending");
    expect(options.map((o) => o.value)).toEqual(SETTABLE);
    // None of the real choices may be disabled, or the operator cannot act.
    expect(options.every((o) => !o.disabled)).toBe(true);
  });

  it("adds no extra entry when the current status is already offered", () => {
    for (const status of SETTABLE) {
      expect(withdrawStatusSelectOptions(status)).toHaveLength(3);
    }
    // Casing must not produce a duplicate row either.
    expect(withdrawStatusSelectOptions("APPROVED")).toHaveLength(3);
    expect(withdrawStatusSelectOptions("  Pending  ")).toHaveLength(3);
  });

  it("shows a paid row's status instead of rendering blank", () => {
    const options = withdrawStatusSelectOptions("paid");
    expect(options).toHaveLength(4);
    const current = options[3];
    expect(current.value).toBe("paid");
    expect(current.label).toBe("paid (current)");
  });

  it("never makes an unsettable status selectable", () => {
    // The load-bearing assertion: this is what stops the fix becoming a new
    // payout path that bypasses the mark-paid tx-hash requirement.
    for (const status of ["paid", "completed"]) {
      const appended = withdrawStatusSelectOptions(status).at(-1);
      expect(appended?.disabled).toBe(true);
    }
  });

  it("keeps the raw value so a padded legacy status still matches defaultValue", () => {
    const options = withdrawStatusSelectOptions("  Completed  ");
    const current = options.at(-1);
    // Raw for matching, trimmed only for display.
    expect(current?.value).toBe("  Completed  ");
    expect(current?.label).toBe("Completed (current)");
  });

  it("falls back to the three settable options when there is no status", () => {
    for (const value of ["", "   ", null, undefined, 42, {}]) {
      expect(withdrawStatusSelectOptions(value).map((o) => o.value)).toEqual(
        SETTABLE,
      );
    }
  });
});
