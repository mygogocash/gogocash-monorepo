import { describe, expect, it } from "vitest";

import {
  mapWithdrawClientFailure,
  mapWithdrawFormError,
  WITHDRAW_CLIENT_FAILURE_REASON,
} from "@mobile/analytics/withdrawTelemetry";

describe("mapWithdrawFormError", () => {
  it("given null/empty > then null (no emit)", () => {
    expect(mapWithdrawFormError(null)).toBeNull();
    expect(mapWithdrawFormError(undefined)).toBeNull();
    expect(mapWithdrawFormError("")).toBeNull();
  });

  it("given invalid amount > then form_error only (no block)", () => {
    expect(
      mapWithdrawFormError("Please enter a valid withdrawal amount."),
    ).toEqual({
      field_name: "amount",
      error_type: "invalid_amount",
    });
  });

  it("given min floor > then form_error + withdraw_blocked min_amount", () => {
    expect(mapWithdrawFormError("Minimum withdrawal is {min} THB.")).toEqual({
      field_name: "amount",
      error_type: "min_amount",
      block_reason: "min_amount",
    });
  });

  it("given insufficient balance > then form_error + withdraw_blocked risk", () => {
    expect(mapWithdrawFormError("Insufficient available balance.")).toEqual({
      field_name: "amount",
      error_type: "insufficient_balance",
      block_reason: "risk",
    });
  });

  it("given no payout method > then form_error on method field", () => {
    expect(
      mapWithdrawFormError(
        "Select a payout method before confirming withdrawal.",
      ),
    ).toEqual({
      field_name: "method",
      error_type: "no_method",
    });
  });

  it("never returns amount or account number fields", () => {
    const mapped = mapWithdrawFormError("Insufficient available balance.");
    expect(mapped).not.toHaveProperty("amount");
    expect(mapped).not.toHaveProperty("account_number");
    expect(JSON.stringify(mapped)).not.toMatch(/\d{6,}/);
  });
});

describe("mapWithdrawClientFailure", () => {
  it("maps invalid confirmation / session / network to fixed enums", () => {
    expect(
      mapWithdrawClientFailure(
        new Error("The withdrawal API returned an invalid confirmation."),
      ),
    ).toBe(WITHDRAW_CLIENT_FAILURE_REASON.INVALID_CONFIRMATION);
    expect(
      mapWithdrawClientFailure(
        new Error(
          "The signed-in account changed before withdrawal submission.",
        ),
      ),
    ).toBe(WITHDRAW_CLIENT_FAILURE_REASON.SESSION_CHANGED);
    expect(
      mapWithdrawClientFailure(
        new Error("No mobile session store is available."),
      ),
    ).toBe(WITHDRAW_CLIENT_FAILURE_REASON.NO_SESSION);
    expect(mapWithdrawClientFailure(new TypeError("Failed to fetch"))).toBe(
      WITHDRAW_CLIENT_FAILURE_REASON.NETWORK,
    );
  });

  it("given unknown error > then unknown (never free text)", () => {
    expect(mapWithdrawClientFailure(new Error("admin said: bad vibes"))).toBe(
      WITHDRAW_CLIENT_FAILURE_REASON.UNKNOWN,
    );
  });
});
