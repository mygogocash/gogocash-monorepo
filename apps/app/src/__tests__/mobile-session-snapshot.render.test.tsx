import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "@mobile/auth/sharedSessionStore";
import { notifyMobileSessionChange } from "@mobile/auth/session";

describe("useMobileSessionSnapshot", () => {
  afterEach(() => {
    resetSharedSessionStoreForTests();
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
});
