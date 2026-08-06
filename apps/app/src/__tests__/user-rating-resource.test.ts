import { describe, expect, it, vi } from "vitest";

import { createMobileApiClient } from "@mobile/api/client";
import {
  fetchUserRatingPayload,
  userRatingQueryKey,
} from "@mobile/rating/useUserRating";
import type { UserRatingResponse } from "@mobile/rating/types";

const requestIdentity = { accessToken: "secret-token-a", accountId: "user-a" };
const rating: UserRatingResponse = {
  score: 250,
  tier: "Silver",
  max_score: 1_000,
  points_to_next: 251,
  next_tier: "Gold",
  breakdown: {
    conversion_count: 5,
    total_spend: 8_000,
    referral_count: 1,
    account_age_days: 40,
    weighted_conversion: 62.5,
    weighted_spend: 62.5,
    weighted_referral: 62.5,
    weighted_age: 62.5,
    raw_total: 250,
    final_score: 250,
  },
  verification: {
    email_verified: true,
    phone_verified: false,
    profile_complete: true,
  },
  monthly: { spend: 1_200, transactions: 3 },
};

describe("user rating resource", () => {
  it("uses a non-secret account namespace for the private cache key", () => {
    const key = userRatingQueryKey("https://api.test", "user-a");

    expect(key).toEqual(["user-rating", "https://api.test", "user-a"]);
    expect(JSON.stringify(key)).not.toContain(requestIdentity.accessToken);
  });

  it("pins GET /user/rating to the initiating session identity", async () => {
    const get = vi.fn().mockResolvedValue(rating);

    await expect(
      fetchUserRatingPayload({ get }, requestIdentity),
    ).resolves.toEqual(rating);
    expect(get).toHaveBeenCalledWith("/user/rating", {
      expectedSessionIdentity: requestIdentity,
    });
  });

  it("rejects malformed rating payloads instead of caching private junk", async () => {
    const get = vi.fn().mockResolvedValue({ score: "250" });

    await expect(
      fetchUserRatingPayload({ get }, requestIdentity),
    ).resolves.toBeNull();
  });

  it("does not send account A's rating read after account B replaces it", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "https://api.test",
      fetchImpl,
      sessionStore: {
        clearSession: vi.fn(),
        getSession: vi.fn().mockResolvedValue({
          _id: "user-b",
          access_token: "token-b",
        }),
        setSession: vi.fn(),
      },
    });

    await expect(
      fetchUserRatingPayload(client, requestIdentity),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
