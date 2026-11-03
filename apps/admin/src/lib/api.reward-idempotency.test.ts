// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const axiosMock = vi.hoisted(() => ({
  request: vi.fn(),
  isAxiosError: vi.fn(),
}));

vi.mock("axios", () => ({
  default: Object.assign(axiosMock.request, {
    isAxiosError: axiosMock.isAxiosError,
  }),
}));

describe("apiClient reward idempotency", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    axiosMock.request.mockResolvedValue({ data: { conversion_id: 1 } });
    axiosMock.isAxiosError.mockReturnValue(false);
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_API_URL;
    vi.clearAllMocks();
  });

  it("requires and sends the stable Idempotency-Key header", async () => {
    const { apiClient } = await import("./api");
    const body = {
      reward_type: "Manual quest grant",
      reward_amount: 75,
      reward_currency: "THB",
      user: "+66812345678",
    };

    await apiClient.createConversionReward(
      body,
      "admin-reward:018f30f2-6bea-7b7e-8df7-1a2b3c4d5e6f",
      "admin-1",
    );

    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/backend/withdraw/create-conversion-reward",
        method: "POST",
        data: body,
        headers: expect.objectContaining({
          "Idempotency-Key":
            "admin-reward:018f30f2-6bea-7b7e-8df7-1a2b3c4d5e6f",
          "X-Expected-Admin-Id": "admin-1",
        }),
      }),
    );
  });

  it.each(["", "has spaces", "x".repeat(129)])(
    "rejects malformed command key %j before transport",
    async (key) => {
      const { apiClient } = await import("./api");

      await expect(
        apiClient.createConversionReward(
          {
            reward_type: "Manual quest grant",
            reward_amount: 75,
            reward_currency: "THB",
            user: "+66812345678",
          },
          key,
          "admin-1",
        ),
      ).rejects.toThrow(/valid Idempotency-Key/i);
      expect(axiosMock.request).not.toHaveBeenCalled();
    },
  );

  it("rejects a missing expected admin before transport", async () => {
    const { apiClient } = await import("./api");

    await expect(
      apiClient.createConversionReward(
        {
          reward_type: "Manual quest grant",
          reward_amount: 75,
          reward_currency: "THB",
          user: "507f1f77bcf86cd799439011",
        },
        "admin-reward:018f30f2-6bea-7b7e-8df7-1a2b3c4d5e6f",
        "",
      ),
    ).rejects.toThrow(/bound to the signed-in admin/i);
    expect(axiosMock.request).not.toHaveBeenCalled();
  });

  it("sends the quest prize credit's whole body, its reason included, with both headers (#4368)", async () => {
    const { apiClient } = await import("./api");
    const key =
      "legacy:quest:665f0c0ffee0000000000001:rank:1:user:665f0c0ffee0000000000002";
    const body = {
      quest_id: "665f0c0ffee0000000000001",
      rank: 1,
      user: "665f0c0ffee0000000000002",
      expected_amount: 1200,
      expected_currency: "THB",
      reason: "Paid by hand after the board fix",
    };

    await apiClient.distributeQuestRank(body, key, "admin-1");

    expect(axiosMock.request).toHaveBeenCalledTimes(1);
    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/backend/withdraw/distribute-quest-rank",
        method: "POST",
        data: body,
        headers: expect.objectContaining({
          "Idempotency-Key": key,
          "X-Expected-Admin-Id": "admin-1",
        }),
      }),
    );
  });
});
