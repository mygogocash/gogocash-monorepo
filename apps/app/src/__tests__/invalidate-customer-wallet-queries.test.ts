import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { invalidateCustomerWalletQueries } from "@mobile/account/invalidateCustomerWalletQueries";
import { resolveCustomerAccountResourceQueryKey } from "@mobile/account/customerAccountResourceQueryKey";

describe("invalidateCustomerWalletQueries", () => {
  it("invalidateCustomerWalletQueries > given money-path refresh > then invalidates wallet + list-check + MyCashback", async () => {
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    const walletKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check",
      regionCode: "TH",
      resourceId: "wallet",
      sessionScope: "user-a",
    });
    const txKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/list-check",
      regionCode: "TH",
      resourceId: "walletTransactions",
      sessionScope: "user-a",
    });
    const mcbKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check-my-cashback",
      regionCode: "TH",
      resourceId: "walletMyCashback",
      sessionScope: "user-a",
    });
    const profileKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });

    queryClient.setQueryData(walletKey, { netAmountTHB: 1000 });
    queryClient.setQueryData(txKey, { allConversions: [], withdrawList: [] });
    queryClient.setQueryData(mcbKey, { availableTHB: 1 });
    queryClient.setQueryData(profileKey, { name: "Demo" });

    await invalidateCustomerWalletQueries(queryClient);

    const predicate = invalidateQueries.mock.calls[0]?.[0]?.predicate as
      | ((query: { queryKey: unknown }) => boolean)
      | undefined;

    expect(predicate?.({ queryKey: walletKey })).toBe(true);
    expect(predicate?.({ queryKey: txKey })).toBe(true);
    expect(predicate?.({ queryKey: mcbKey })).toBe(true);
    expect(predicate?.({ queryKey: profileKey })).toBe(false);
  });
});
