import { describe, expect, it } from "vitest";

import { ApiError } from "@mobile/api/client";
import {
  WITHDRAW_COMMAND_ALREADY_SETTLED_CODE,
  isStaleWithdrawCommandError,
} from "@mobile/withdraw/staleWithdrawCommand";

describe("isStaleWithdrawCommandError", () => {
  // #1351. The stored idempotency key is keyed by a hash of the withdrawal
  // EFFECT (bank + account + amount), so it is reused every time the customer
  // withdraws the same amount to the same account, and is only cleared once a
  // response is confirmed. One lost response strands that key forever.
  //
  // The server now refuses to replay a key bound to an already-settled
  // withdrawal instead of answering with a phantom success. Without this
  // detector the client would surface that 409 and keep the stale key, so every
  // future withdrawal of the same amount to the same account would 409 again —
  // the customer would be permanently unable to repeat a withdrawal they had
  // made once before.
  it("isStaleWithdrawCommandError > given the server's already-settled conflict > then it is recognised as a stale stored key", () => {
    const error = new ApiError(
      "This withdrawal request was already completed. Start a new withdrawal to send another payout.",
      409,
      WITHDRAW_COMMAND_ALREADY_SETTLED_CODE,
    );
    expect(isStaleWithdrawCommandError(error)).toBe(true);
  });

  it("isStaleWithdrawCommandError > given an effect-mismatch conflict > then it is NOT treated as stale", () => {
    // A mismatched hash means the key describes different money. Discarding it
    // would let the client mint a fresh key and book a SECOND payout, which is
    // the exact failure idempotency exists to prevent.
    const error = new ApiError(
      "bound to a different withdrawal",
      409,
      "IDEMPOTENCY_KEY_EFFECT_MISMATCH",
    );
    expect(isStaleWithdrawCommandError(error)).toBe(false);
  });

  it.each([
    ["a 409 with no code", new ApiError("conflict", 409)],
    [
      "a 500 carrying the code",
      new ApiError("boom", 500, WITHDRAW_COMMAND_ALREADY_SETTLED_CODE),
    ],
    ["a non-ApiError", new Error(WITHDRAW_COMMAND_ALREADY_SETTLED_CODE)],
    ["a null", null],
  ])(
    "isStaleWithdrawCommandError > given %s > then it is NOT treated as stale",
    (_label, error) => {
      expect(isStaleWithdrawCommandError(error)).toBe(false);
    },
  );
});
