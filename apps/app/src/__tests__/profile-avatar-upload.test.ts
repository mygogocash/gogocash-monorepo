import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

const avatarUploadMocks = vi.hoisted(() => ({
  getSessionStore: vi.fn(),
  uploadProfileAvatar: vi.fn(),
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: () => avatarUploadMocks.getSessionStore(),
}));

vi.mock("@mobile/account/profileAvatarResource", () => ({
  uploadProfileAvatar: avatarUploadMocks.uploadProfileAvatar,
}));

import {
  updateCachedProfileAvatarForIdentity,
  uploadProfileAvatarForActiveSession,
} from "@mobile/account/profileAvatarUpload";
import { resolveCustomerAccountResourceQueryKey } from "@mobile/account/customerAccountResourceQueryKey";
import { syncProfileSessionFields } from "@mobile/auth/syncProfileSessionFields";
import type { MobileSession } from "@mobile/auth/session";

function createMutableSessionStore(initialSession: MobileSession) {
  let session: MobileSession = { ...initialSession };
  const updateSessionIfAccessTokenMatches = vi.fn(
    async (expectedAccessToken: string, updates: MobileSession) => {
      if (session.access_token !== expectedAccessToken) {
        return false;
      }
      session = { ...session, ...updates };
      return true;
    },
  );

  return {
    get current() {
      return session;
    },
    replace(nextSession: MobileSession) {
      session = { ...nextSession };
    },
    store: {
      getSession: vi.fn(async () => ({ ...session })),
      updateSessionIfAccessTokenMatches,
    },
    updateSessionIfAccessTokenMatches,
  };
}

const preparedAvatar = {
  file: new Blob(["avatar"], { type: "image/jpeg" }),
  filename: "avatar.jpg",
};

describe("uploadProfileAvatarForActiveSession", () => {
  afterEach(() => {
    avatarUploadMocks.getSessionStore.mockReset();
    avatarUploadMocks.uploadProfileAvatar.mockReset();
  });

  it("stops before the request when B replaces A during compression", async () => {
    const mutable = createMutableSessionStore({
      _id: "user-a",
      access_token: "backend-user-a",
    });
    avatarUploadMocks.getSessionStore.mockResolvedValue(mutable.store);

    await expect(
      uploadProfileAvatarForActiveSession({
        apiUrl: "https://api-staging.gogocash.co",
        prepareUpload: async () => {
          mutable.replace({
            _id: "user-b",
            access_token: "backend-user-b",
            avatar_url: "avatar-b.jpg",
          });
          return preparedAvatar;
        },
      }),
    ).rejects.toThrow("session changed");

    expect(avatarUploadMocks.uploadProfileAvatar).not.toHaveBeenCalled();
    expect(mutable.current).toEqual({
      _id: "user-b",
      access_token: "backend-user-b",
      avatar_url: "avatar-b.jpg",
    });
  });

  it("does not patch B when A's avatar response resolves after an account switch", async () => {
    const mutable = createMutableSessionStore({
      _id: "user-a",
      access_token: "backend-user-a",
    });
    avatarUploadMocks.getSessionStore.mockResolvedValue(mutable.store);
    let resolveUpload: ((avatarUrl: string) => void) | undefined;
    avatarUploadMocks.uploadProfileAvatar.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const pending = uploadProfileAvatarForActiveSession({
      apiUrl: "https://api-staging.gogocash.co",
      prepareUpload: async () => preparedAvatar,
    });
    await vi.waitFor(() => {
      expect(avatarUploadMocks.uploadProfileAvatar).toHaveBeenCalledOnce();
    });
    mutable.replace({
      _id: "user-b",
      access_token: "backend-user-b",
      avatar_url: "avatar-b.jpg",
    });
    resolveUpload?.("avatar-a.jpg");

    await expect(pending).rejects.toThrow("session changed");
    expect(mutable.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
    expect(mutable.current).toEqual({
      _id: "user-b",
      access_token: "backend-user-b",
      avatar_url: "avatar-b.jpg",
    });
  });

  it("accepts a same-account token refresh and CAS-patches the refreshed token", async () => {
    const mutable = createMutableSessionStore({
      _id: "user-a",
      access_token: "old-user-a-token",
    });
    avatarUploadMocks.getSessionStore.mockResolvedValue(mutable.store);
    avatarUploadMocks.uploadProfileAvatar.mockImplementation(async () => {
      mutable.replace({
        _id: "user-a",
        access_token: "refreshed-user-a-token",
      });
      return "avatar-a.jpg";
    });

    await expect(
      uploadProfileAvatarForActiveSession({
        apiUrl: "https://api-staging.gogocash.co",
        prepareUpload: async () => preparedAvatar,
      }),
    ).resolves.toEqual({
      avatarUrl: "avatar-a.jpg",
      requestIdentity: {
        accessToken: "old-user-a-token",
        accountId: "user-a",
      },
    });

    expect(avatarUploadMocks.uploadProfileAvatar).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co",
      preparedAvatar.file,
      preparedAvatar.filename,
      { accessToken: "old-user-a-token", accountId: "user-a" },
    );
    expect(mutable.updateSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "refreshed-user-a-token",
      { avatar_url: "avatar-a.jpg" },
    );
  });

  it("updates A's profile cache so a remount after token refresh cannot restore the old avatar", async () => {
    const mutable = createMutableSessionStore({
      _id: "user-a",
      access_token: "old-user-a-token",
      avatar_url: "old-avatar.jpg",
    });
    avatarUploadMocks.getSessionStore.mockResolvedValue(mutable.store);
    avatarUploadMocks.uploadProfileAvatar.mockResolvedValue("new-avatar.jpg");
    const queryClient = new QueryClient();
    const profileKey = resolveCustomerAccountResourceQueryKey({
      apiUrl: "https://api-staging.gogocash.co",
      endpoint: "/user/profile",
      regionCode: "TH",
      resourceId: "profile",
      sessionScope: "user-a",
    });
    queryClient.setQueryData(profileKey, {
      _id: "user-a",
      provider: "google",
      avatar_url: "old-avatar.jpg",
    });

    const result = await uploadProfileAvatarForActiveSession({
      apiUrl: "https://api-staging.gogocash.co",
      prepareUpload: async () => preparedAvatar,
    });
    updateCachedProfileAvatarForIdentity(
      queryClient,
      result.requestIdentity,
      result.avatarUrl,
    );

    mutable.replace({
      ...mutable.current,
      access_token: "refreshed-user-a-token",
    });
    mutable.updateSessionIfAccessTokenMatches.mockClear();
    const cachedProfile = queryClient.getQueryData(profileKey);
    await syncProfileSessionFields(
      cachedProfile as {
        _id: string;
        provider: string;
        avatar_url: string;
      },
      result.requestIdentity,
    );

    expect(cachedProfile).toMatchObject({ avatar_url: "new-avatar.jpg" });
    expect(mutable.current.avatar_url).toBe("new-avatar.jpg");
    expect(mutable.updateSessionIfAccessTokenMatches).not.toHaveBeenCalled();
  });
});
