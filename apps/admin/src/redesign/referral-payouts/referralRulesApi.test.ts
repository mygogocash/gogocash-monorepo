/**
 * The rule line's read (#4196): the rate and limit the payout engine runs on,
 * from the open GET /point/referral-programme, never the fee record alone.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: http }));

import { getLiveReferralRules } from "./referralRulesApi";

afterEach(() => {
  vi.clearAllMocks();
});

describe("getLiveReferralRules", () => {
  it("reads the engine's own settings", async () => {
    http.get.mockResolvedValue({
      data: {
        referral_bonus_percent: 10,
        inviter_max_conversions: 10,
        friend_purchase_window_days: 90,
        referral_bonus_enabled: true,
        copy: {},
      },
    });
    await expect(getLiveReferralRules()).resolves.toEqual({
      rate: 10,
      maxConversions: 10,
    });
    expect(http.get).toHaveBeenCalledWith("/point/referral-programme");
  });

  it("an answer without the numbers gives none", async () => {
    http.get.mockResolvedValue({ data: null });
    await expect(getLiveReferralRules()).resolves.toEqual({
      rate: null,
      maxConversions: null,
    });
  });
});
