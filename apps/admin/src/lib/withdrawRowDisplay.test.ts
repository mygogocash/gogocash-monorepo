import { describe, expect, it } from "vitest";

import type { DataWithdrawsList } from "@/types/api";

import { isSettledWithdrawStatus } from "./withdrawStatusFilter";
import {
  PAYOUT_DETAILS_EXPIRED_EXPLANATION,
  payoutDetailsClock,
  withdrawStatusLabel,
  withdrawStatusTextClass,
  withdrawWalletLabel,
} from "./withdrawRowDisplay";

const SETTLED_TONE = "text-green-600";
const PENDING_TONE = "text-yellow-600";
const ERROR_TONE = "text-red-600";

describe("withdrawWalletLabel", () => {
  it("labels a row carrying MyCashback ids as MCB, not GGC", () => {
    // The exact inversion that shipped: non-empty printed "GGC", so a GGC+MCB
    // pair read as two MyCashback requests to the operator paying it out.
    expect(withdrawWalletLabel(["mcb_1"])).toBe("MCB");
    expect(withdrawWalletLabel(["mcb_1", "mcb_2"])).toBe("MCB");
    expect(withdrawWalletLabel(["mcb_1"])).not.toBe("GGC");
  });

  it("labels the empty array the API writes for GoGoCash rows as GGC", () => {
    expect(withdrawWalletLabel([])).toBe("GGC");
  });

  it("labels a legacy row missing the field as GGC", () => {
    // `mycashback_id` is optional: builds predating it omit the field. Without
    // the `?? 0` guard, `undefined > 0` is false and these fell through to the
    // MyCashback label.
    expect(withdrawWalletLabel(undefined)).toBe("GGC");
    expect(withdrawWalletLabel(null)).toBe("GGC");
  });
});

describe("withdrawStatusTextClass", () => {
  it("tones every settled status as settled, not as an error", () => {
    // `approved` is what the bank-transfer flow writes, `paid` is what
    // markWithdrawPaid writes, `completed` is the legacy spelling. Matching
    // `=== "approved"` exactly sent the last two to red, so a customer who WAS
    // paid appeared rejected to support.
    for (const status of ["approved", "paid", "completed"]) {
      expect(withdrawStatusTextClass(status)).toBe(SETTLED_TONE);
      expect(withdrawStatusTextClass(status)).not.toBe(ERROR_TONE);
    }
  });

  it("normalises padded and mixed-case settled values", () => {
    expect(withdrawStatusTextClass(" Paid ")).toBe(SETTLED_TONE);
    expect(withdrawStatusTextClass("COMPLETED")).toBe(SETTLED_TONE);
  });

  it("tones pending as pending, padding and case included", () => {
    expect(withdrawStatusTextClass("pending")).toBe(PENDING_TONE);
    expect(withdrawStatusTextClass(" Pending ")).toBe(PENDING_TONE);
  });

  it("tones awaiting_payout_details as a hold, not settled or rejected", () => {
    const tone = withdrawStatusTextClass("awaiting_payout_details");
    expect(tone).toBe("text-orange-600");
    expect(tone).not.toBe(SETTLED_TONE);
    expect(tone).not.toBe(ERROR_TONE);
  });

  it("reserves the error tone for an actual rejection", () => {
    expect(withdrawStatusTextClass("rejected")).toBe(ERROR_TONE);
    expect(withdrawStatusTextClass("REJECTED")).toBe(ERROR_TONE);
  });

  // #3113: the money came back to the member's balance. It is not a refusal
  // and not a payout, so it gets its own tone rather than borrowing either.
  it("tones a returned transfer distinctly from settled, pending and rejected", () => {
    const tone = withdrawStatusTextClass(" Returned ");
    expect(tone).toBe("text-brand-700 dark:text-brand-400");
    expect(tone).not.toBe(ERROR_TONE);
    expect(tone).not.toBe(SETTLED_TONE);
  });

  it("keeps a genuinely unknown status neutral rather than red or green", () => {
    // An unrecognised value is not a rejection, and must not borrow the colour
    // of a settled payout either.
    for (const status of ["processing", "aproved", "", "  ", undefined, null]) {
      const tone = withdrawStatusTextClass(status);
      expect(tone).not.toBe(ERROR_TONE);
      expect(tone).not.toBe(SETTLED_TONE);
      expect(tone).not.toBe(PENDING_TONE);
      expect(tone).toContain("text-gray-");
      // The muted branch is the one shade that needs a dark twin to stay
      // legible on the dark grid.
      expect(tone).toContain("dark:text-");
    }
  });

  it("greens exactly the statuses isSettledWithdrawStatus accepts", () => {
    // The predicate is the single source of truth (it mirrors
    // WITHDRAW_SETTLED_STATUSES in the API). This pins the colour to it so the
    // two cannot drift apart again.
    for (const status of [
      "approved",
      "paid",
      "completed",
      " Paid ",
      "pending",
      "rejected",
      "processing",
      "",
      undefined,
    ]) {
      expect(withdrawStatusTextClass(status) === SETTLED_TONE).toBe(
        isSettledWithdrawStatus(status),
      );
    }
  });
});

describe("withdrawStatusLabel (#3473)", () => {
  it("reads a rejection the expiry job wrote as Expired", () => {
    expect(withdrawStatusLabel("rejected", "payout_details_expired")).toBe(
      "Expired",
    );
    expect(withdrawStatusLabel(" REJECTED ", "payout_details_expired")).toBe(
      "Expired",
    );
  });

  it("keeps every other rejection and status as stored", () => {
    expect(withdrawStatusLabel("rejected")).toBe("rejected");
    expect(withdrawStatusLabel("rejected", undefined)).toBe("rejected");
    expect(
      withdrawStatusLabel("awaiting_payout_details", "payout_details_expired"),
    ).toBe("awaiting_payout_details");
    expect(withdrawStatusLabel("paid")).toBe("paid");
    expect(withdrawStatusLabel(undefined)).toBe("");
  });

  it("carries the one-line explanation shown for an ended request", () => {
    expect(PAYOUT_DETAILS_EXPIRED_EXPLANATION).toBe(
      "Ended automatically: the member did not update their bank details within 15 days. The full amount is back in their balance.",
    );
  });
});

describe("the rejection code is typed from the contracts (#3473)", () => {
  it("refuses a code the contracts list does not carry", () => {
    type Code = DataWithdrawsList["rejection_code"];
    // @ts-expect-error a code outside the contracts list must not typecheck
    const notAContractCode: Code = "payout_details_expird";
    expect(notAContractCode).toBe("payout_details_expird");
  });
});

describe("payoutDetailsClock (#3473)", () => {
  // The ask is a local time, as the admin prints it; the deadline is stored.
  const asked = new Date(2026, 9, 13, 20, 10);
  // Due 29 Oct 00:00 Bangkok, so the member's last day is 28 Oct.
  const due = "2026-10-28T17:00:00.000Z";

  it.each([
    ["2026-10-14T03:00:00.000Z", "Expires in 14 days"],
    ["2026-10-27T03:00:00.000Z", "Expires in 1 day"],
    ["2026-10-28T10:00:00.000Z", "Expires today"],
    ["2026-10-28T16:59:59.999Z", "Expires today"],
    ["2026-10-28T17:00:00.000Z", "Deadline passed"],
  ])("given now %s > then %s, to the stored last day", (now, countdown) => {
    expect(
      payoutDetailsClock(
        {
          payout_correction_requested_at: asked,
          payout_correction_expires_at: due,
        },
        new Date(now),
      ),
    ).toEqual({
      asked: "13/10/2026 20:10",
      askedDay: "13/10/2026",
      deadline: { lastDay: "28/10/2026", countdown },
    });
  });

  it("reads the last day on the Bangkok calendar, not the UTC date", () => {
    // 25 Nov 03:00 in Bangkok is still 24 Nov in UTC.
    expect(
      payoutDetailsClock(
        { payout_correction_expires_at: "2026-11-24T20:00:00.000Z" },
        new Date("2026-11-20T03:00:00.000Z"),
      ),
    ).toEqual({
      asked: null,
      askedDay: null,
      deadline: { lastDay: "25/11/2026", countdown: "Expires in 5 days" },
    });
  });

  it("given an ask but no stored deadline > then the ask and no date, never the ask plus 15 days", () => {
    const now = new Date("2026-10-14T03:00:00.000Z");
    expect(
      payoutDetailsClock({ payout_correction_requested_at: asked }, now),
    ).toEqual({
      asked: "13/10/2026 20:10",
      askedDay: "13/10/2026",
      deadline: null,
    });
    // An unreadable stored value counts as none.
    expect(
      payoutDetailsClock(
        {
          payout_correction_requested_at: asked,
          payout_correction_expires_at: "not a date",
        },
        now,
      )?.deadline,
    ).toBeNull();
  });

  it("given neither an ask nor a deadline > then nothing", () => {
    expect(payoutDetailsClock({})).toBeNull();
    expect(
      payoutDetailsClock({
        payout_correction_requested_at: null,
        payout_correction_expires_at: null,
      }),
    ).toBeNull();
  });
});
