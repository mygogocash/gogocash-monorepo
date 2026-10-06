import { describe, expect, it, vi } from "vitest";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";

/*
 * Contract v0 §7: a Solana rail refusal carries a few coded extras the app
 * needs to act on (the active withdrawal to jump to, the amount bounds, the
 * unavailable reason). The server filter validates them; the client validates
 * them again and copies only the allowlisted names, and only for SOLANA_*
 * codes, so no other route's ApiError changes shape.
 */

function createSessionStore(): MobileSessionStore {
  return {
    clearSessionIfAccessTokenMatches: vi.fn(async () => false),
    getSession: vi.fn(async () => ({
      access_token: "mobile-token",
      email: "tester@gogocash.co",
      username: "tester",
    })),
    setSession: vi.fn(),
    clearSession: vi.fn(async () => undefined),
    updateSessionIfAccessTokenMatches: vi.fn(async () => false),
  };
}

function refuse(status: number, body: Record<string, unknown>) {
  return createMobileApiClient({
    baseUrl: "https://api-staging.gogocash.co",
    fetchImpl: vi.fn(async () => Response.json(body, { status })),
    sessionStore: createSessionStore(),
  })
    .post("/withdraw/solana/challenge", { amount: "100.00" })
    .catch((caught: unknown) => caught);
}

describe("ApiError details for Solana rail refusals (contract v0 §7.2)", () => {
  it("copies active_withdrawal_id from a 409 SOLANA_ACTIVE_CLAIM", async () => {
    const error = await refuse(409, {
      statusCode: 409,
      code: "SOLANA_ACTIVE_CLAIM",
      message: "An active claim exists",
      active_withdrawal_id: "cddbbad6db231771bc0060be",
    });
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).details).toEqual({
      active_withdrawal_id: "cddbbad6db231771bc0060be",
    });
  });

  it("copies the amount reason and both bounds as decimal strings", async () => {
    const error = (await refuse(400, {
      code: "SOLANA_AMOUNT_OUT_OF_RANGE",
      message: "out of range",
      reason: "below_minimum",
      min_payout_atomic: "1000000",
      max_payout_atomic: "5000000",
    })) as ApiError;
    expect(error.details).toEqual({
      reason: "below_minimum",
      min_payout_atomic: "1000000",
      max_payout_atomic: "5000000",
    });
  });

  it("copies unavailable_reason and withdrawal_id", async () => {
    const paused = (await refuse(503, {
      code: "SOLANA_RAIL_UNAVAILABLE",
      message: "paused",
      unavailable_reason: "paused",
    })) as ApiError;
    expect(paused.details).toEqual({ unavailable_reason: "paused" });

    const unknown = (await refuse(503, {
      code: "SOLANA_OUTCOME_UNKNOWN",
      message: "unknown",
      withdrawal_id: "cddbbad6db231771bc0060be",
    })) as ApiError;
    expect(unknown.details).toEqual({
      withdrawal_id: "cddbbad6db231771bc0060be",
    });
  });

  it("drops every extra that fails validation and every unlisted field", async () => {
    const error = (await refuse(409, {
      code: "SOLANA_ACTIVE_CLAIM",
      message: "x",
      active_withdrawal_id: "CDDBBAD6DB231771BC0060BE",
      withdrawal_id: "not-an-id",
      reason: "<script>",
      min_payout_atomic: "01",
      max_payout_atomic: -5,
      unavailable_reason: "offline",
      recipient: "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4",
    })) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.details).toBeUndefined();
  });

  it("never attaches details to a non-Solana code, even with the same field names", async () => {
    const error = (await refuse(409, {
      code: "WITHDRAW_METHOD_DUPLICATE",
      message: "dup",
      withdrawal_id: "cddbbad6db231771bc0060be",
      reason: "below_minimum",
    })) as ApiError;
    expect(error.code).toBe("WITHDRAW_METHOD_DUPLICATE");
    expect(error.details).toBeUndefined();
  });
});
