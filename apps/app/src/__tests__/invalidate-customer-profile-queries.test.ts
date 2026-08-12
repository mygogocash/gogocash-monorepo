import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import {
  cancelCustomerProfileQueriesForIdentity,
  invalidateCustomerProfileQueries,
  invalidateCustomerProfileQueriesForIdentity,
  setCustomerProfileQueryData,
} from "@mobile/account/invalidateCustomerProfileQueries";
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
      ((query: { queryKey: unknown }) => boolean) | undefined;

    expect(predicate?.({ queryKey: profileKey })).toBe(true);
    expect(predicate?.({ queryKey: walletKey })).toBe(false);
  });

  it("updates only the initiating account profile cache", () => {
    const queryClient = new QueryClient();
    const profileAKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });
    const profileBKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-b",
    });
    const oldA = { _id: "user-a", provider: "phone", username: "Old A" };
    const oldB = { _id: "user-b", provider: "phone", username: "Old B" };
    const updatedA = {
      _id: "user-a",
      provider: "phone",
      username: "Updated A",
    };
    queryClient.setQueryData(profileAKey, oldA);
    queryClient.setQueryData(profileBKey, oldB);

    setCustomerProfileQueryData(
      queryClient,
      { accessToken: "token-a", accountId: "user-a" },
      updatedA,
    );

    expect(queryClient.getQueryData(profileAKey)).toEqual(updatedA);
    expect(queryClient.getQueryData(profileBKey)).toEqual(oldB);
  });

  it("refuses to cache a response whose id differs from the initiating account", () => {
    const queryClient = new QueryClient();
    const profileAKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });
    const oldA = { _id: "user-a", provider: "phone", username: "Old A" };
    queryClient.setQueryData(profileAKey, oldA);

    setCustomerProfileQueryData(
      queryClient,
      { accessToken: "token-a", accountId: "user-a" },
      { _id: "user-b", provider: "phone", username: "Wrong owner" },
    );

    expect(queryClient.getQueryData(profileAKey)).toEqual(oldA);
  });

  it("keeps a late pre-save profile read from replacing the saved response", async () => {
    const queryClient = new QueryClient();
    const profileAKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });
    const oldA = { _id: "user-a", provider: "phone", username: "Old A" };
    const updatedA = {
      _id: "user-a",
      provider: "phone",
      username: "Updated A",
    };
    let releaseOldRead: () => void = () => undefined;
    const oldRead = queryClient
      .fetchQuery({
        queryFn: () =>
          new Promise<typeof oldA>((resolve) => {
            releaseOldRead = () => resolve(oldA);
          }),
        queryKey: profileAKey,
      })
      .catch(() => undefined);
    await Promise.resolve();

    await cancelCustomerProfileQueriesForIdentity(queryClient, {
      accessToken: "token-a",
      accountId: "user-a",
    });
    setCustomerProfileQueryData(
      queryClient,
      { accessToken: "token-a", accountId: "user-a" },
      updatedA,
    );
    releaseOldRead();
    await oldRead;

    expect(queryClient.getQueryData(profileAKey)).toEqual(updatedA);
  });

  it("invalidates only the stale mutation owner's profile cache", async () => {
    const queryClient = new QueryClient();
    const profileAKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });
    const profileBKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api.test",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-b",
    });
    queryClient.setQueryData(profileAKey, {
      _id: "user-a",
      provider: "phone",
    });
    queryClient.setQueryData(profileBKey, {
      _id: "user-b",
      provider: "phone",
    });

    await invalidateCustomerProfileQueriesForIdentity(queryClient, {
      accessToken: "token-a",
      accountId: "user-a",
    });

    expect(queryClient.getQueryState(profileAKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(profileBKey)?.isInvalidated).toBe(false);
  });
});
