import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import type { CustomerFaqItem } from "@mobile/components/CustomerFaqAccordion";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_BAND_STOPS, GUIDE_ROUND, GUIDE_ON_BAND } from "@mobile/design/guide/guideTokens";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT } from "@mobile/referral/referralRewardCards";
import type { useNameInviter } from "@mobile/referral/useNameInviter";
import { ArrowLeft, BadgePercent, ChevronRight, Gift, HelpCircle, Info, ShareNetwork, Ticket, UserPlus, type IconComponent } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { InviteFriendsTab } from "./InviteFriendsTab";
import { useReferralListView, type InviteGuideTab, type ReferralListViewState } from "./inviteListView";
import { INVITE_GUIDE_COPY as COPY } from "./inviteGuideCopy";
import type { InviteShareOutcome } from "./inviteGuideModel";
import { InviteCodeSheet, InviteFaqSheet, InviteStepsSheet } from "./InviteInfoSheets";
import { InviteShareSheet, type InviteShareChannels } from "./InviteShareSheet";

export type InviteCodeEntry = ReturnType<typeof useNameInviter>;

export type InviteGuideProps = {
  onBack(): void;
  code: string;
  inviteUrl: string;
  /**
   * The live percent while it may be promised; null drops every bonus promise: the hero's
   * bonus words, the bonus row, the gift row, step 3 and the invite code answer's bonus line
   * (none payable, the admin bonus switch off or unknown, or the market's rewards are off).
   * The answer's line follows the member's own sign-up stamp instead whenever the API
   * reports it (see `sharePayable`).
   */
  percent: number | null;
  /**
   * Whether the page has a payable share at all, the admin switch aside (#3101): the
   * market's rewards on and a payable percent. The invite code answer promises a bonus by
   * the member's own sign-up stamp when the API reports it, and only with this; absent, it
   * reads as `percent !== null`.
   */
  sharePayable?: boolean;
  /** The live purchase ceiling (#2598); absent keeps the shipped default. */
  friendPurchaseLimit?: number;
  /** The admin's own line under the bonus title, already in the reader's language; null keeps the drawn words. */
  adminLine: string | null;
  /** The whole list, or null while it cannot show (loading, failed). */
  friends: readonly ReferralInviteRow[] | null;
  /** The list's own loading or error card, shown in its place. */
  friendsState: ReactNode | null;
  faqItems: ReadonlyArray<CustomerFaqItem>;
  onCopyCode(): Promise<boolean>;
  onCopyLink(): Promise<boolean>;
  onShare(): Promise<InviteShareOutcome>;
  /** Share option A (design mix `guideShare`): the sheet's channel row in place of "Share to". */
  shareChannels?: InviteShareChannels | null;
  /** Left out where the picture cannot be saved yet (phones), which hides Save QR. */
  onSaveQr?: () => void;
  onMissingFriend(): void;
  /** "Have an invite code?"; null hides the row (signed out, answered, past the 30 days). */
  inviteCode: InviteCodeEntry | null;
  /**
   * The page's place, kept by the screen (useReferralListView). The screen swaps this page
   * for today's page at the desktop line, so a page that kept it itself would start over
   * after a rotation, a resize or a fold across it. Left out, the page keeps its own.
   */
  viewState?: ReferralListViewState;
};

type Tab = InviteGuideTab;
type Sheet = "share" | "steps" | "faq" | "code" | null;

/**
 * Green band: back, the page name, the gift and the three lines (drawn 16 16 48).
 * With no bonus to promise (#3101) the title is the page's own "Invite friends" and
 * the bonus line goes; the win-win line stays.
 */
function Band({ bonus, onBack }: { bonus: boolean; onBack(): void }) {
  const g = useGuide();
  const tc = useCopy();
  // The band runs under the status bar; its back row starts below it.
  const insets = useSafeAreaInsets();
  return (
    <View style={{ overflow: "hidden", paddingBottom: 48, paddingHorizontal: 16, paddingTop: insets.top + 16 }} testID="guide-invite-band">
      <GuideGradientFill stops={GUIDE_BAND_STOPS} />
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", width: 64 }}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={onBack} tone="onBand" />
        </View>
        {/* The Profile menu's own words for this page (profile-menu-headline-parity). */}
        <GText accessibilityRole="header" bold color={g.white} size={16} style={{ flex: 1, textAlign: "center" }}>
          {tc(webReferralPage.title)}
        </GText>
        <View style={{ width: 64 }} />
      </View>
      <View style={{ alignItems: "center", marginTop: 16 }}>
        <View style={{ alignItems: "center", backgroundColor: GUIDE_ON_BAND.white, borderRadius: GUIDE_ROUND, height: 64, justifyContent: "center", width: 64 }}>
          <Gift color={GUIDE_ON_BAND.greenText} size={32} />
        </View>
        <GText bold color={g.white} size={22} style={{ marginTop: 16, textAlign: "center" }}>
          {bonus ? tc(COPY.heroTitle) : tc(COPY.tabInvite)}
        </GText>
        <GText color={g.onBandWords} size={14} style={{ marginTop: 4, textAlign: "center" }}>
          {tc(COPY.heroLine)}
        </GText>
        {bonus ? (
          <GText color={g.onBandWordsSoft} size={12} style={{ textAlign: "center" }}>
            {tc(COPY.heroFine)}
          </GText>
        ) : null}
      </View>
    </View>
  );
}

/** Two tabs, drawn 40 high in a 4-padded Surface track; the picked one white with a soft shadow. */
function Tabs({ onChange, value }: { onChange(tab: Tab): void; value: Tab }) {
  const g = useGuide();
  const tc = useCopy();
  // No count on a tab (owner, 2026-10-15): "My friends" whatever the list holds.
  const tabs: ReadonlyArray<{ id: Tab; label: string }> = [
    { id: "invite", label: tc(COPY.tabInvite) },
    { id: "friends", label: tc(COPY.tabFriends) },
  ];
  return (
    <View accessibilityRole="tablist" style={{ backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 4, padding: 4 }}>
      {tabs.map((tab) => {
        const on = tab.id === value;
        return (
          <MotionPressable
            hoverLift={false}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            aria-selected={on}
            key={tab.id}
            onPress={() => {
              // Only a real switch ticks: the tab you are on changes nothing.
              if (!on) playHaptic("segmentChange");
              onChange(tab.id);
            }}
            style={{ alignItems: "center", borderRadius: GUIDE_ROUND, flex: 1, height: 40, justifyContent: "center" }}
          >
            <GuideSelectedFill color={g.raised} radius={GUIDE_ROUND} selected={on} style={{ boxShadow: "0px 1px 3px rgba(16, 24, 20, 0.12)" }} />
            <GText bold={on} color={on ? g.ink : g.ink2} size={14}>
              {tab.label}
            </GText>
          </MotionPressable>
        );
      })}
    </View>
  );
}

/**
 * The bonus row (owner, 2026-10-15): the % badge sized and spaced like the
 * invite card's gift row below it (12 to the words, so both rows' words start
 * together); the percent and what it is a share of. The admin's own line
 * (already in the reader's language) replaces the drawn one. Owner,
 * 2026-10-18: the badge is green on the Tint disc, as the gift row is.
 */
function BonusRow({ limit, line, percent }: { limit: number; line: string | null; percent: number }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 12, marginTop: 32 }}>
      <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 48, justifyContent: "center", width: 48 }} testID="invite-bonus-badge">
        <BadgePercent color={g.green} size={24} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <GText bold size={16}>
          {tc(COPY.bonusTitle, { percent })}
        </GText>
        <GText color={g.ink2} size={14}>
          {line ?? tc(COPY.bonusLine, { limit })}
        </GText>
      </View>
    </View>
  );
}

/** One row of the Line-edged list: 20 Ink icon (the words' colour, owner 2026-10-15), 16 words with an optional 12 Ink 3 line, an arrow. */
function ListRow({ icon: Icon, last = false, line, onPress, title }: { icon: IconComponent; last?: boolean; line?: string; onPress(): void; title: string }) {
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={line ? `${title}, ${line}` : title}
      accessibilityRole="button"
      onPress={onPress}
      pressedTint={g.surface}
      style={{
        alignItems: "center",
        backgroundColor: g.card,
        borderBottomColor: g.line,
        borderBottomWidth: last ? 0 : 1,
        flexDirection: "row",
        gap: 12,
        minHeight: 56,
        paddingHorizontal: 16,
        paddingVertical: 8,
      }}
    >
      <Icon color={g.ink} size={20} />
      <View style={{ flex: 1, gap: 2 }}>
        <GText size={16}>{title}</GText>
        {line ? (
          <GText color={g.ink3} size={12}>
            {line}
          </GText>
        ) : null}
      </View>
      <ChevronRight color={g.ink3} size={16} />
    </MotionPressable>
  );
}

/**
 * Invite friends, from the owner's own draft (canvas "GGC ชวนเพื่อน", boards
 * InvMy1–5, approved 2026-10-14): the green band runs into a white sheet with
 * the homepage's 24 round top; two tabs; the invite card's button opens the QR
 * pop-up; four rows open the how-to and FAQ pop-ups, the missing-friend claim
 * and the invite-code entry. The friends tab keeps today's list.
 */
export function InviteGuide(props: InviteGuideProps) {
  const g = useGuide();
  const { adminLine, friends, inviteCode, onBack, onMissingFriend, percent } = props;
  const limit = props.friendPurchaseLimit ?? REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT;
  const tc = useCopy();
  const ownViewState = useReferralListView();
  const listView = props.viewState ?? ownViewState;
  const { tab } = listView.view;
  const setTab = (next: Tab) => listView.setView((current) => ({ ...current, tab: next }));
  const [sheet, setSheet] = useState<Sheet>(null);
  // Answered and closed: the question is done, so its row goes.
  const showCodeRow = inviteCode !== null && inviteCode.hydrated && !inviteCode.hidden && !(inviteCode.done && sheet !== "code");
  const close = () => setSheet(null);
  return (
    <View style={{ backgroundColor: g.page, paddingBottom: GUIDE_NAV_CLEARANCE }} testID="invite-guide-screen">
      <Band bonus={percent !== null} onBack={onBack} />
      <View style={{ backgroundColor: g.page, borderTopLeftRadius: 24, borderTopRightRadius: 24, marginTop: -24, paddingBottom: 32, paddingHorizontal: 16, paddingTop: 24 }}>
        <Tabs onChange={setTab} value={tab} />
        {tab === "friends" ? (
          <InviteFriendsTab friendPurchaseLimit={limit} friends={friends} friendsState={props.friendsState} viewState={listView} />
        ) : (
          <>
            {percent !== null ? <BonusRow limit={limit} line={adminLine} percent={percent} /> : null}
            {/* No outline, and the button 32 under the words (owner, 2026-10-15). */}
            <View style={{ gap: 32, marginTop: 32, paddingVertical: 16 }}>
              {percent !== null ? (
                <View style={{ alignItems: "center", flexDirection: "row", gap: 12 }}>
                  <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 48, justifyContent: "center", width: 48 }}>
                    <Gift color={g.green} size={24} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <GText bold size={20}>
                      {tc(COPY.giftTitle)}
                    </GText>
                    <GText color={g.ink2} size={12}>
                      {tc(COPY.giftLine)}
                    </GText>
                  </View>
                </View>
              ) : null}
              <GuideButton haptic="sheetOpen" icon={ShareNetwork} label={tc(COPY.inviteButton)} onPress={() => setSheet("share")} />
            </View>
            <View style={{ borderColor: g.line, borderRadius: 16, borderWidth: 1, marginTop: 32, overflow: "hidden" }}>
              <ListRow icon={Info} onPress={() => setSheet("steps")} title={tc(COPY.stepsRow)} />
              <ListRow icon={HelpCircle} onPress={() => setSheet("faq")} title={tc(COPY.faqRow)} />
              <ListRow icon={UserPlus} last={!showCodeRow} line={tc(COPY.missingLine)} onPress={onMissingFriend} title={tc(COPY.missingRow)} />
              {showCodeRow ? <ListRow icon={Ticket} last line={tc(COPY.codeLine)} onPress={() => setSheet("code")} title={tc(COPY.codeRow)} /> : null}
            </View>
          </>
        )}
      </View>
      <GuideSheetPresence>{sheet === "share" ? (
        <InviteShareSheet
          channels={props.shareChannels}
          code={props.code}
          inviteUrl={props.inviteUrl}
          onClose={close}
          onCopyCode={props.onCopyCode}
          onCopyLink={props.onCopyLink}
          onSaveQr={props.onSaveQr}
          onShare={props.onShare}
        />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "steps" ? <InviteStepsSheet limit={limit} onClose={close} percent={percent} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "faq" ? <InviteFaqSheet items={props.faqItems} onClose={close} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{sheet === "code" && inviteCode ? (
        <InviteCodeSheet bonus={{ live: percent !== null, payable: props.sharePayable ?? percent !== null }} entry={inviteCode} onClose={close} />
      ) : null}</GuideSheetPresence>
    </View>
  );
}
