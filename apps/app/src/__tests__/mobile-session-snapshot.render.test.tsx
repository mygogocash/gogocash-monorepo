import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetMobileSessionSnapshotCacheForTests } from "@mobile/auth/mobileSessionSnapshotCache";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "@mobile/auth/sharedSessionStore";
import { notifyMobileSessionChange } from "@mobile/auth/session";

describe("useMobileSessionSnapshot", () => {
  afterEach(() => {
    resetSharedSessionStoreForTests();
    resetMobileSessionSnapshotCacheForTests();
  });

  it("keeps a newer account when an older SecureStore read resolves last", async () => {
    let resolveOldRead:
      | ((value: { access_token: string; username: string }) => void)
      | undefined;
    const oldRead = new Promise<{
      access_token: string;
      username: string;
    }>((resolve) => {
      resolveOldRead = resolve;
    });
    const getSession = vi
      .fn()
      .mockImplementationOnce(() => oldRead)
      .mockResolvedValueOnce({
        access_token: "backend-user-b",
        username: "User B",
      });
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession,
      setSession: vi.fn(async () => {}),
    }));

    const { result } = renderHook(() => useMobileSessionSnapshot());
    await waitFor(() => {
      expect(getSession).toHaveBeenCalledTimes(1);
    });

    act(() => {
      notifyMobileSessionChange();
    });
    await waitFor(() => {
      expect(result.current).toEqual({
        access_token: "backend-user-b",
        username: "User B",
      });
    });

    await act(async () => {
      resolveOldRead?.({
        access_token: "backend-user-a",
        username: "User A",
      });
      await oldRead;
    });

    expect(result.current).toEqual({
      access_token: "backend-user-b",
      username: "User B",
    });
  });

  it("given a native-unhydrated start > then a later hook instance reads the cached VN market immediately", async () => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({
        access_token: "backend-user-vn",
        market: "VN",
      })),
      setSession: vi.fn(async () => {}),
    }));

    const { result: first } = renderHook(() => ({
      hydrated: useMobileSessionHydrated(),
      session: useMobileSessionSnapshot(),
    }));
    expect(first.current.hydrated).toBe(false);
    expect(first.current.session).toBeNull();

    await waitFor(() => {
      expect(first.current.hydrated).toBe(true);
      expect(first.current.session).toEqual({
        access_token: "backend-user-vn",
        market: "VN",
      });
    });

    const { result: second } = renderHook(() => ({
      hydrated: useMobileSessionHydrated(),
      session: useMobileSessionSnapshot(),
    }));
    expect(second.current.hydrated).toBe(true);
    expect(second.current.session).toEqual({
      access_token: "backend-user-vn",
      market: "VN",
    });
  });

  it("given a native store throw > then still hydrates so bootstrap is not stuck on Loading", async () => {
    resetMobileSessionSnapshotCacheForTests({ hydrated: false });
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => {
        throw new Error("SecureStore unavailable");
      }),
      setSession: vi.fn(async () => {}),
    }));

    const { result } = renderHook(() => ({
      hydrated: useMobileSessionHydrated(),
      session: useMobileSessionSnapshot(),
    }));
    expect(result.current.hydrated).toBe(false);

    await waitFor(() => {
      expect(result.current.hydrated).toBe(true);
    });
    expect(result.current.session).toBeNull();
  });
});
