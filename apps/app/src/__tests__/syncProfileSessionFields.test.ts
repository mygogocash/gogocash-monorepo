import { afterEach, describe, expect, it, vi } from "vitest";

import { syncProfileSessionFields } from "../auth/syncProfileSessionFields";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "../auth/sharedSessionStore";

describe("syncProfileSessionFields", () => {
  afterEach(() => {
    resetSharedSessionStoreForTests();
    vi.clearAllMocks();
  });

  it("given the same avatar_url already in session > then skips writes", async () => {
    const setSession = vi.fn(async () => {});
    const updateSessionIfAccessTokenMatches = vi.fn(async () => true);
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({
        access_token: "token",
        avatar_url: "local-media:avatar.jpg",
      })),
      setSession,
      updateSessionIfAccessTokenMatches,
    }));

    await syncProfileSessionFields(
      {
        _id: "abc",
        provider: "phone",
        avatar_url: "local-media:avatar.jpg",
      },
      { accessToken: "token", accountId: null },
    );

    expect(setSession).not.toHaveBeenCalled();
    expect(updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });

  it("given live profile wallet and username > then merges into session", async () => {
    const setSession = vi.fn(async () => {});
    const updateSessionIfAccessTokenMatches = vi.fn(async () => true);
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({
        access_token: "token",
        username: "Old Name",
        wallet: "0.00",
      })),
      setSession,
      updateSessionIfAccessTokenMatches,
    }));

    await syncProfileSessionFields(
      {
        _id: "abc",
        provider: "phone",
        username: "Kunanon",
        wallet: 125.5,
        membership_tier: "gogopass",
      },
      { accessToken: "token", accountId: null },
    );

    expect(updateSessionIfAccessTokenMatches).toHaveBeenCalledWith("token", {
      username: "Kunanon",
      wallet: "125.5",
      membership_tier: "gogopass",
    });
    expect(setSession).not.toHaveBeenCalled();
  });

  it("given account B replaces A while A profile sync is in flight > then the late A patch cannot touch B", async () => {
    let currentSession = {
      access_token: "backend-user-a",
      username: "User A",
    };
    let announceSnapshotCaptured: (() => void) | undefined;
    let releaseSnapshot: (() => void) | undefined;
    const snapshotCaptured = new Promise<void>((resolve) => {
      announceSnapshotCaptured = resolve;
    });
    const snapshotGate = new Promise<void>((resolve) => {
      releaseSnapshot = resolve;
    });
    const updateSessionIfAccessTokenMatches = vi.fn(
      async (expected: string, updates: Record<string, unknown>) => {
        if (currentSession.access_token !== expected) return false;
        currentSession = {
          ...currentSession,
          ...updates,
        } as typeof currentSession;
        return true;
      },
    );
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => {
        const snapshot = { ...currentSession };
        announceSnapshotCaptured?.();
        await snapshotGate;
        return snapshot;
      }),
      setSession: vi.fn(async () => {}),
      updateSessionIfAccessTokenMatches,
    }));

    const pending = syncProfileSessionFields(
      {
        _id: "user-a",
        provider: "phone",
        username: "Late User A",
      },
      { accessToken: "backend-user-a", accountId: null },
    );
    await snapshotCaptured;
    currentSession = {
      access_token: "backend-user-b",
      username: "User B",
    };
    releaseSnapshot?.();
    await pending;

    expect(currentSession).toEqual({
      access_token: "backend-user-b",
      username: "User B",
    });
    expect(updateSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "backend-user-a",
      { username: "Late User A" },
    );
  });

  it("given B is already active before A's late profile sync starts > then A cannot patch B", async () => {
    const updateSessionIfAccessTokenMatches = vi.fn(async () => true);
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({
        _id: "user-b",
        access_token: "backend-user-b",
        username: "User B",
      })),
      setSession: vi.fn(async () => {}),
      updateSessionIfAccessTokenMatches,
    }));

    await syncProfileSessionFields(
      {
        _id: "user-a",
        provider: "phone",
        username: "Late User A",
        wallet: 500,
      },
      { accessToken: "backend-user-a", accountId: "user-a" },
    );

    expect(updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });

  it("given the same account refreshes its token > then patches with the current token", async () => {
    const updateSessionIfAccessTokenMatches = vi.fn(async () => true);
    await getSharedSessionStore(async () => ({
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({
        _id: "user-a",
        access_token: "refreshed-user-a",
        username: "Old Name",
      })),
      setSession: vi.fn(async () => {}),
      updateSessionIfAccessTokenMatches,
    }));

    await syncProfileSessionFields(
      {
        _id: "user-a",
        provider: "phone",
        username: "Current User A",
      },
      { accessToken: "original-user-a", accountId: "user-a" },
    );

    expect(updateSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "refreshed-user-a",
      { username: "Current User A" },
    );
  });
});
