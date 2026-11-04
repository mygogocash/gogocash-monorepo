/**
 * The dashboard activity feed showed a legacy `completed` withdrawal in the
 * REJECTED colour: one shared mapper served both row types and its inline
 * `approved || paid` disjunction never learned the third settled spelling. An
 * operator scanning the feed saw a payout that had actually left GoGoCash
 * presented as a failure.
 *
 * These assert the mapping only — the two colour functions are pure, so they are
 * testable without mounting the component (which needs a next-auth session and
 * `useApi`). What binds them to the rendered output is the call sites: the
 * conversion row passes `conversion_status` and the withdrawal row passes
 * `status`, which is exactly the distinction the split exists to preserve.
 */
import { describe, expect, it } from "vitest";

import {
  conversionStatusColor,
  withdrawalStatusColor,
  withdrawalStatusText,
} from "./RecentActivity";

describe("withdrawalStatusText (#3473)", () => {
  it("reads a request the expiry job ended as Expired, and every other status as stored", () => {
    expect(
      withdrawalStatusText({
        status: "rejected",
        rejection_code: "payout_details_expired",
      }),
    ).toBe("Expired");
    expect(withdrawalStatusText({ status: "rejected" })).toBe("rejected");
    expect(withdrawalStatusText({ status: "" })).toBe("—");
  });
});

describe("withdrawalStatusColor", () => {
  it("shows every settled spelling as success, including legacy completed", () => {
    // `completed` is the regression. `approved` and `paid` were already correct
    // and are here so a future narrowing cannot pass by only keeping one.
    expect(withdrawalStatusColor("approved")).toBe("success");
    expect(withdrawalStatusColor("paid")).toBe("success");
    expect(withdrawalStatusColor("completed")).toBe("success");
  });

  it("survives the padding and casing legacy rows actually carry", () => {
    expect(withdrawalStatusColor("  COMPLETED  ")).toBe("success");
    expect(withdrawalStatusColor(" Paid")).toBe("success");
    expect(withdrawalStatusColor("Pending ")).toBe("warning");
  });

  it("keeps pending amber and rejected red", () => {
    expect(withdrawalStatusColor("pending")).toBe("warning");
    expect(withdrawalStatusColor("rejected")).toBe("error");
  });

  it("does not claim a payout arrived for an absent or unknown status", () => {
    // Deliberately NOT "success": an unrecognised status is a data-quality
    // signal, and colouring it green would assert money left when nothing says
    // it did.
    for (const value of ["", "   ", "some_new_state", null, undefined]) {
      expect(withdrawalStatusColor(value)).toBe("error");
    }
  });
});

describe("conversionStatusColor", () => {
  it("folds the affiliate paid spelling into approved", () => {
    // Networks report a settled commission as `paid`; GoGoCash stores `approved`.
    expect(conversionStatusColor("approved")).toBe("success");
    expect(conversionStatusColor("paid")).toBe("success");
    expect(conversionStatusColor("  PAID  ")).toBe("success");
  });

  it("keeps pending amber and rejected red", () => {
    expect(conversionStatusColor("pending")).toBe("warning");
    expect(conversionStatusColor("rejected")).toBe("error");
  });

  it("does NOT treat completed as a conversion success", () => {
    // The point of splitting the mappers. `completed` is withdraw-only
    // vocabulary; widening the shared helper would have made it a recognised
    // conversion status, which no writer produces and no reader should imply.
    expect(conversionStatusColor("completed")).toBe("error");
  });
});
