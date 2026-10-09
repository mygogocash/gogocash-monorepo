import { useQueryClient } from "@tanstack/react-query";
import { Redirect, useRouter } from "expo-router";
import { useEffect } from "react";

import { setCustomerProfileQueryData } from "@mobile/account/invalidateCustomerProfileQueries";
import { persistProfileUpdate } from "@mobile/account/persistProfileUpdate";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { getMobileEnv } from "@mobile/config/env";
import { useProfileAvatarUpload } from "@mobile/hooks/useProfileAvatarUpload";
import { spendYoureInDue } from "@mobile/screens/v2/auth/youreInLatch";

import { NewMemberGuide } from "./NewMemberGuide";
import { NEW_MEMBER_PAYOUT_HREF } from "./newMemberModel";

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * /welcome in the local design mix (dev builds only): the new-member page in
 * place of the team's "You're in". The photo, the name and the payout method
 * go through the same saves as Profile and Wallet; nothing here is new
 * behaviour on the server.
 */
export function NewMemberRoute() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { isAuthed, ready } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const photo = useProfileAvatarUpload(readText(session?.avatar_url) || null);

  // The sign-in that created the account set the one-shot latch; this page is it.
  useEffect(() => {
    spendYoureInDue();
  }, []);

  if (!ready) {
    return <CustomerRouteState testID="welcome-loading" variant="loading" />;
  }
  if (!isAuthed || !session) {
    return <Redirect href={"/" as never} />;
  }

  const saveUsername = async (username: string) => {
    const identity = resolveMobileSessionIdentity(session);
    if (!identity) {
      throw new Error("The new-member page has no signed-in account.");
    }
    const updated = await persistProfileUpdate(
      getMobileEnv().apiUrl,
      { username },
      identity,
    );
    setCustomerProfileQueryData(queryClient, identity, updated);
  };

  return (
    <NewMemberGuide
      avatarUrl={photo.avatarUrl}
      onAddPayout={() => router.push(NEW_MEMBER_PAYOUT_HREF as never)}
      onPickPhoto={() => void photo.pickAndUpload()}
      onSaveUsername={saveUsername}
      onStart={() => router.replace("/" as never)}
      photoBusy={photo.uploading}
      savedUsername={readText(session.username)}
    />
  );
}
