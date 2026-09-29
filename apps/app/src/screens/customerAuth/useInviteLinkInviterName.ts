import { useEffect, useState } from "react";

import {
  isCompleteInviteCode,
  lookUpInviter,
  normalizeInviteCode,
} from "@mobile/auth/inviterLookup";
import { peekPendingReferralId } from "@mobile/auth/pendingReferral";
import { getMobileEnv } from "@mobile/config/env";

/*
 * Who sent the invite LINK this friend arrived by, for the Welcome v2
 * "{name} invited you" banner.
 *
 * Sign-in no longer has a typed invite-code field (owner 2026-09-29): a friend
 * who came without a link names their inviter after sign-up instead
 * (NameInviterCard). A friend who came WITH a link still sees who invited them
 * before they sign up, so they know the invite worked.
 *
 * Read-only: the link's code is already in the pending-referral store (it put
 * itself there on capture), so nothing is written back. One lookup per mount,
 * and only for the six-character code form (the public lookup cannot resolve
 * a raw id). Inert while `enabled` is false.
 */
export function useInviteLinkInviterName(enabled: boolean): string | null {
  const [inviterName, setInviterName] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let alive = true;
    void (async () => {
      const code = normalizeInviteCode((await peekPendingReferralId()) ?? "");
      if (!alive || !isCompleteInviteCode(code)) {
        return;
      }
      const found = await lookUpInviter({
        apiUrl: getMobileEnv().apiUrl,
        code,
      });
      if (alive && found) {
        setInviterName(found.username);
      }
    })();
    return () => {
      alive = false;
    };
  }, [enabled]);

  return inviterName;
}
