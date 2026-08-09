import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const focusHarness = vi.hoisted(() => ({
  callback: null as null | (() => void | (() => void)),
}));
const fetchSocialLinkState = vi.hoisted(() => vi.fn());
const sessionHarness = vi.hoisted(() => ({
  current: {
    _id: "member-1",
    access_token: "backend-token",
  },
}));

vi.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    focusHarness.callback = callback;
  },
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => sessionHarness.current,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    clearSession: vi.fn(),
    getSession: async () => sessionHarness.current,
    setSession: vi.fn(),
  }),
}));

vi.mock("@mobile/auth/socialLinkClient", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@mobile/auth/socialLinkClient")>();
  return {
    ...original,
    fetchSocialLinkState,
    linkFirebaseSocialAccount: vi.fn(),
    linkLineAccount: vi.fn(),
    linkTelegramAccount: vi.fn(),
    unlinkSocialAccount: vi.fn(),
  };
});

import { useSocialLinks } from "@mobile/account/useSocialLinks";

const unlinked = {
  canUnlink: { facebook: false, google: false, line: false, telegram: false },
  links: { facebook: false, google: false, line: false, telegram: false },
};
const googleLinked = {
  canUnlink: { facebook: false, google: false, line: false, telegram: false },
  links: { facebook: false, google: true, line: false, telegram: false },
};

async function focusRoute() {
  await act(async () => {
    focusHarness.callback?.();
  });
}

describe("useSocialLinks focus revalidation", () => {
  beforeEach(() => {
    focusHarness.callback = null;
    fetchSocialLinkState.mockReset();
    sessionHarness.current = {
      _id: "member-1",
      access_token: "backend-token",
    };
  });

  it("re-reads server truth every time Profile regains focus", async () => {
    fetchSocialLinkState
      .mockResolvedValueOnce(unlinked)
      .mockResolvedValueOnce(googleLinked);
    const { result } = renderHook(() => useSocialLinks());

    await focusRoute();
    await waitFor(() => expect(fetchSocialLinkState).toHaveBeenCalledTimes(1));
    expect(result.current.state.links.google).toBe(false);

    await focusRoute();
    await waitFor(() => expect(fetchSocialLinkState).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.state.links.google).toBe(true));
  });

  it("clears the previous member's status and fetches with the new account session", async () => {
    fetchSocialLinkState
      .mockResolvedValueOnce(googleLinked)
      .mockResolvedValueOnce(unlinked);
    const { result, rerender } = renderHook(() => useSocialLinks());

    await focusRoute();
    await waitFor(() => expect(result.current.state.links.google).toBe(true));

    sessionHarness.current = {
      _id: "member-2",
      access_token: "backend-token-2",
    };
    rerender();
    await waitFor(() => expect(result.current.state.links.google).toBe(false));

    await focusRoute();
    await waitFor(() => expect(fetchSocialLinkState).toHaveBeenCalledTimes(2));
    expect(fetchSocialLinkState).toHaveBeenLastCalledWith({
      apiUrl: "https://api.test",
      backendAccessToken: "backend-token-2",
    });
  });
});
