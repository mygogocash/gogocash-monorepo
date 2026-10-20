import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #2760 — with the API restarting, slow or refusing connections, the profile
// resource (which nearly every authenticated screen reads) must resolve to one
// of the states CustomerAccountResourceState renders, with a working retry,
// rather than hang on "loading" or hand a screen an absent profile to read.

const resourceMocks = vi.hoisted(() => ({
  getSharedMobileApiClient: vi.fn(),
  session: {
    _id: "user-a",
    access_token: "backend-user-a",
  },
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: resourceMocks.getSharedMobileApiClient,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => resourceMocks.session,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ region: "TH" }),
}));

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { ApiError, createMobileApiClient } from "@mobile/api/client";

const PROFILE = {
  _id: "user-a",
  email: "member@example.com",
  provider: "firebase",
};

function renderProfileResource(fetchImpl: typeof fetch) {
  const client = createMobileApiClient({
    baseUrl: "https://api-staging.gogocash.co",
    fetchImpl,
    requestTimeoutMs: 20,
    sessionStore: {
      clearSession: vi.fn(),
      getSession: vi.fn(async () => resourceMocks.session),
      setSession: vi.fn(),
    },
  });
  resourceMocks.getSharedMobileApiClient.mockResolvedValue(client);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);

  return renderHook(
    () =>
      useCustomerAccountResource({
        fixtureData: {},
        resourceId: "profile",
      }),
    { wrapper },
  );
}

describe("useCustomerAccountResource on a slow or unavailable API (#2760)", () => {
  beforeEach(() => {
    resourceMocks.getSharedMobileApiClient.mockReset();
  });

  it("given the profile request times out > resolves to offline, and retry recovers to ready", async () => {
    let answer = false;
    const fetchImpl = vi.fn(() =>
      answer
        ? Promise.resolve(Response.json(PROFILE))
        : new Promise<Response>(() => {}),
    ) as unknown as typeof fetch;

    const { result } = renderProfileResource(fetchImpl);

    await waitFor(() => {
      expect(result.current.status).toBe("offline");
    });
    expect(result.current.data).toBeNull();
    expect(result.current.error).toMatchObject({ code: "NETWORK_ERROR" });

    answer = true;
    await act(async () => {
      await result.current.retry();
    });

    await waitFor(() => {
      expect(result.current.status).toBe("ready");
    });
    expect(result.current.data).toMatchObject(PROFILE);
  });

  it("given the connection is refused > resolves to offline with no profile to read", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const { result } = renderProfileResource(fetchImpl);

    await waitFor(() => {
      expect(result.current.status).toBe("offline");
    });
    expect(result.current.data).toBeNull();
  });

  it("given a 5xx > resolves to error carrying the status", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ message: "Service Unavailable" }, { status: 503 }),
    ) as unknown as typeof fetch;

    const { result } = renderProfileResource(fetchImpl);

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect((result.current.error as ApiError).status).toBe(503);
  });

  it("given a 200 with an empty body mid-restart > resolves to error, never an absent profile marked ready", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("", { status: 200 }),
    ) as unknown as typeof fetch;

    const { result } = renderProfileResource(fetchImpl);

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });
    expect(result.current.data).toBeNull();
    expect(result.current.error).toMatchObject({
      code: "PROFILE_RESPONSE_MALFORMED",
    });
  });
});
