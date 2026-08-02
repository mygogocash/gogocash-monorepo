import type { QueryClient } from "@tanstack/react-query";

import { uploadProfileAvatar } from "@mobile/account/profileAvatarResource";
import { isUserProfileResponse } from "@mobile/api/profileTypes";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";

type PreparedProfileAvatar = {
  file: Blob;
  filename: string;
};

type UploadProfileAvatarForActiveSessionArgs = {
  apiUrl: string;
  prepareUpload: () => Promise<PreparedProfileAvatar>;
};

export type ProfileAvatarUploadResult = {
  avatarUrl: string;
  requestIdentity: MobileSessionIdentity;
};

const SESSION_CHANGED_MESSAGE =
  "The authenticated session changed during avatar upload.";

/**
 * Own the complete avatar operation with the account that started it.
 * Preparation may be slow (compression), so both the API request and the
 * persisted session patch remain pinned to the initiating backend token.
 */
export async function uploadProfileAvatarForActiveSession({
  apiUrl,
  prepareUpload,
}: UploadProfileAvatarForActiveSessionArgs): Promise<ProfileAvatarUploadResult> {
  const sessionStore = await getSharedSessionStore();
  const initiatingSession = await sessionStore?.getSession();
  const initiatingIdentity = resolveMobileSessionIdentity(initiatingSession);
  const updateIfMatching = sessionStore?.updateSessionIfAccessTokenMatches;

  if (!sessionStore || !initiatingIdentity || !updateIfMatching) {
    throw new Error(SESSION_CHANGED_MESSAGE);
  }

  const prepared = await prepareUpload();
  const currentSession = await sessionStore.getSession();
  if (!mobileSessionMatchesIdentity(currentSession, initiatingIdentity)) {
    throw new Error(SESSION_CHANGED_MESSAGE);
  }

  const nextAvatarUrl = await uploadProfileAvatar(
    apiUrl,
    prepared.file,
    prepared.filename,
    initiatingIdentity,
  );
  const sessionAfterUpload = await sessionStore.getSession();
  if (!mobileSessionMatchesIdentity(sessionAfterUpload, initiatingIdentity)) {
    throw new Error(SESSION_CHANGED_MESSAGE);
  }
  const currentAccessToken =
    typeof sessionAfterUpload?.access_token === "string"
      ? sessionAfterUpload.access_token
      : "";
  if (!currentAccessToken) {
    throw new Error(SESSION_CHANGED_MESSAGE);
  }
  const updated = await updateIfMatching(currentAccessToken, {
    avatar_url: nextAvatarUrl,
  });

  if (!updated) {
    throw new Error(SESSION_CHANGED_MESSAGE);
  }

  return {
    avatarUrl: nextAvatarUrl,
    requestIdentity: initiatingIdentity,
  };
}

/**
 * Patch only the initiating account's existing profile query. This prevents a
 * five-minute cached pre-upload profile from restoring the old avatar during a
 * later remount or same-account token refresh.
 */
export function updateCachedProfileAvatarForIdentity(
  queryClient: Pick<QueryClient, "setQueriesData">,
  requestIdentity: MobileSessionIdentity,
  avatarUrl: string,
): void {
  const sessionScope = resolveMobileSessionAccountScope(requestIdentity);
  if (!sessionScope) {
    return;
  }

  queryClient.setQueriesData(
    {
      predicate: (query) => {
        const key = query.queryKey;
        return (
          Array.isArray(key) &&
          key[0] === "customer-account-resource" &&
          key[1] === "profile" &&
          key[4] === sessionScope
        );
      },
    },
    (current) => {
      if (!isUserProfileResponse(current)) {
        return current;
      }
      if (
        requestIdentity.accountId &&
        current._id.trim() !== requestIdentity.accountId
      ) {
        return current;
      }
      return { ...current, avatar_url: avatarUrl };
    },
  );
}
