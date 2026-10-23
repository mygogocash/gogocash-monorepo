import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { resolveProfileDisplayName } from "@mobile/account/profileIdentity";
import {
  emptyProfileFormValues,
  resolveOwnedProfileFormValues,
  type ProfileResourceSnapshot,
} from "@mobile/account/profileFormHydration";
import { persistProfileUpdate } from "@mobile/account/persistProfileUpdate";
import {
  cancelCustomerProfileQueriesForIdentity,
  invalidateCustomerProfileQueriesForIdentity,
  setCustomerProfileQueryData,
} from "@mobile/account/invalidateCustomerProfileQueries";
import { buildProfileUpdatePayload, type ProfileFormValues } from "@mobile/account/profileUpdatePayload";
import { mobileSessionMatchesIdentity, resolveMobileSessionIdentity, type MobileSession } from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { collectProfileSaveErrors } from "@mobile/lib/profileSaveValidation";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import { normalizeGender, type ProfileGender } from "./profileInfoGuideModel";

export type ProfileInfoValues = ProfileFormValues & { gender: ProfileGender };

/**
 * The saved details and one save for both cards. Same guards as today's
 * Personal Information panel: only changed fields travel, the save belongs to
 * the account that started it (a sign-out or switch mid-save drops it), late
 * profile reads are fenced off, and a failure keeps the member's typing.
 */
export function useProfileInfoSave(session: MobileSession, profileResource: ProfileResourceSnapshot) {
  const queryClient = useQueryClient();
  const tc = useCopy();
  const toast = useToast();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const generation = useRef(0);
  const [saving, setSaving] = useState(false);

  const fallbackName = resolveProfileDisplayName(session);
  const owned = resolveOwnedProfileFormValues(profileResource, session, fallbackName);
  const values: ProfileInfoValues = {
    ...(owned?.values ?? emptyProfileFormValues(fallbackName)),
    gender: normalizeGender(owned ? (owned.profile as unknown as Record<string, unknown>).gender : ""),
  };

  // On-device validation, nothing sent: the toast says what to fix, no haptic.
  const refuse = (message: string) => {
    toast.show(tc(message));
    return false;
  };
  const fail = (message: string) => {
    refuse(message);
    playHaptic("saveFailed");
    return false;
  };

  const save = async (next: ProfileInfoValues): Promise<boolean> => {
    const identity = resolveMobileSessionIdentity(sessionRef.current);
    if (!identity) return fail("Please sign in again before editing your information.");
    const errors = collectProfileSaveErrors(next, values);
    if (errors.length > 0) return refuse(errors[0]);
    const payload = buildProfileUpdatePayload(next, values);
    if (next.gender !== values.gender) payload.gender = next.gender;
    if (Object.keys(payload).length === 0) return true;

    setSaving(true);
    const mine = ++generation.current;
    const owns = () => generation.current === mine && mobileSessionMatchesIdentity(sessionRef.current, identity);
    try {
      // Fence a pre-write read for this account so it cannot replace the saved document.
      await cancelCustomerProfileQueriesForIdentity(queryClient, identity);
      if (!owns()) return false;
      const updated = await persistProfileUpdate(getMobileEnv().apiUrl, payload, identity);
      await cancelCustomerProfileQueriesForIdentity(queryClient, identity);
      if (!owns()) {
        await invalidateCustomerProfileQueriesForIdentity(queryClient, identity);
        return false;
      }
      setCustomerProfileQueryData(queryClient, identity, updated);
      toast.show(tc(COPY.saved));
      playHaptic("saveLanded");
      return true;
    } catch {
      if (!owns()) return false;
      // Never claim a save we did not get (today's panel words; v2's maintenance
      // branch waits for the #3041 contract, which production does not have yet).
      return fail("We couldn't save your changes. Please try again.");
    } finally {
      if (generation.current === mine) setSaving(false);
    }
  };

  return { save, saving, values };
}
