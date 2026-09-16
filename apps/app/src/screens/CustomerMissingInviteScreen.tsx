import { useRouter } from "expo-router";
import { useCallback } from "react";

import { MissingInviterClaimCard } from "@mobile/components/MissingInviterClaimCard";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";

/**
 * "My invitation was never counted" — its own page (owner call 2026-09-16).
 *
 * It began as a card in the middle of the Referral page and came off it for the
 * reason the missing-orders claim is not on the Wallet page: Referral is a
 * share-and-earn page, and a form for something that went wrong interrupted the
 * pitch for the very large majority who have nothing to report.
 *
 * Reached from the "Report your Missing Invite" shortcut card on Referral,
 * beside Withdraw — the same route the missing-orders claim takes from its own
 * host page, so a member who has met one recognises the other.
 *
 * Behind the auth guard like every other shortcut destination: the claimant is
 * read from the session, so there is nothing here for a signed-out visitor.
 *
 * THE BACK BAR NAMES THE SECTION, not this page: "Invite your Friends", the
 * Profile menu label for the area this lives in, taken from the Referral page's
 * own title so the two can never drift. The page's own name is the heading
 * directly under it.
 *
 * That is the shape the Privacy Centre set (owner call 2026-08-15) and the rule
 * the owner restated on 2026-09-16 — a page that IS a menu row, like Referral
 * or Missing Orders, simply has the same words in both places.
 */
export function CustomerMissingInviteScreen() {
  const router = useRouter();
  const tc = useCopy();

  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // The card is only reachable from Referral, so that is where "back" means
    // when there is no history — a fresh tab on the deep link, most often.
    router.replace("/referral");
  }, [router]);

  return (
    <ProfileSubPageFrame
      onBackPress={goBack}
      title={tc(webReferralPage.title)}
    >
      <MissingInviterClaimCard />
    </ProfileSubPageFrame>
  );
}
