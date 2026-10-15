import type { ReactNode } from "react";
import { Platform, Share } from "react-native";
import { useRouter } from "expo-router";

import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import { useReferralProgramme } from "@mobile/api/referralProgramme";
import { trackReferralLinkShared } from "@mobile/analytics/events";
import { reportReferralShare } from "@mobile/auth/referralShare";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { getMobileEnv } from "@mobile/config/env";
import { referralFaqItems } from "@mobile/design/referralFaqVisibility";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { haptics } from "@mobile/lib/haptics";
import { resolveMarketLiveFeature, useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useQuestTaskRows } from "@mobile/quest/questTaskResource";
import { buildReferralRewardCards, FIXTURE_REFERRAL_REWARD_INPUT, liveReferralRules } from "@mobile/referral/referralRewardCards";
import { useNameInviter } from "@mobile/referral/useNameInviter";

import { InviteGuide } from "./InviteGuide";
import { canSaveInviteQr, inviteAdminLine, shareInviteLink } from "./inviteGuideModel";
import { saveInviteQrOnWeb } from "./inviteQrSave";

/*
 * How a send is recorded. Copies go to our own table exactly as today's page
 * sends them. The share menu and Save QR have no name on the server yet, so
 * they reach analytics only until the team decides (#3472).
 */
const SHARE_SOURCE = "referral";

async function copyWithHaptic(text: string): Promise<boolean> {
  const copied = await copyToClipboard(text);
  if (copied) void haptics.success();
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
}: {
  code: string;
  friends: readonly ReferralInviteRow[] | null;
  friendsState: ReactNode | null;
  inviteUrl: string;
  /** Signed in and still allowed to name an inviter (today's rule). */
  inviterQuestionOpen: boolean;
  onRefresh(): Promise<unknown> | unknown;
}) {
  const tc = useCopy();
  const router = useRouter();
  const locale = useActiveLocale();
  // The market's switch decides whether this page promises a reward at all, as today.
  const referralLive = resolveMarketLiveFeature(useSessionAppChrome().features.referral, true);
  const programme = useReferralProgramme();
  const questRows = useQuestTaskRows().rows;
  const invite = useNameInviter({ source: "referral_page" });
  const bonusPercent = getMobileEnv().accountDataSource === "fixtures" ? FIXTURE_REFERRAL_REWARD_INPUT.bonusPercent : programme?.percent;
  // Today's payable rule decides whether a percent may be printed.
  const payable = referralLive && buildReferralRewardCards({ bonusPercent, questTasks: [] }).some((card) => card.kind === "cash");
  const percent = payable && typeof bonusPercent === "number" ? bonusPercent : null;
  return (
    <AccountPageShell activeRouteId="profile" contentEdgeToEdge onRefresh={onRefresh} showTitle={false} title={tc(webReferralPage.title)}>
      <InviteGuide
        adminLine={percent !== null ? inviteAdminLine(programme?.copy, locale) : null}
        code={code}
        faqItems={referralFaqItems({ referralRules: liveReferralRules(questRows) })}
        friends={friends}
        friendsState={friendsState}
        inviteCode={inviterQuestionOpen ? invite : null}
        inviteUrl={inviteUrl}
        onBack={() => (router.canGoBack() ? router.back() : router.replace("/profile" as never))}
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
                saveInviteQrOnWeb(inviteUrl);
              }
            : undefined
        }
        onShare={() => {
          trackReferralLinkShared(null, { shareChannel: "share_sheet", sourceSection: SHARE_SOURCE });
          return shareInviteLink({ copy: copyWithHaptic, share: (content) => Share.share(content), url: inviteUrl });
        }}
        percent={percent}
      />
    </AccountPageShell>
  );
}
