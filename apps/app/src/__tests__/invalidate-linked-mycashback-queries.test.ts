import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { resolveCustomerAccountResourceQueryKey } from "@mobile/account/customerAccountResourceQueryKey";
import { invalidateLinkedMyCashbackQueries } from "@mobile/account/invalidateLinkedMyCashbackQueries";

describe("invalidateLinkedMyCashbackQueries (#957)", () => {
  it("invalidates linked-account rows and walletMyCashback, not GoGoCash wallet", async () => {
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    const linkedKey = ["linkedMyCashbackAccounts", "https://api.test", "user-a"];
    const myCashbackKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check-my-cashback",
      regionCode: "TH",
      resourceId: "walletMyCashback",
      sessionScope: "user-a",
    });
    const walletKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/withdraw/check",
      regionCode: "TH",
      resourceId: "wallet",
      sessionScope: "user-a",
    });

    queryClient.setQueryData(linkedKey, [{ id: "1", masked: "***5678" }]);
    queryClient.setQueryData(myCashbackKey, { availableTHB: 100 });
    queryClient.setQueryData(walletKey, { netAmountTHB: 50 });

    await invalidateLinkedMyCashbackQueries(queryClient);

    const predicate = invalidateQueries.mock.calls[0]?.[0]?.predicate as
      | ((query: { queryKey: unknown }) => boolean)
      | undefined;

    expect(predicate?.({ queryKey: linkedKey })).toBe(true);
    expect(predicate?.({ queryKey: myCashbackKey })).toBe(true);
    expect(predicate?.({ queryKey: walletKey })).toBe(false);
  });
});
