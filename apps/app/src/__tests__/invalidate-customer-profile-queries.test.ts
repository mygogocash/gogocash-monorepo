import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { invalidateCustomerProfileQueries } from "@mobile/account/invalidateCustomerProfileQueries";
import { resolveCustomerAccountResourceQueryKey } from "@mobile/account/customerAccountResourceQueryKey";

describe("invalidateCustomerProfileQueries", () => {
  it("invalidates only profile customer-account-resource queries", async () => {
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    const profileKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });
    const walletKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check",
      regionCode: "TH",
      resourceId: "wallet",
      sessionScope: "user-a",
    });

    await invalidateCustomerProfileQueries(queryClient);

    const predicate = invalidateQueries.mock.calls[0]?.[0]?.predicate as
      | ((query: { queryKey: unknown }) => boolean)
      | undefined;

    expect(predicate?.({ queryKey: profileKey })).toBe(true);
    expect(predicate?.({ queryKey: walletKey })).toBe(false);
  });
});
