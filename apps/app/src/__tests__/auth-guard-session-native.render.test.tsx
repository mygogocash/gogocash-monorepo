import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * React Native defines a global `window`, so "is there a window?" does not mean
 * "this is the web". On a native build a guarded route that mounts while the
 * member is signed in (Wallet, Profile, Favourites…) must wait for the stored
 * session, not start out signed out: a signed-out first render sends the route
 * to /login, which the root navigator has already removed for a signed-in
 * member, so expo-router falls back to Home and the page never opens.
 */

// The render suite resolves react-native to its web build, where Platform.OS
// is "web"; pin it to iOS so the hook takes its native path.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "ios" } };
});

const storedSession = vi.fn<() => Promise<Record<string, unknown> | null>>();

vi.mock("@mobile/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/auth/session")>();
  return {
    ...actual,
    readWebSessionSync: () => null,
    createAvailableSessionStore: async () => ({
      clearSession: vi.fn(),
      getSession: storedSession,
    }),
    subscribeMobileSessionChange: () => () => {},
  };
});

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: "backend" }) };
});

const { useAuthGuardSession } = await import("@mobile/auth/useAuthGuardSession");

afterEach(() => {
  storedSession.mockReset();
});

describe("useAuthGuardSession on a native build", () => {
  it("given a signed-in member > before the stored session is read > then the guard is not ready yet (it does not report signed out)", async () => {
    let release: (session: Record<string, unknown>) => void = () => {};
    storedSession.mockReturnValue(new Promise((resolve) => (release = resolve)));

    const { result } = renderHook(() => useAuthGuardSession());

    expect(result.current).toEqual({ isAuthed: false, ready: false });

    await act(async () => {
      release({ access_token: "header.payload.signature", _id: "member-1" });
    });
    await waitFor(() => expect(result.current).toEqual({ isAuthed: true, ready: true }));
  });

  it("given no stored session > once read > then the guard is ready and signed out", async () => {
    storedSession.mockResolvedValue(null);

    const { result } = renderHook(() => useAuthGuardSession());

    await waitFor(() => expect(result.current).toEqual({ isAuthed: false, ready: true }));
  });
});
