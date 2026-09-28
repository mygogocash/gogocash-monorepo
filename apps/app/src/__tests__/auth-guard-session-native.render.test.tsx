import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * React Native defines a global `window` (Libraries/Core/setUpGlobals.js), so
 * `typeof window !== "undefined"` is true on iOS and Android too. The guard
 * must not treat that as "web": on a phone there is no synchronous session,
 * and answering { ready: true, isAuthed: false } on the first render makes
 * /wallet (the v2 Activity tab), /wallet/support, /wallet/updates, /favorite
 * and /welcome redirect a signed-in member to /login, which then bounces them
 * back to Home.
 */
const platform = vi.hoisted(() => ({ OS: "android" as string }));
const store = vi.hoisted(() => ({ session: null as null | { access_token: string } }));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, get OS() { return platform.OS; } } };
});

vi.mock("@mobile/auth/session", () => ({
  clearMobileAppSession: vi.fn(async () => undefined),
  createAvailableSessionStore: vi.fn(async () => ({ getSession: async () => store.session })),
  readWebSessionSync: vi.fn(() => {
    // Native: `window` exists but has no localStorage, exactly like RN.
    if (platform.OS !== "web") return null;
    return store.session;
  }),
  subscribeMobileSessionChange: vi.fn(() => () => undefined),
  summarizeTeardownCauses: vi.fn(() => undefined),
}));

vi.mock("@mobile/config/env", () => ({ getMobileEnv: () => ({ accountDataSource: "backend" }) }));
vi.mock("@mobile/observability/client", () => ({ captureHandledException: vi.fn() }));

import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";

afterEach(() => {
  platform.OS = "android";
  store.session = null;
});

describe("useAuthGuardSession on native (window is defined by React Native)", () => {
  it("given a signed-in member on android > then it is not ready before the async read and never reports signed out", async () => {
    platform.OS = "android";
    store.session = { access_token: "real-token" };
    const seen: Array<{ isAuthed: boolean; ready: boolean }> = [];
    const { result } = renderHook(() => {
      const state = useAuthGuardSession();
      seen.push(state);
      return state;
    });
    expect(seen[0]).toEqual({ isAuthed: false, ready: false });
    await waitFor(() => expect(result.current).toEqual({ isAuthed: true, ready: true }));
    expect(seen.some((s) => s.ready && !s.isAuthed)).toBe(false);
  });

  it("given a signed-out device on ios > then it settles to ready and signed out after the async read", async () => {
    platform.OS = "ios";
    store.session = null;
    const { result } = renderHook(() => useAuthGuardSession());
    expect(result.current).toEqual({ isAuthed: false, ready: false });
    await waitFor(() => expect(result.current).toEqual({ isAuthed: false, ready: true }));
  });

  it("given the web > then the first render is already authoritative from localStorage", () => {
    platform.OS = "web";
    store.session = { access_token: "real-token" };
    const { result } = renderHook(() => useAuthGuardSession());
    expect(result.current).toEqual({ isAuthed: true, ready: true });
  });
});
