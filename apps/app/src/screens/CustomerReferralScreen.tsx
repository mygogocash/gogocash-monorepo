import {
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  Copy as ContentCopyIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { useState } from "react";
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import {
  useCustomerAccountResource,
  type CustomerAccountResourceResult,
} from "@mobile/account/customerAccountResource";
import { StatusPill } from "@mobile/components/StatusPill";
import { ShoppingBag as ShoppingBagIcon } from "@mobile/theme/icons";
import {
  formatReferralEarned,
  referralFriendTally,
  referralInviteProgress,
  referralInviteTakenBack,
} from "@mobile/referral/referralInviteRow";
import { mapReferralPointsToInviteRows, type ReferralInviteRow } from "@mobile/api/referralMapper";
import { isReferralPointList } from "@mobile/api/referralTypes";
import {
  isReferralResourceBlocking,
  resolveReferralInviteLink,
} from "@mobile/auth/referralInviteUrl";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { canStillNameInviter } from "@mobile/referral/nameInviterEligibility";
import { trackReferralLinkShared } from "@mobile/analytics/events";
import { reportReferralShare } from "@mobile/auth/referralShare";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import {
  FacebookBrandIcon,
  InstagramBrandIcon,
  LinkedInBrandIcon,
  XBrandIcon,
} from "@mobile/components/SocialBrandIcons";
import { WalletSkeleton } from "@mobile/components/Skeleton";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import { CustomerFaqAccordion } from "@mobile/components/CustomerFaqAccordion";
import { ListFilterBar } from "@mobile/components/ListFilterBar";
import { ListPagination } from "@mobile/components/ListPagination";
import { useToast } from "@mobile/hooks/useToast";
import { useActiveLocale, useCopy, useCopyLine } from "@mobile/i18n/useCopy";
import {
  mobileShellLayout,
  webReferralPage,
} from "@mobile/design/webDesignParity";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
import { referralFaqItems } from "@mobile/design/referralFaqVisibility";
import { InviteGuideScreen } from "@mobile/screens/guide/invite/InviteGuideScreen";
import {
  useReferralListView,
  withReferralCategory,
  type ReferralListViewState,
} from "@mobile/screens/guide/invite/inviteListView";
import {
  resolveMarketLiveFeature,
  useSessionAppChrome,
} from "@mobile/navigation/appChrome";
import {
  type ReferralProgramme,
  referralCashBonusPercent,
  useReferralProgramme,
} from "@mobile/api/referralProgramme";
import { applyReferralCopyOverrides } from "@mobile/referral/referralRewardOverrides";
import { useQuestTaskRows } from "@mobile/quest/questTaskResource";
import {
  buildReferralRewardCards,
  FIXTURE_REFERRAL_REWARD_INPUT,
  liveReferralRules,
  referralEarnSubtitle,
} from "@mobile/referral/referralRewardCards";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing, typography } from "@mobile/theme/tokens";
import {
  dataListCardStyle,
  dataListRowCopyStyle,
  dataListRowMetaStyle,
  dataListRowStyle,
  dataListRowTitleStyle,
} from "@mobile/theme/dataListRow";
import { premiumPanelCardStyle } from "@mobile/theme/premiumPanelCard";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { paginateWalletTransactions } from "@mobile/wallet/transactionPagination";
// referral-step-banner.png is no longer used — the steps render as numbered cards.

type SocialLink = (typeof webReferralPage.earn.socialLinks)[number];
type SocialLinkId = SocialLink["id"];

function resolveReferralSocialIconColor(link: SocialLink, colors: ThemeColors): string {
  if (link.id === "x") {
    return pickThemed(colors, link.color, colors.white);
  }
  return link.color;
}

export function CustomerReferralScreen() {
  const tc = useCopy();
  // One read of the offer for the whole screen: the reward card quotes the
  // percentage, ceiling and window, and the invite rows count the same ceiling.
  const programme = useReferralProgramme();
  // #3101 — whether this page may promise the cash bonus at all: the admin
  // switch on and the percentage payable, and the market's rewards live (the
  // reward card's own gate). The steps and the FAQs follow the same answer.
  // Fixtures mode keeps the fixture offer, as the reward card does.
  const referralRewardsLive = resolveMarketLiveFeature(
    useSessionAppChrome().features.referral,
    true,
  );
  const cashBonus =
    referralRewardsLive &&
    (getMobileEnv().accountDataSource === "fixtures"
      ? FIXTURE_REFERRAL_REWARD_INPUT.bonusPercent
      : referralCashBonusPercent(programme)) !== null;
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const session = useMobileSessionSnapshot();
  const mobileEnv = getMobileEnv();
  // The short referral code rides on the profile document once allocated
  // (backfill / registration). Until then the link falls back to the legacy
  // id form — both resolve server-side, so sharing never breaks either way.
  const profileResource = useCustomerAccountResource({
    fixtureData: null,
    resourceId: "profile",
  });
  const profileReferralCode =
    profileResource.status === "ready" &&
    typeof profileResource.data === "object" &&
    profileResource.data !== null &&
    typeof (profileResource.data as { referral_code?: unknown }).referral_code ===
      "string"
      ? ((profileResource.data as { referral_code: string }).referral_code)
      : "";
  const inviteLink = resolveReferralInviteLink({
    frontendUrl: mobileEnv.frontendUrl,
    referralCode: profileReferralCode,
    userId: typeof session?._id === "string" ? session._id : null,
    useFixtures: mobileEnv.accountDataSource === "fixtures",
  });
  const referralResource = useCustomerAccountResource({
    fixtureData: webReferralPage,
    resourceId: "referral",
  });
  const copyWithToast = useCopyWithToast();
  const copyReferralLink = useCopyReferralLink(inviteLink.inviteUrl, copyWithToast);
  // Live referral activity replaces the demo rows when the backend list
  // narrows; fixtures mode keeps the screen-local rows byte-identically.
  const liveInviteRows: ReferralInviteRow[] | null =
    referralResource.status === "empty"
      ? []
      : referralResource.status === "ready" && isReferralPointList(referralResource.data)
        ? mapReferralPointsToInviteRows(referralResource.data)
        : null;
  // Design mix only (gogocash-v2's reads; today's page above keeps its own):
  // the member's own link, never the demo one, and whether "Have an invite
  // code?" may still be asked. Same cached profile query as above.
  const guideInviteLink = useReferralInviteLink();
  const authGuard = useAuthGuardSession();
  // Where the member is on the page: the invite lists' filter, search and pages, the
  // guide's tab and the open reward row. The phone guide gives way to today's page at
  // the desktop line, so the place is kept here, where a rotation, a resize or a fold
  // across the line and back does not reset it.
  const listView = useReferralListView();
  // Hidden while the profile loads (no flash of a row that then vanishes) and
  // when it already says the answer would be refused. A profile that failed
  // or says nothing keeps the row; the API decides on Confirm.
  const inviterQuestionOpen =
    profileResource.status !== "loading" &&
    canStillNameInviter(
      profileResource.status === "ready" ? profileResource.data : null,
      new Date(),
    );

  // Design mix (owner's own draft, approved 2026-10-14): on a phone, Invite friends is the drawn page.
  if (!isDesktop && isDesignMixOn("guideInvite")) {
    const blocking = isReferralResourceBlocking(referralResource.status);
    return (
      <InviteGuideScreen
        code={guideInviteLink.referralCode}
        friends={blocking ? null : resolveInviteRows(liveInviteRows)}
        friendsState={
          blocking ? (
            <CustomerAccountResourceState embedded loadingSkeleton={<WalletSkeleton />} resource={referralResource} resourceLabel="referral activity" />
          ) : null
        }
        inviteUrl={guideInviteLink.inviteUrl}
        inviterQuestionOpen={authGuard.ready && authGuard.isAuthed && inviterQuestionOpen}
        onRefresh={referralResource.retry}
        viewState={listView}
      />
    );
  }

  /*
   * GGC-388 — the blocking states are scoped to the invitation panel, not to the
   * page.
   *
   * This used to early-return the bare resource card, so one failed
   * `GET /point/referral-list` took the invite link, the copy controls, the
   * steps, the shortcuts and even the page title with it. None of those come
   * from that call: the link is built above from the `profile` resource and the
   * session. A member who opened this page to share a link was left with an
   * error card and no link to share.
   *
   * `empty` was already treated this way (#1864 renders the zero-state inside
   * the table, not over the page); `loading`/`error`/`offline`/`disabled` now
   * agree with it. The failure is still surfaced, in the one section that
   * actually depends on the call.
   */
  return (
    <ProfileSubPageFrame onRefresh={referralResource.retry} title={tc(webReferralPage.title)}>
      {/* Direct children of the frame, not wrapped: a single gapless wrapper swallows the
          frame's locked 24 and the sections render flush. */}
      <ReferralEarnCard
        programme={programme}
        displayLink={inviteLink.displayLink}
        inviteUrl={inviteLink.inviteUrl}
        isDesktop={isDesktop}
        onCopyCode={() => {
          // Copying the CODE is a send too, and the only one the existing
          // analytics event never covered. Recorded here rather than added to
          // that event: this is our own database, on a different footing.
          void reportReferralShare({ channel: "code_copy" });
          void copyWithToast(inviteLink.referralCode);
        }}
        onCopyLink={copyReferralLink}
        onOpenReward={(openReward) => listView.setView((current) => ({ ...current, openReward }))}
        openReward={listView.view.openReward}
        referralCode={inviteLink.referralCode}
      />
      <ReferralInvitationPanel
        friendPurchaseLimit={programme?.maxConversions}
        liveRows={liveInviteRows}
        resource={referralResource}
        viewState={listView}
      />
      <ReferralStepsSection cashBonus={cashBonus} />
      {/* Owner placement 2026-08-15: referral points are earned here and spent there, so
          the withdraw card sits after the invite activity rather than above it. */}
      {/* "Report your Missing Invite" joins Withdraw here rather than sitting
          as a form in the middle of the page (owner call 2026-09-16): this is a
          share-and-earn page, and the very large majority have nothing to
          report. Same route the missing-orders claim takes from its own host
          page. */}
      <ShortcutCardGroup cards={["withdraw", "missingInvite"]} />
      <ReferralFaqsSection cashBonus={cashBonus} programme={programme} />
    </ProfileSubPageFrame>
  );
}

// Shared toast + haptic after a successful clipboard write. Reuses the existing
// translated "Copied to clipboard" string (tc reverse-looks it up to the
// walletTransactionsCopied catalog key → Thai "คัดลอกแล้ว"), so no new copy is
// added. Used by both the invite-link and referral-code boxes (#2347).
function useCopyWithToast(): (text: string) => Promise<boolean> {
  const tc = useCopy();
  const toast = useToast();
  return (text: string) =>
    copyToClipboard(text).then((copied) => {
      if (!copied) {
        return false;
      }
      toast.show(tc("Copied to clipboard"));
      playHaptic("valueCopied");
      return true;
    });
}

// Copy the referral link, then confirm. Shared by the copy button and the
// Instagram social action (which copies the link rather than opening a share
// sheet). Analytics stays on this path only — copying the short code is not
// a link share.
function useCopyReferralLink(
  inviteUrl: string,
  copyWithToast: (text: string) => Promise<boolean>,
): (options?: { shareChannel?: string }) => void {
  return (options?: { shareChannel?: string }) => {
    const shareChannel = options?.shareChannel ?? "copy";
    trackReferralLinkShared(null, { shareChannel, sourceSection: "referral" });
    // The same send, written to our OWN database. The event above reaches us
    // only if this member accepted analytics, and lands in a third party's
    // store; the funnel needs every share, in ours.
    void reportReferralShare({ channel: shareChannel });
    void copyWithToast(inviteUrl);
  };
}

/*
 * The mint sweep under the two copy controls — the base layer of the My Wallet hero's
 * glass panel, which is the surface the owner pointed at.
 *
 * Painted through LinearGradientFill (Svg) rather than the wallet's `backgroundImage`
 * string: that property is react-native-web only, so a CSS gradient here would fade in the
 * browser and render flat on the shipped phone.
 */
/*
 * Mint sweep, green family: the old sky-blue start fought the solid green
 * band the capsule floats on. Field labels (#0B4A38) clear AA on every stop
 * (pinned in referral-earn-card-two-tone).
 */
const EARN_PANEL_STOPS = [
  ["0", "#93D8B4"],
  ["0.5", "#B9E9D2"],
  ["1", "#D6F3E3"],
] as const;

/*
 * Lets a test find the copy panel through the control inside it rather than through a
 * generated class name — the same handle `account-wallet-hero` gives the wallet card.
 */
const EARN_PANEL_TEST_ID = "referral-earn-panel";

/*
 * One constant for the capsule's curve, because the band behind it has to bend on exactly
 * the same radius — two literals here would drift and reopen the green corner wedges.
 */
const EARN_PANEL_RADIUS = 20;

function ReferralEarnCard({
  displayLink,
  inviteUrl,
  isDesktop,
  onCopyCode,
  onCopyLink,
  onOpenReward,
  openReward,
  programme,
  referralCode,
}: {
  displayLink: string;
  inviteUrl: string;
  isDesktop: boolean;
  onCopyCode: () => void;
  onCopyLink: (options?: { shareChannel?: string }) => void;
  onOpenReward: (kind: "cash" | "points" | null) => void;
  /**
   * Which reward row is open, if any. One at a time: both open is two screens of
   * copy again, which is the thing this replaced. The screen keeps it across the
   * desktop line.
   */
  openReward: "cash" | "points" | null;
  programme: ReferralProgramme | undefined;
  referralCode: string;
}) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  /*
   * The capsule's real box. A percentage-sized Svg measures against a parent
   * that is still growing, so the fade rendered narrower than the capsule and
   * sat offset inside it — square edges showing against the green rather than
   * filling it. `overflow: "hidden"` cannot correct that: the fill was smaller
   * than the clip, not larger. Same fix MobileTabletHomeHeader already uses.
   */
  const [earnPanelSize, setEarnPanelSize] = useState<{
    height: number;
    width: number;
  } | null>(null);
  // Reward-row lines go through tcLine, not tc: a sentence an operator wrote in
  // the admin Referral programme page arrives already in the reader's language
  // and must not be looked up again.
  const tcLine = useCopyLine();
  const locale = useActiveLocale();
  // What this screen can honestly promise today: cash only while the admin
  // bonus switch is on and the live percentage is payable (#3101), quest
  // points only while a referral quest runs.
  // The per-market kill switch an operator flips in Country OS. It used to be
  // read alongside the ฿20 environment flag; that flag is gone, so the market
  // state is the whole gate now. A market set to "hidden" promises nothing —
  // the invite mechanics stay, only the rewards go quiet.
  const chrome = useSessionAppChrome();
  const referralLive = resolveMarketLiveFeature(chrome.features.referral, true);
  const questTasks = useQuestTaskRows();
  // Fixtures mode has neither input — the percentage needs an authenticated GET
  // and the quest rows need a running quest — so the screen would review as its
  // own empty state. Same branch the invite link already takes.
  const builtCards = referralLive
    ? buildReferralRewardCards(
        getMobileEnv().accountDataSource === "fixtures"
          ? FIXTURE_REFERRAL_REWARD_INPUT
          : {
              bonusPercent: referralCashBonusPercent(programme),
              friendPurchaseLimit: programme?.maxConversions,
              purchaseWindowDays: programme?.windowDays,
              questTasks: questTasks.rows,
            },
      )
    : [];
  /*
   * The operator's own sentences, from the admin Referral programme page, laid
   * over the ones that ship in the app. Nothing set — or no answer from the API
   * at all — leaves the shipped copy exactly as it is, which is why this can
   * ship before anyone has typed into that page.
   */
  const rewardCards = applyReferralCopyOverrides(
    builtCards,
    programme?.copy,
    locale,
  );
  const earnSubtitle = referralEarnSubtitle(rewardCards);
  // #2347 — each box owns its own confirmation. A shared `copied` flag made
  // tapping the code box flip the link row to "Copied!" while the pressed
  // row stayed unchanged.
  const [copiedTarget, setCopiedTarget] = useState<"link" | "code" | null>(
    null,
  );
  const confirmCopied = (target: "link" | "code") => {
    setCopiedTarget(target);
    setTimeout(() => {
      setCopiedTarget((current) => (current === target ? null : current));
    }, 1600);
  };
  const handleCopyLink = () => {
    onCopyLink();
    confirmCopied("link");
  };
  const handleCopyCode = () => {
    onCopyCode();
    confirmCopied("code");
  };
  return (
    <View style={styles.earnCard}>
      {/* Owner call 2026-08-15 (option B of four, shown in preview): the heading takes a
          solid green band, the way the My Wallet hero opens. */}
      <View style={[styles.earnBand, isDesktop ? styles.earnBandDesktop : null]}>
        <View style={[styles.earnHeader, isDesktop ? styles.earnHeaderDesktop : null]}>
          <Text numberOfLines={2} style={[styles.earnTitle, styles.earnBandTitle]}>
            {tc(webReferralPage.earn.title)}
          </Text>
          {/* The subtitle is derived from the same cards below it, so the two can
              never contradict each other — the old one stopped mid-sentence at
              "For each friend that you invite" once its ฿20 pill was hidden. */}
          <Text numberOfLines={2} style={[styles.earnBodyText, styles.earnBandBody]}>
            {tc(earnSubtitle.text)}
          </Text>
        </View>
        {/*
          * One row per reward, led by its NUMBER.
          *
          * These were two full cards of copy sitting between the promise and the
          * share control, which pushed the link — this page's whole job — off the
          * first screen of a phone. The card exists to answer one question, "what
          * do I get", and a figure answers it faster than a sentence does.
          *
          * The rule and the full explanation are one tap away rather than deleted:
          * the percentage, the ten-purchase ceiling and the 90-day window are what
          * make the offer trustworthy. They are read once, not on every visit.
          */}
        {rewardCards.length > 0 ? (
          <View
            style={[
              styles.rewardRows,
              isDesktop ? styles.rewardCardsDesktop : null,
            ]}
          >
            {rewardCards.map((card) => {
              const open = openReward === card.kind;
              return (
                <View key={card.kind} style={styles.rewardRow}>
                  <View style={styles.rewardRowLead}>
                    <Text style={styles.rewardRowValue}>{card.lead.value}</Text>
                    <Text style={styles.rewardRowLabel}>
                      {tcLine(card.lead.label)}
                    </Text>
                  </View>
                  {open ? (
                    <>
                      <View style={styles.rewardRowRule} />
                      <Text style={styles.rewardCardBody}>
                        {tcLine(card.body)}
                      </Text>
                      {card.fine ? (
                        <Text style={styles.rewardCardFine}>
                          {tcLine(card.fine)}
                        </Text>
                      ) : null}
                    </>
                  ) : null}
                  <View style={styles.rewardRowFoot}>
                    <Text style={styles.rewardRowTag}>{tcLine(card.tag)}</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: open }}
                      /* accessibilityState alone leaves aria-expanded UNSET on
                         web — the same gap the FAQ accordion documents. */
                      aria-expanded={open}
                      hitSlop={TAP_TARGET_HIT_SLOP}
                      onPress={() =>
                        onOpenReward(open ? null : card.kind)
                      }
                      style={styles.rewardRowMore}
                    >
                      <Text style={styles.rewardRowMoreText}>
                        {tc(open ? "Show less" : "View more")}
                      </Text>
                      {/* Rotated by WRAPPING it: the glyph is an svg whose own
                          `style` does not carry a transform reliably. */}
                      <View style={open ? styles.rewardsChevronOpen : null}>
                        <ChevronDownIcon
                          color={colors.accentSoft}
                          size={16}
                          strokeWidth={typography.iconStrokeWidth}
                        />
                      </View>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        ) : null}
        {/* The owner's one amendment to the previewed option: rounded on all four sides,
            so the copy area reads as a capsule floating on the band rather than a panel
            joined to it. It therefore sits INSIDE the band — the green wraps every corner.
            `overflow` is what keeps the gradient's square corners inside the radius. */}
        <View
          onLayout={(event) => {
            const { height, width } = event.nativeEvent.layout;
            setEarnPanelSize((previous) =>
              previous?.height === height && previous?.width === width
                ? previous
                : { height, width },
            );
          }}
          style={styles.earnPanel}
          testID={EARN_PANEL_TEST_ID}
        >
          {/* Keyed on the measured box: without a remount the Svg keeps its
              first viewBox, and the fade stops covering the moment the capsule
              reflows — a longer invite link or a translated label does it. */}
          <LinearGradientFill
            key={earnPanelSize ? `${earnPanelSize.width}x${earnPanelSize.height}` : "pending"}
            direction="toRight"
            size={earnPanelSize ?? undefined}
            stops={EARN_PANEL_STOPS}
          />
          <View style={styles.copySection}>
          <View style={styles.copyGroup}>
            <Text style={styles.copyFieldLabel}>
              {tc(webReferralPage.earn.shareTitle)}
            </Text>
            <MotionPressable
              accessibilityLabel={tc("Copy referral link")}
              accessibilityRole="button"
              hitSlop={8}
              onPress={handleCopyLink}
              pressScale={0.99}
              style={styles.copyField}
            >
              <Text numberOfLines={1} style={styles.copyFieldValue}>
                {copiedTarget === "link"
                  ? tc("Copied!")
                  : `${tc(webReferralPage.earn.inviteLinkLabel)} : ${displayLink}`}
              </Text>
              {copiedTarget === "link" ? (
                <CheckIcon
                  color={colors.primaryDark}
                  size={18}
                  strokeWidth={typography.iconStrokeWidth}
                />
              ) : (
                <ContentCopyIcon
                  color={colors.primaryDark}
                  size={18}
                  strokeWidth={typography.iconStrokeWidth}
                />
              )}
            </MotionPressable>
          </View>
          {/* The SAME white box as the link above (founder call): both do the same job, so
              neither is weighted above the other. */}
          <View style={styles.copyGroup}>
            <Text style={styles.copyFieldLabel}>{tc("Referral code")}</Text>
            <MotionPressable
              accessibilityLabel={tc("Copy referral code")}
              accessibilityRole="button"
              hitSlop={8}
              onPress={handleCopyCode}
              pressScale={0.99}
              style={styles.copyField}
            >
              <Text numberOfLines={1} style={styles.copyFieldValue}>
                {copiedTarget === "code" ? tc("Copied!") : referralCode}
              </Text>
              {copiedTarget === "code" ? (
                <CheckIcon
                  color={colors.primaryDark}
                  size={18}
                  strokeWidth={typography.iconStrokeWidth}
                />
              ) : (
                <ContentCopyIcon
                  color={colors.primaryDark}
                  size={18}
                  strokeWidth={typography.iconStrokeWidth}
                />
              )}
            </MotionPressable>
          </View>
          </View>
        </View>
      </View>
      {/* Back on the card's own white, below the band — the share row keeps the surface it
          already had, so its four brand marks are read against the same background. */}
      <View style={[styles.earnBody, isDesktop ? styles.earnBodyDesktop : null]}>
        <View style={styles.socialSection}>
          <Text numberOfLines={2} style={styles.earnBodyText}>
            {tc(webReferralPage.earn.socialTitle)}
          </Text>
          <View accessibilityRole="list" style={styles.socialRow}>
            {webReferralPage.earn.socialLinks.map((link) => (
              <SocialIconButton
                key={link.id}
                inviteUrl={inviteUrl}
                link={link}
                onCopyLink={onCopyLink}
              />
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

function shareUrlEncoded(url: string): string {
  return encodeURIComponent(url);
}

function openReferralShare(kind: Exclude<SocialLinkId, "instagram">, inviteUrl: string) {
  trackReferralLinkShared(null, {
    shareChannel: kind,
    sourceSection: "referral",
  });
  void reportReferralShare({ channel: kind });
  const encodedUrl = shareUrlEncoded(inviteUrl);
  const urls = {
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${encodedUrl}`,
    x: `https://twitter.com/intent/tweet?url=${encodedUrl}`,
  } as const;
  const url = urls[kind];
  openExternalUrl(url);
}

function handleSocialPress(
  id: SocialLinkId,
  inviteUrl: string,
  onCopyLink: (options?: { shareChannel?: string }) => void,
) {
  if (id === "instagram") {
    // Instagram has no share URL — copy the link and tag the channel once.
    onCopyLink({ shareChannel: "instagram" });
    return;
  }

  openReferralShare(id, inviteUrl);
}

function SocialIconButton({
  inviteUrl,
  link,
  onCopyLink,
}: {
  inviteUrl: string;
  link: SocialLink;
  onCopyLink: (options?: { shareChannel?: string }) => void;
}) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const { colors } = useTheme();
  const iconColor = resolveReferralSocialIconColor(link, colors);
  return (
    <MotionPressable
      accessibilityLabel={link.label}
      accessibilityRole="button"
      hitSlop={8}
      onPress={() => handleSocialPress(link.id, inviteUrl, onCopyLink)}
      pressScale={0.92}
      style={styles.socialButton}
    >
      {link.id === "facebook" ? <FacebookBrandIcon color={iconColor} size={24} /> : null}
      {link.id === "linkedin" ? <LinkedInBrandIcon color={iconColor} size={24} /> : null}
      {link.id === "instagram" ? <InstagramBrandIcon color={iconColor} size={24} /> : null}
      {link.id === "x" ? <XBrandIcon color={iconColor} size={24} /> : null}
    </MotionPressable>
  );
}

// Local categorized invite rows so the tabs can FILTER like the web (All / Created Account / Shopped
// with Us). The shared webReferralPage fixture ships a single uncategorized row and is owned by parallel
// work, so the demo rows live here. Tab index → row category (null = show all rows).
const REFERRAL_TAB_CATEGORIES = [null, "account", "shop"] as const;

/*
 * Demo rows, one per state the real screen can be in: a friend who has only
 * joined, one part-way through the ten purchases that pay their inviter, and one
 * who has used all ten. Live rows get the same fields from the API
 * (`has_shopped`, `bonus_conversion_count`, `bonus_earned`).
 */
const REFERRAL_INVITE_ROWS: readonly ReferralInviteRow[] = [
  { date: "3/28/2026", user: "FriendInvite", point: "120 points", status: "Success", category: "account", bonusConversionCount: 0, bonusEarned: 0, bonusCurrency: "THB" },
  { date: "3/24/2026", user: "NeighborJoin", point: "120 points", status: "Success", category: "account", bonusConversionCount: 0, bonusEarned: 0, bonusCurrency: "THB" },
  { date: "3/19/2026", user: "ShopBuddy", point: "80 points", status: "Success", category: "shop", bonusConversionCount: 3, bonusEarned: 120, bonusCurrency: "THB" },
  { date: "3/12/2026", user: "DealMate", point: "80 points", status: "Success", category: "shop", bonusConversionCount: 10, bonusEarned: 380, bonusCurrency: "THB" },
];

/**
 * Stable ids for the shared tab strip, in the same order as
 * `webReferralPage.invitation.tabs` and `REFERRAL_TAB_CATEGORIES`.
 *
 * Named rather than derived from array position so a reordered fixture reorders the LABELS
 * without silently repointing what each tab filters to.
 */
const referralInvitationTabIds = ["all", "createdAccount", "shoppedWithUs"] as const;

/*
 * #2348 — demo rows are fixtures-only. In backend mode a malformed 200 used to
 * land here as `liveRows === null` and invent four Success invites. The resource
 * layer now errors those payloads; this empty fallback is belt and braces so a
 * future regression cannot render fake points as real money.
 *
 * Shared by the table and the two numbers above it: a summary resolved
 * separately would say "0 friends" over a table showing four.
 */
function resolveInviteRows(
  liveRows: ReferralInviteRow[] | null,
): readonly ReferralInviteRow[] {
  if (liveRows) return liveRows;
  return getMobileEnv().accountDataSource === "fixtures" ? REFERRAL_INVITE_ROWS : [];
}

/**
 * Two numbers above the invitation list: friends invited, and how many of them
 * have shopped. Design 03, chosen by the owner on 2026-09-18.
 *
 * The list underneath answers "how is each friend doing?". This answers the one
 * that comes first — "is any of this working?" — without making the member count
 * rows across pages. Link opens were deliberately left out: they were counted
 * per device, so one friend on a phone and a laptop read as two people.
 *
 * It takes the WHOLE list, never the filtered page, so switching tabs or typing
 * a search cannot move it.
 */
function ReferralFriendTallyCard({ rows }: { rows: readonly ReferralInviteRow[] }) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const tc = useCopy();
  const tally = referralFriendTally(rows);

  /* Nobody yet: two zeroes and an empty bar read as a scoreboard they are
     losing, and a member who has only just arrived has done nothing wrong. */
  if (tally.invited === 0) return null;

  /*
   * Split rather than substituted. The two numbers carry their own weight
   * inside a sentence whose word order moves with the language — Thai puts the
   * count in the middle — and a string that has already been formatted cannot
   * have part of it styled afterwards.
   */
  const parts = tc("{count} of {total} friends have shopped").split(
    /(\{count\}|\{total\})/,
  );
  const notYet = tally.invited - tally.shopped;

  return (
    <View style={styles.tallyCard}>
      <Text style={styles.tallyLine}>
        {parts.map((part, index) =>
          part === "{count}" || part === "{total}" ? (
            <Text key={index} style={styles.tallyCount}>
              {part === "{count}" ? tally.shopped : tally.invited}
            </Text>
          ) : (
            part
          ),
        )}
      </Text>

      {/* One track, filled by proportion — the same shape the wallet uses for a
          share of a whole, rather than a second bar convention. */}
      <View style={styles.tallyTrack}>
        {tally.shopped > 0 ? (
          <View style={[styles.tallyFill, { flex: tally.shopped }]} />
        ) : null}
        {notYet > 0 ? <View style={{ flex: notYet }} /> : null}
      </View>

      <View style={styles.tallyLegend}>
        {tally.shopped > 0 ? (
          <Text style={styles.tallyLegendText}>{tc("shopped")}</Text>
        ) : null}
        {notYet > 0 ? (
          <Text style={[styles.tallyLegendText, styles.tallyLegendRight]}>
            {tc("not yet")}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ReferralInvitationPanel({
  friendPurchaseLimit,
  liveRows,
  resource,
  viewState,
}: {
  friendPurchaseLimit: number | undefined;
  liveRows: ReferralInviteRow[] | null;
  resource: CustomerAccountResourceResult<unknown>;
  /**
   * The list's place, kept by the screen (useReferralListView). The screen swaps this page
   * for the phone guide at the desktop line, so a list that kept it itself would start over
   * after a rotation, a resize or a fold across it. Left out, the list keeps its own.
   */
  viewState?: ReferralListViewState;
}) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const tc = useCopy();
  const ownViewState = useReferralListView();
  const { view, setView } = viewState ?? ownViewState;
  const { page, search } = view;
  // One filter with the phone guide's chips: the tab is the category's place in REFERRAL_TAB_CATEGORIES.
  const activeTab = Math.max(0, REFERRAL_TAB_CATEGORIES.indexOf(view.category === "all" ? null : view.category));
  const setActiveTab = (index: number) =>
    setView((current) => withReferralCategory(current, REFERRAL_TAB_CATEGORIES[index] ?? "all"));
  const setSearch = (next: string) => setView((current) => ({ ...current, search: next }));
  const setPage = (next: number) => setView((current) => ({ ...current, page: next }));
  const blocking = isReferralResourceBlocking(resource.status);
  /*
   * Every narrowing control sends the member back to page 1. `paginateWalletTransactions`
   * clamps an out-of-range page as a backstop, but someone on page 3 who types a search
   * expects the top of the new results, not the last page of them.
   */
  const applyFilter = (change: () => void) => {
    change();
    setPage(1);
  };
  return (
    <View style={styles.invitationSection}>
      <Text style={styles.invitationTitle}>{tc(webReferralPage.invitation.title)}</Text>
      {/* The tabs and the search box are hidden while the list is unavailable: both
          narrow rows that do not exist yet, and a search field over an error card
          tells a member their invites are there and merely filtered out. */}
      {blocking ? null : (
        <>
          {/* Above the narrowing controls on purpose: it counts the whole
              programme, and a summary sitting under a tab would read as a
              description of that tab. */}
          <ReferralFriendTallyCard rows={resolveInviteRows(liveRows)} />
          {/* The shared strip is keyed by id; the table still filters by POSITION through
              REFERRAL_TAB_CATEGORIES, so the two are mapped here rather than reworking the
              filter — the design changed, the behaviour did not. */}
          <CustomerSectionTabs
            items={webReferralPage.invitation.tabs.map((label, index) => ({
              id: referralInvitationTabIds[index],
              label: tc(label),
            }))}
            onValueChange={(id) =>
              applyFilter(() => setActiveTab(referralInvitationTabIds.indexOf(id)))
            }
            value={referralInvitationTabIds[activeTab]}
          />
          {/* Search only: the tabs above already filter by category, so a pill row would be a
              second control doing the same job. ListFilterBar draws none when handed []. */}
          <ListFilterBar
            filters={[]}
            onSearchChange={(next) => applyFilter(() => setSearch(next))}
            searchValue={search}
          />
        </>
      )}
      {blocking ? (
        /* GGC-388 — the list's own loading/error/offline state, in the list's own
           card. `embedded` is the same treatment the #1864 zero-state takes, so
           the section keeps its heading and the page above it keeps working. */
        <View style={styles.tableCard}>
          <CustomerAccountResourceState
            embedded
            loadingSkeleton={<WalletSkeleton />}
            resource={resource}
            resourceLabel="referral activity"
          />
        </View>
      ) : (
        <ReferralInvitationTable
          activeTab={activeTab}
          friendPurchaseLimit={friendPurchaseLimit}
          liveRows={liveRows}
          onChangePage={setPage}
          // The reset closure lives with the state it clears (the bar and the table own no
          // filter state); the table only decides WHEN to offer it (#1864).
          onClearSearch={() => applyFilter(() => setSearch(""))}
          page={page}
          search={search}
        />
      )}
    </View>
  );
}

/**
 * One friend, as two stages and a counter.
 *
 * The friend made an account, then the friend started buying — and the buying
 * half is also a count, because the cash bonus pays on their first ten approved
 * purchases and nothing after that. Ten dots, one filled per purchase that paid.
 *
 * No quest points and no status word: points are a separate system, and with the
 * points gone the status had nothing left to describe.
 */
function ReferralInviteRow({ friendPurchaseLimit, row }: { friendPurchaseLimit: number | undefined; row: ReferralInviteRow }) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const progress = referralInviteProgress(row, friendPurchaseLimit);
  // `tc` substitutes AFTER the lookup, so the number never lands inside the key.
  const label = tc(progress.label.text, progress.label.values);

  return (
    <View style={styles.inviteRow}>
      <View style={styles.inviteCopy}>
        <Text numberOfLines={1} style={styles.inviteUser}>
          {row.user}
        </Text>
        <Text numberOfLines={1} style={styles.inviteMeta}>
          {tc("Joined {date}", { date: row.date })}
        </Text>
        <View style={styles.inviteProgress}>
          {/* Bound once so the closure below keeps the narrowing. */}
          {progress.dots !== null ? (() => {
            const dots = progress.dots;
            return (
            <>
              <View style={styles.inviteDots}>
                {Array.from({ length: dots.total }, (_, index) => (
                  <View
                    key={index}
                    style={[
                      styles.inviteDot,
                      index < dots.filled && styles.inviteDotFilled,
                    ]}
                  />
                ))}
              </View>
              <Text style={styles.inviteProgressLabel}>{label}</Text>
            </>
          );})() : (
            /* The SHARED pill, in its quiet tone — not a bespoke tag. A friend
               who joined and has not shopped yet has done nothing wrong, so the
               fill and the alarm colour both stay off. */
            <StatusPill
              icon={
                <ShoppingBagIcon
                  color={colors.muted}
                  size={11}
                  strokeWidth={typography.iconStrokeWidth}
                />
              }
              label={label}
              tone="outline"
            />
          )}
        </View>
      </View>
      <View style={styles.inviteEarned}>
        <Text
          style={[
            styles.inviteEarnedAmount,
            row.bonusEarned <= 0 && styles.inviteEarnedZero,
          ]}
        >
          {formatReferralEarned(row.bonusEarned, row.bonusCurrency)}
        </Text>
        <Text style={styles.inviteEarnedCaption}>{tc("earned")}</Text>
        {referralInviteTakenBack(row) ? (
          <Text
            style={styles.inviteEarnedCaption}
            testID="referral-invite-taken-back"
          >
            {tc("Taken back")}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function ReferralInvitationTable({
  activeTab,
  friendPurchaseLimit,
  liveRows,
  onChangePage,
  onClearSearch,
  page,
  search,
}: {
  activeTab: number;
  friendPurchaseLimit: number | undefined;
  liveRows: ReferralInviteRow[] | null;
  onChangePage: (page: number) => void;
  onClearSearch: () => void;
  page: number;
  search: string;
}) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const tc = useCopy();
  const category = REFERRAL_TAB_CATEGORIES[activeTab] ?? null;
  // #2348 — demo rows are fixtures-only. In backend mode a malformed 200 used
  // to land here as `liveRows === null` and invent four Success invites. The
  // resource layer now errors those payloads; this empty fallback is belt and
  // braces so a future regression cannot render fake points as real money.
  const sourceRows = resolveInviteRows(liveRows);
  const byCategory = category
    ? sourceRows.filter((row) => row.category === category)
    : sourceRows;
  /* Matched across every field the row actually shows: someone who can see "Success" or a
     date on screen may reasonably type either. */
  const query = search.trim().toLowerCase();
  /*
   * Matched across the fields the row actually SHOWS. The quest points and the
   * status word left this row with the redesign, and searching text nobody can
   * see is how a member ends up with a result they cannot explain.
   */
  const rows = query
    ? byCategory.filter((row) =>
        [row.user, row.date].some((field) => field.toLowerCase().includes(query)),
      )
    : byCategory;
  const { pageCount, pageRows, safePage } = paginateWalletTransactions(rows, page);
  const showEmptyInvites = rows.length === 0;
  return (
    <View style={styles.tableCard}>
      {showEmptyInvites ? (
        /* #1864 — the shared empty state, split by WHY it is empty. Filtering here
           is search-only (the tabs are views, not filters), so a typed query that
           matched nothing is a no-results answer with a clear-search reset; the
           invite pitch is reserved for a member who truly has no invites. */
        query ? (
          <CustomerRouteState
            action={{ label: tc("Clear search"), onPress: onClearSearch }}
            body={tc("Try a different search.")}
            embedded
            reason="no-results"
            title={tc("No invites match")}
            variant="empty"
          />
        ) : (
          <CustomerRouteState
            body={tc("Share with friends and earn rewards together!")}
            embedded
            reason="zero"
            title={tc("It's been a while since your last invite.")}
            variant="empty"
            wide
          />
        )
      ) : (
        pageRows.map((row) => (
          <ReferralInviteRow friendPurchaseLimit={friendPurchaseLimit} key={`${row.date}-${row.user}`} row={row} />
        ))
      )}
      {/* Hidden for a single page: a "Page 1 of 1" toolbar is noise, and the empty state
          already explains an empty result. */}
      {pageCount > 1 ? (
        <ListPagination
          accessibilityLabel={tc("Invite pages")}
          onChangePage={(next) => onChangePage(Math.min(Math.max(next, 1), pageCount))}
          page={safePage}
          pageCount={pageCount}
          placement="bottom"
          summaryTemplate={REFERRAL_INVITE_PAGE_SUMMARY_TEMPLATE}
          testIDPrefix="referral-invite-pagination"
          total={rows.length}
        />
      ) : null}
    </View>
  );
}

/** The step that promises cash; it shows only while the cash bonus may be promised (#3101). */
const REFERRAL_CASH_STEP: string = webReferralPage.steps.bullets[2];

const REFERRAL_INVITE_PAGE_SUMMARY_TEMPLATE =
  "Page {page} of {pageCount} · {total} invites";

// Premium "how it works": the 3 fixture steps as numbered cards (was a single flat banner image),
// so the copy → share → earn flow is scannable at a glance.
function ReferralStepsSection({ cashBonus }: { cashBonus: boolean }) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const tc = useCopy();
  // #3101 — with the bonus off the step that promises cash is dropped, the
  // way the invite guide's steps sheet drops its own third step.
  const bullets = webReferralPage.steps.bullets.filter(
    (bullet) => cashBonus || bullet !== REFERRAL_CASH_STEP,
  );
  return (
    <View style={styles.stepsSection}>
      <Text style={styles.stepsKicker}>{tc(webReferralPage.steps.kicker)}</Text>
      <Text style={styles.stepsTitle}>{tc(webReferralPage.steps.title)}</Text>
      <View style={styles.stepsList}>
        {bullets.map((bullet, index) => (
          <View key={bullet} style={styles.stepCard}>
            <View style={styles.stepNumberBadge}>
              <Text style={styles.stepNumberText}>{index + 1}</Text>
            </View>
            <Text style={styles.stepCardText}>{tc(bullet)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function ReferralFaqsSection({
  cashBonus,
  programme,
}: {
  cashBonus: boolean;
  programme: ReferralProgramme | undefined;
}) {
  const styles = useThemedStyles(createReferralScreenStyles);
  const tc = useCopy();
  // #2586 — same quest rows (react-query dedupes the GET) and the same gate the
  // points card reads, so the payout answer matches the card's rules.
  const referralRules = liveReferralRules(useQuestTaskRows().rows);
  return (
    <View style={styles.faqSection}>
      <Text style={styles.faqTitle}>{tc(webReferralPage.faq.title)}</Text>
      {/* Three answers presupposed the deleted ฿20 reward; the shared module
          drops them in every build, since there is no longer a state in which
          they would be true. Two answers written for the rules we actually run
          took their place, and Tracking Disclaimers always shows. */}
      <CustomerFaqAccordion
        items={referralFaqItems({
          cashBonus,
          friendPurchaseLimit: programme?.maxConversions,
          purchaseWindowDays: programme?.windowDays,
          referralRules,
        })}
      />
    </View>
  );
}

function createReferralScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  /*
   * Still the shared panel card — same white, same border, same radius, same shadow. What
   * moved is the padding: the band and the body each own their own inset now, so the card
   * itself is a clipping shell and the green can run edge to edge.
   */
  earnCard: premiumPanelCardStyle(colors, {
    overflow: "hidden",
  }),
  /*
   * Top inset only.
   *
   * No SIDE padding (owner call, second pass): the capsule fills the band edge to edge, so
   * that inset belongs to the heading, the one child that still needs it.
   *
   * No BOTTOM padding (owner call, third pass): the capsule is the band's last child, so any
   * bottom padding here paints a green strip between it and the white body below.
   */
  earnBand: {
    backgroundColor: colors.primaryDark,
    /* Matches the capsule's own bottom curve. The band is behind it and exactly as wide, so
       without this the capsule's rounded bottom corners are windows onto the green. */
    borderBottomLeftRadius: EARN_PANEL_RADIUS,
    borderBottomRightRadius: EARN_PANEL_RADIUS,
    gap: 28,
    paddingTop: spacing.md,
  },
  earnBandDesktop: {
    paddingTop: 32,
  },
  earnBody: {
    padding: spacing.md,
  },
  earnBodyDesktop: {
    padding: 32,
  },
  /*
   * The capsule. Rounded on all four sides (owner amendment), full width of the band, and
   * closing it — so the green wraps its top two corners only.
   *
   * `overflow: hidden` is load-bearing, not tidiness: LinearGradientFill lays an absolutely
   * positioned Svg across the whole box, and its square corners render outside the radius
   * on native without it.
   */
  earnPanel: {
    borderRadius: EARN_PANEL_RADIUS,
    overflow: "hidden",
    padding: spacing.md,
  },
  earnContent: {
    gap: 28,
  },
  /* Carries the side inset the band gave up, so the heading keeps its margin while the
     capsule below it runs the full width. */
  earnHeader: {
    gap: 10,
    paddingHorizontal: spacing.md,
  },
  earnHeaderDesktop: {
    paddingHorizontal: 32,
  },
  earnTitle: sectionHeaderStyle(colors),
  /*
   * The heading and subtitle colour ONLY — kept off `earnTitle` so the locked
   * section header stays the one source of its size, weight and line height.
   *
   * Both were light until 2026-09-10 and both failed badly on this band.
   * Measured in the running app, because two comments in this file disagreed:
   *
   *   white               1.80:1   <- was the title
   *   #CFF5E8             1.53:1   <- was the subtitle
   *   onPrimaryDark       9.25:1   dark, and 5.60:1 on the light theme's band
   *
   * Large text needs 3:1. Hierarchy comes from size and weight, which is already
   * 26/800 against 15/400 — it never needed to come from lightness.
   */
  earnBandTitle: {
    color: colors.onPrimaryDark,
  },
  earnBandBody: {
    color: colors.onPrimaryDark,
  },
  rewardsChevronOpen: { transform: [{ rotate: "180deg" }] },
  /* Both of the card's body lines (founder call 2026-08-14): the subtitle and the social
     heading share ONE regular-weight style, so the pair cannot drift the way this card's
     four separate type sizes did. */
  earnBodyText: {
    color: colors.accentSoft,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: "400",
    lineHeight: typography.bodyLineHeight,
  },
  copyGroup: { gap: 6 },
  /*
   * Fixed, not `colors.muted`, because the surface under it is fixed.
   *
   * Both labels moved onto the painted mint sweep with the two-tone card, and that sweep is
   * the same three stops in light and dark — it is artwork, not a theme surface. A
   * theme-swapping grey therefore has nothing to swap against, and muted lands at 2.16:1 on
   * the blue stop and 3.10:1 on the lightest, under the 4.5:1 bar in BOTH themes. This dark
   * green runs 5.53–7.92:1 across the sweep. Pinned by `referral-earn-card-two-tone`.
   */
  copyFieldLabel: {
    color: "#0B4A38",
    fontFamily: typography.family,
    fontSize: typography.caption,
  },
  /* The app's default box shape: 44 tall, radius 16, 1.5 edge, 16 side padding. Both the
     link and the code wear it, in the same white — neither outranks the other. */
  copyField: {
    alignItems: "center",
    backgroundColor: colors.card,
    /* #1750 — at 320pt an unshrinkable box keeps its intrinsic width and the end of the
       invite link lands under the right edge. Kept from the chip this replaced. */
    flexShrink: 1,
    maxWidth: "100%",
    minWidth: 0,
    borderColor: colors.border,
    borderRadius: 16,
    borderWidth: 1.5,
    flexDirection: "row",
    gap: spacing.sm,
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: 16,
  },
  copyFieldValue: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: typography.caption,
    minWidth: 0,
  },
  copySection: {
    gap: 14,
  },
  copyLabel: {
    color: colors.onPrimaryDark,
    fontFamily: typography.family,
    fontSize: 22,
    fontWeight: "700",
    lineHeight: 26,
  },
  /*
   * The divider is gone with the two-tone card: the band's own edge now separates this row
   * from the copy controls, and a hairline 16 below it drew a second separator for the same
   * break. The 18 gap between the heading and the icons is unchanged.
   */
  socialSection: {
    gap: 18,
  },
  socialRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 16,
    paddingLeft: 0,
  },
  socialButton: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 24,
    borderWidth: 1,
    boxShadow: "0 2px 8px rgba(16, 53, 34, 0.08)",
    height: 48,
    justifyContent: "center",
    // Web parity: suppress the browser focus-visible ring (the orange default).
    outlineColor: "transparent",
    outlineWidth: 0,
    width: 48,
  },
  /* One rhythm for every section on the page (founder call 2026-08-14). These ran 22 / 16 /
     14, so each section opened at a different distance from its own heading. */
  invitationSection: {
    gap: spacing.md,
  },
  invitationTitle: sectionHeaderStyle(colors),
  /* The table's own card, reused rather than redrawn, so the summary and the
     list it summarises read as one object instead of two. */
  tallyCard: {
    ...dataListCardStyle(colors),
    gap: spacing.sm,
    padding: spacing.md,
  },
  tallyLine: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600" as const,
    /* Set for the 17 sitting inside it: the default 15 line clips the numbers. */
    lineHeight: 23,
  },
  tallyCount: {
    color: colors.primary,
    fontSize: 17,
    fontWeight: "700" as const,
  },
  /* One track filled by proportion. `overflow` keeps the fill inside the
     rounded ends, so a single shopper does not square off the left corner. */
  tallyTrack: {
    backgroundColor: colors.border,
    borderRadius: 999,
    flexDirection: "row" as const,
    height: 8,
    overflow: "hidden" as const,
  },
  tallyFill: {
    backgroundColor: colors.primary,
    borderRadius: 999,
  },
  tallyLegend: {
    flexDirection: "row" as const,
    justifyContent: "space-between" as const,
  },
  tallyLegendText: {
    color: colors.textSoft,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 13,
  },
  /* Its own rule rather than the old table's `tableCellRight`: that name belongs
     to the four-column table this screen dropped, and a guard fails the build if
     it comes back. */
  tallyLegendRight: {
    textAlign: "right" as const,
  },
  tableCard: dataListCardStyle(colors),
  tableCellRight: {
    textAlign: "right",
  },
  /* The Wallet transaction row's rhythm, now shared rather than held here. */
  inviteRow: dataListRowStyle(colors),
  inviteCopy: dataListRowCopyStyle(),
  inviteUser: dataListRowTitleStyle(colors),
  inviteMeta: dataListRowMetaStyle(colors),
  /*
   * The two-stage row. Every value here is an existing token: the dot fill is
   * the brand green, the empty dot and the pill outline are the palette's own
   * line greys, and the caption sits at the same weight as the date above it.
   */
  inviteProgress: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 9,
    marginTop: 6,
  },
  inviteDots: { alignItems: "center", flexDirection: "row", gap: 4 },
  // 8x8 at radius 4 is a circle; React Native takes no percentage radius.
  inviteDot: {
    backgroundColor: colors.borderStrong,
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  inviteDotFilled: { backgroundColor: colors.primary },
  inviteProgressLabel: {
    color: colors.textSoft,
    fontFamily: typography.family,
    fontSize: 13,
  },
  inviteEarned: { alignItems: "flex-end" },
  inviteEarnedAmount: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "600",
  },
  // A friend who has earned nothing yet: the number stays, quietly.
  inviteEarnedZero: { color: colors.textSoft, fontWeight: "500" },
  inviteEarnedCaption: {
    color: colors.textSoft,
    fontFamily: typography.family,
    fontSize: 13,
  },
  // #1864 — the empty-invites card/typography moved to the shared CustomerRouteState.
  /*
   * The two reward cards, where the ฿20 pill used to be. Nothing here is a new
   * token: the card takes the same 20 radius and 16 padding as `earnPanel`
   * beside it, the stack takes the band's own 16 side inset, and the tag IS the
   * old reward pill with words in it instead of a gift emoji.
   */
  rewardCards: {
    gap: spacing.md,
    paddingHorizontal: spacing.md,
  },
  /* Matches earnHeaderDesktop, so the cards line up with the heading above them
     instead of overhanging it by 16 on each side. */
  rewardCardsDesktop: {
    paddingHorizontal: 32,
  },
  rewardCard: {
    backgroundColor: colors.card,
    borderRadius: EARN_PANEL_RADIUS,
    gap: spacing.sm,
    padding: spacing.md,
  },
  /*
   * The number-led reward row. Same ground, radius and inset as the card it
   * replaces — only the contents are re-ranked, so the band's rhythm is
   * untouched.
   */
  rewardRows: {
    gap: 12,
    paddingHorizontal: spacing.md,
  },
  rewardRow: {
    // The band's own tint, so the row belongs to it rather than sitting on it
    // as a foreign near-black box. 7.17:1 for the number, 12.5:1 for the label.
    backgroundColor: colors.panelRaised,
    borderRadius: EARN_PANEL_RADIUS,
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: 14,
  },
  /* Baseline, not centre: the figure is nearly twice the label's size, and
     centring makes the sentence float above the number's midline. */
  rewardRowLead: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: spacing.sm,
  },
  rewardRowValue: {
    /*
     * One green does not serve both grounds. `primary` is 7.17:1 on the dark
     * row and 2.08:1 on the light theme's near-white one — and a 26px bold
     * figure is large text, which still needs 3:1. The light theme takes the
     * deep `accent` instead, at 7.14:1.
     */
    color: pickThemed(colors, colors.accent, colors.primary),
    fontFamily: typography.family,
    fontSize: 28,
    fontWeight: "700",
  },
  rewardRowLabel: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: typography.label,
    lineHeight: 19,
    minWidth: 0,
  },
  /* Only drawn when the row is open, so a closed row stays a single object. */
  rewardRowRule: {
    backgroundColor: colors.border,
    height: 1,
    marginVertical: 2,
  },
  rewardRowFoot: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
    justifyContent: "space-between",
  },
  rewardRowTag: {
    // 11.5px is small text and needs 4.5:1. `textSoft` gives 3.14:1 dark and
    // 2.60:1 light; this pair gives 5.77:1 and 10.11:1.
    color: pickThemed(colors, colors.ink, colors.muted),
    flexShrink: 1,
    fontFamily: typography.family,
    fontSize: 13,
    lineHeight: 16,
    minWidth: 0,
  },
  rewardRowMore: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.xs,
    minHeight: 24,
  },
  rewardRowMoreText: {
    color: colors.accentSoft,
    fontFamily: typography.family,
    fontSize: typography.label,
    fontWeight: typography.labelWeight,
  },
  rewardCardTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.action,
    fontWeight: typography.actionWeight,
    lineHeight: typography.actionLineHeight,
  },
  rewardCardBody: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: typography.bodyWeight,
    lineHeight: typography.bodyLineHeight,
  },
  rewardCardFine: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: typography.captionWeight,
    lineHeight: typography.captionLineHeight,
  },
  rewardPill: {
    alignItems: "center",
    alignSelf: "flex-start",
    // Hugs its content, but never past the column it sits in (#1750).
    maxWidth: "100%",
    backgroundColor: pickThemed(colors, "#E6F7ED", colors.primarySoft),
    borderRadius: 999,
    flexDirection: "row",
    gap: 8,
    marginTop: 2,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  rewardPillText: {
    color: pickThemed(colors, "#00875A", colors.accentSoft),
    flexShrink: 1,
    minWidth: 0,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "400",
  },
  stepsSection: {
    gap: spacing.md,
  },
  stepsKicker: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  stepsTitle: sectionHeaderStyle(colors),
  stepsList: {
    gap: 12,
  },
  stepCard: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 16,
    borderWidth: 1,
    boxShadow: "0 4px 16px rgba(16, 53, 34, 0.06)",
    flexDirection: "row",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  stepNumberBadge: {
    alignItems: "center",
    backgroundColor: pickThemed(colors, "#E6F7ED", colors.primarySoft),
    borderRadius: 18,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  stepNumberText: {
    color: pickThemed(colors, "#00875A", colors.accentSoft),
    fontFamily: typography.family,
    fontSize: 20,
    fontWeight: "800",
  },
  stepCardText: {
    color: colors.ink,
    flex: 1,
    fontFamily: typography.family,
    fontSize: 17,
    lineHeight: 22,
  },
  faqSection: {
    gap: spacing.md,
  },
  faqTitle: sectionHeaderStyle(colors),
  faqChevronExpanded: {
    transform: [{ rotate: "180deg" }],
  },
});
}
