import { afterEach, describe, expect, it, vi } from "vitest";

const { post, randomUUID } = vi.hoisted(() => ({
  post: vi.fn(async () => ({ id: "session-1" })),
  randomUUID: vi.fn(() => "3f0c9a7e-2b1d-4c6e-9a8b-7d6c5b4a3f2e"),
}));

vi.mock("expo-crypto", () => ({ randomUUID }));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.example.test" }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ post }),
}));

import { createCommerceCheckoutSession } from "@mobile/catalog/api";

const identity = { accessToken: "jwt-a", accountId: "account-a" };

describe("createCommerceCheckoutSession idempotency key", () => {
  afterEach(() => {
    post.mockClear();
    randomUUID.mockClear();
  });

  it("checkout session > given a new attempt > then the key comes from the CSPRNG uuid", async () => {
    const random = vi.spyOn(Math, "random");

    await createCommerceCheckoutSession(identity as never);

    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      "/commerce/checkout/session",
      { idempotency_key: "mobile-3f0c9a7e-2b1d-4c6e-9a8b-7d6c5b4a3f2e" },
      undefined,
      { expectedSessionIdentity: identity },
    );
    expect(random).not.toHaveBeenCalled();
    random.mockRestore();
  });

  it("checkout session > given the key > then it fits the server's 160-character limit", async () => {
    await createCommerceCheckoutSession(identity as never);

    const [, body] = post.mock.calls[0] as unknown as [string, { idempotency_key: string }];
    expect(body.idempotency_key.length).toBeLessThanOrEqual(160);
  });
});
