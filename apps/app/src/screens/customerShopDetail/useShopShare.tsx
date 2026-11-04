import type { ReactNode } from "react";

import { trackReferralLinkShared } from "@mobile/analytics/events";
import { reportReferralShare } from "@mobile/auth/referralShare";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
import { GUIDE_SHARE_COPY } from "@mobile/design/guide/guideShareCopy";
import { shopShareLink } from "@mobile/design/guide/guideShareModel";
import { useGuideShareSheet } from "@mobile/design/guide/GuideShareSheet";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";

import type { ShopDetail } from "./shopDetailModel";

/**
 * The shop page's Share: the shop's own page carrying the member's invite, so
 * the friend lands on that shop and the invite is kept for sign-up.
 *   - Design mix `guideShare` (share option A, owner 2026-10-18): the branded
 *     sheet with the shop's words. A send of a link carrying the member's code
 *     is recorded under its channel; a guest's plain link is not a referral send.
 *   - Otherwise: the link is copied and "Copied to clipboard" confirms it
 *     (before, the toast and haptic fired but nothing was copied).
 */
export function useShopShare(shop: ShopDetail): { onShare(): void; sheet: ReactNode } {
  const tc = useCopy();
  const toast = useToast();
  const { inviteUrl } = useReferralInviteLink();
  const share = useGuideShareSheet();
  const link = shopShareLink({ base: getMobileEnv().frontendUrl, inviteUrl, shopId: shop.id });
  const carriesInvite = link.includes("?");

  const onShare = () => {
    if (isDesignMixOn("guideShare")) {
      share.open({
        message: tc(GUIDE_SHARE_COPY.shopMessage, { cashback: shop.cashback, shop: shop.brand }),
        onShared: (channel) => {
          trackReferralLinkShared(null, { shareChannel: channel, sourceSection: "shop" });
          if (carriesInvite) void reportReferralShare({ channel });
        },
        title: tc(GUIDE_SHARE_COPY.shopTitle),
        url: link,
      });
      return;
    }
    void copyToClipboard(link).then((copied) => {
      if (!copied) return;
      toast.show(tc("Copied to clipboard"));
      playHaptic("valueCopied");
    });
  };

  return { onShare, sheet: share.sheet };
}
