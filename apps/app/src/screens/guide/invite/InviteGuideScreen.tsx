import { useContext, type ReactNode } from "react";
import { Platform, Share } from "react-native";
import { useRouter } from "expo-router";

import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import { referralCashBonusPercent, useReferralProgramme } from "@mobile/api/referralProgramme";
import { trackReferralLinkShared } from "@mobile/analytics/events";
import { reportReferralShare } from "@mobile/auth/referralShare";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
import { GUIDE_SHARE_COPY } from "@mobile/design/guide/guideShareCopy";
import { GUIDE_TOAST_COPY } from "@mobile/design/guide/guideToastCopy";
import { referralFaqItems } from "@mobile/design/referralFaqVisibility";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { ToastContext } from "@mobile/hooks/useToast";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { resolveMarketLiveFeature, useSessionAppChrome } from "@mobile/navigation/appChrome";
import { FIXTURE_REFERRAL_REWARD_INPUT, payablePercent } from "@mobile/referral/referralRewardCards";
import { useNameInviter } from "@mobile/referral/useNameInviter";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { InviteGuide } from "./InviteGuide";
import { canSaveInviteQr, inviteAdminLine, shareInviteLink } from "./inviteGuideModel";
import type { ReferralListViewState } from "./inviteListView";
import { saveInviteQrOnWeb } from "./inviteQrSave";

/*
 * How a send is recorded. Copies go to our own table exactly as today's page
 * sends them. The phone's share menu and Save QR have no name on the server
 * yet, so they reach analytics only until the team decides (#3472). With share
 * option A (`guideShare`) each channel is named, so every send is recorded
 * under its own channel (line, messenger, facebook, more).
 */
const SHARE_SOURCE = "referral";

async function copyWithHaptic(text: string): Promise<boolean> {
  const copied = await copyToClipboard(text);
  if (copied) playHaptic("valueCopied");
  return copied;
}

/**
 * The /referral page in the owner's draft (design mix `guideInvite`): today's
 * data and today's sends, drawn as InviteGuide inside the account shell.
 */
export function InviteGuideScreen({
  code,
  friends,
  friendsState,
  inviteUrl,
  inviterQuestionOpen,
  onRefresh,
  viewState,
}: {
  code: string;
  friends: readonly ReferralInviteRow[] | null;
  friendsState: ReactNode | null;
  inviteUrl: string;
  /** Signed in and still allowed to name an inviter (today's rule). */
  inviterQuestionOpen: boolean;
  onRefresh(): Promise<unknown> | unknown;
  /** The page's place, kept by the screen across the desktop line; left out, the page keeps its own. */
  viewState?: ReferralListViewState;
}) {
  const tc = useCopy();
  const router = useRouter();
  const locale = useActiveLocale();
  const toast = useContext(ToastContext);
  // The market's switch decides whether this page promises a reward at all, as today.
  const referralLive = resolveMarketLiveFeature(useSessionAppChrome().features.referral, true);
  const programme = useReferralProgramme();
  const invite = useNameInviter({ source: "referral_page" });
  // A percent is printed only while the admin bonus switch is on and it is payable (#3101);
  // null drops every bonus promise on the page. Fixtures mode keeps the fixture offer.
  const bonusPercent = getMobileEnv().accountDataSource === "fixtures" ? FIXTURE_REFERRAL_REWARD_INPUT.bonusPercent : referralCashBonusPercent(programme);
  const percent = referralLive ? bonusPercent : null;
  // The same gates without the switch: the invite code answer follows the member's own
  // sign-up stamp when the API reports it (#3101), and still needs a payable share.
  const sharePercent = getMobileEnv().accountDataSource === "fixtures" ? FIXTURE_REFERRAL_REWARD_INPUT.bonusPercent : payablePercent(programme?.percent);
  const sharePayable = referralLive && sharePercent !== null;
  return (
    <AccountPageShell activeRouteId="profile" contentEdgeToEdge onRefresh={onRefresh} showTitle={false} title={tc(webReferralPage.title)}>
      <InviteGuide
        adminLine={percent !== null ? inviteAdminLine(programme?.copy, locale) : null}
        code={code}
        // Today's page's own answers: production's referralFaqItems() has no #2586
        // rules switch, so the drawn page answers exactly as today's does.
        faqItems={referralFaqItems(
          getMobileEnv().accountDataSource === "fixtures"
            ? { cashBonus: percent !== null }
            : { cashBonus: percent !== null, friendPurchaseLimit: programme?.maxConversions, purchaseWindowDays: programme?.windowDays },
        )}
        friendPurchaseLimit={getMobileEnv().accountDataSource === "fixtures" ? undefined : programme?.maxConversions}
        friends={friends}
        friendsState={friendsState}
        inviteCode={inviterQuestionOpen ? invite : null}
        inviteUrl={inviteUrl}
        sharePayable={sharePayable}
        onBack={() => goBackOr(router, "/profile")}
        onCopyCode={() => {
          void reportReferralShare({ channel: "code_copy" });
          return copyWithHaptic(code);
        }}
        onCopyLink={() => {
          trackReferralLinkShared(null, { shareChannel: "copy", sourceSection: SHARE_SOURCE });
          void reportReferralShare({ channel: "copy" });
          return copyWithHaptic(inviteUrl);
        }}
        onMissingFriend={() => router.push("/missing-invite" as never)}
        onSaveQr={
          canSaveInviteQr(Platform.OS)
            ? () => {
                trackReferralLinkShared(null, { shareChannel: "qr_save", sourceSection: SHARE_SOURCE });
                // Owner "go 4" (2026-10-16): the pop-up says whether the picture was saved.
                toast?.show(tc(saveInviteQrOnWeb(inviteUrl) ? GUIDE_TOAST_COPY.qrSaved : GUIDE_TOAST_COPY.saveFailed));
              }
            : undefined
        }
        onShare={() => {
          trackReferralLinkShared(null, { shareChannel: "share_sheet", sourceSection: SHARE_SOURCE });
          return shareInviteLink({ copy: copyWithHaptic, share: (content) => Share.share(content), url: inviteUrl });
        }}
        percent={percent}
        shareChannels={
          isDesignMixOn("guideShare")
            ? {
                message: tc(GUIDE_SHARE_COPY.inviteMessage),
                onShared: (channel) => {
                  trackReferralLinkShared(null, { shareChannel: channel, sourceSection: SHARE_SOURCE });
                  void reportReferralShare({ channel });
                },
              }
            : null
        }
        viewState={viewState}
      />
    </AccountPageShell>
  );
}
