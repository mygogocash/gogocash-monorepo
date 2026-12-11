import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Image, Share, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";

import { DAILY_BONUS_COPY } from "@mobile/ads/dailyBonusCopy";
import { RewardedAdsSurface } from "@mobile/ads/RewardedAdsSurface";
import {
  REWARDED_AD_DOUBLE_COPY,
  REWARDED_AD_DOUBLE_UI_FLAG,
  doubleOfferKey,
  findQuestTaskDoubleOffer,
} from "@mobile/ads/rewardedAdDouble";
import { rewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient";
import type { RewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient.types";
import type { RewardedAdsDoubleOffer } from "@mobile/ads/rewardedAdsApi";
import { useRewardedAdPlay } from "@mobile/ads/useRewardedAdPlay";
import { useRewardedAdsAllowance } from "@mobile/ads/useRewardedAdsAllowance";
import { APP_STORE_LISTING_URL, PLAY_STORE_LISTING_URL } from "@mobile/account/lineMiniAppStoreLaunch";
import { useUiFlag } from "@mobile/analytics/uiFlags";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { motion } from "@mobile/theme/motion";
import { countReferralInvites } from "@mobile/api/referralMapper";
import { isReferralPointList, type ReferralPointRecord } from "@mobile/api/referralTypes";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { reportReferralShare } from "@mobile/auth/referralShare";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { getMobileEnv } from "@mobile/config/env";
import { GuideGainPop } from "@mobile/design/guide/GuideAnimatedNumber";
import { useGuideCopiedFlag } from "@mobile/design/guide/GuideBlocks";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GText } from "@mobile/design/guide/GuideText";
import { guideButtonIcon, guideButtonWords, GUIDE_DARK_CARD_STOPS, GUIDE_ROUND, GUIDE_ON_BAND } from "@mobile/design/guide/guideTokens";
import { useCountUp } from "@mobile/design/guide/useCountUp";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Check, CheckCircle, CoinVertical, Copy, DeviceMobile, Export, ExternalLink, Info, PlayCircle } from "@mobile/theme/icons";
import { useGuide, useGuideSoftCardStops } from "@mobile/design/guide/useGuide";

import shopeeLogo from "../../../../assets/partner-shopee.png";
import { groupNumber, readQuestNumber, type QuestGuideTask } from "./questGuideModel";

const RING = 192;
/** Lazada's own blue for its sample letter tile, as drawn. */
const SAMPLE_TILE: Record<string, string> = { Lazada: "rgb(15, 20, 109)" };

/**
 * Production's rule for the design mix: an invite never shares the demo link,
 * and a guest goes to sign-in instead. Quest is open to guests, so its share and
 * copy buttons ask here first; a signed-in member whose own link is not known
 * yet shares nothing. The preview build (fixtures) keeps the drawing's demo link.
 */
export function useInviteLinkOrSignIn(): (use: (url: string) => void) => void {
  const router = useRouter();
  const { isAuthed } = useAuthGuardSession();
  const { inviteUrl } = useReferralInviteLink();
  const sample = getMobileEnv().accountDataSource === "fixtures";
  return (use) => {
    if (inviteUrl && (sample || isAuthed)) {
      use(inviteUrl);
      return;
    }
    if (!isAuthed) router.push(buildLoginRedirectWithCallback("/quest") as never);
  };
}

/**
 * Tasks tab, the band half: total points inside a glowing 192 ring. The total
 * counts to its new value, with a "+N" when it rose (owner ask, 2026-10-18);
 * `memoryKey` keeps it from recounting on a tab switch. `points` is null while
 * the total is still loading (it then holds, and the first real total counts in
 * without a "+N"); a total that is not a number ("—") shows as it is.
 */
export function QuestTasksBand({ memoryKey, points }: { memoryKey: string; points: string | null }) {
  const g = useGuide();
  const tc = useCopy();
  const total = points === null ? null : readQuestNumber(points);
  // Points are the server's and the member earned them: a rise lands with rewardLanded.
  const count = useCountUp(total, { memoryKey: `${memoryKey}:points`, reward: true });
  return (
    <View style={{ alignItems: "center", paddingVertical: 8 }}>
      <View
        style={{
          alignItems: "center",
          borderRadius: GUIDE_ROUND,
          boxShadow: "0px 0px 40px rgba(255, 214, 102, 0.25)",
          gap: 2,
          height: RING,
          justifyContent: "center",
          width: RING,
        }}
      >
        <Svg height={RING} style={{ left: 0, position: "absolute", top: 0 }} width={RING}>
          <Defs>
            <RadialGradient cx="50%" cy="45%" id="questRingGlow" r="50%">
              <Stop offset={0} stopColor="rgb(255, 214, 102)" stopOpacity={0.35} />
              <Stop offset={0.62} stopColor="rgb(255, 255, 255)" stopOpacity={0.06} />
              <Stop offset={1} stopColor="rgb(255, 255, 255)" stopOpacity={0.06} />
            </RadialGradient>
          </Defs>
          <Circle cx={RING / 2} cy={RING / 2} fill="url(#questRingGlow)" r={RING / 2} />
          <Circle cx={RING / 2} cy={RING / 2} fill="none" r={RING / 2 - 5} stroke="rgba(255, 255, 255, 0.22)" strokeWidth={10} />
        </Svg>
        {count.gain ? (
          <GuideGainPop amount={count.gain.amount} color={g.goldLight} key={count.gain.id} style={{ position: "absolute", top: 36 }} />
        ) : null}
        <GText color={g.onBandWords} size={12}>
          {tc("Points so far")}
        </GText>
        <GText
          accessibilityLabel={total === null ? undefined : groupNumber(total)}
          bold
          color={g.white}
          size={44}
          style={{ fontVariant: ["tabular-nums"] }}
          testID="guide-quest-points-so-far"
        >
          {points !== null && total === null ? points : groupNumber(count.value)}
        </GText>
      </View>
    </View>
  );
}

function TaskLogoTile({ task }: { task: QuestGuideTask }) {
  const g = useGuide();
  const box = { borderRadius: 12, flexShrink: 0, height: 40, width: 40 } as const;
  if (task.brand === "LINE" && !task.row) {
    return (
      <View style={[box, { alignItems: "center", backgroundColor: g.lineBrand, justifyContent: "center" }]}>
        <GText bold color={g.white} size={10}>
          LINE
        </GText>
      </View>
    );
  }
  const source = task.logoUri ? { uri: task.logoUri } : task.brand === "Shopee" && !task.row ? shopeeLogo : null;
  if (source) return <Image accessibilityIgnoresInvertColors source={source} style={[box, { backgroundColor: g.surface }]} />;
  return (
    <View style={[box, { alignItems: "center", backgroundColor: SAMPLE_TILE[task.brand] ?? g.tint, justifyContent: "center" }]}>
      <GText bold color={SAMPLE_TILE[task.brand] ? g.white : g.greenText} size={16}>
        {task.brand.charAt(0).toUpperCase()}
      </GText>
    </View>
  );
}

/** Coin 16 + "+50" 12 Bold Amber, then "· ครั้งเดียว" 12 Ink 3 for a once-only task. */
function TaskPoints({ once, points }: { once: boolean; points: number }) {
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 4 }}>
        <CoinVertical color={g.gold} size={16} weight="fill" />
        <GText bold color={g.amber} size={12}>
          {`+${points}`}
        </GText>
      </View>
      {once ? (
        <GText color={g.ink3} size={12}>
          {tc("· once")}
        </GText>
      ) : null}
    </View>
  );
}

/**
 * "Watch an ad to double it": what the task rows need from the Watch ads host.
 * Null whenever no offer may show (UI flag off, ads off or unsupported, signed
 * out, none left today, or the status not loaded yet).
 */
type QuestDoubleBinding = {
  offers: readonly RewardedAdsDoubleOffer[];
  pendingKeys: ReadonlySet<string>;
  playing: boolean;
  playingKey: string | null;
  watch: (offer: RewardedAdsDoubleOffer) => void;
};

/**
 * The double offer under a done task whose reward landed today: the server
 * lists the task in `double.offers` with what the double pays. After the ad,
 * the row says the bonus is being confirmed until the server shows it.
 */
function TaskDoubleOffer({ double, offer, taskKey }: { double: QuestDoubleBinding; offer: RewardedAdsDoubleOffer; taskKey: string }) {
  const g = useGuide();
  const tc = useCopy();
  const key = doubleOfferKey(offer);
  if (double.pendingKeys.has(key)) {
    return (
      <GText color={g.ink3} size={12} style={{ marginTop: 6 }}>
        {tc(REWARDED_AD_DOUBLE_COPY.pending)}
      </GText>
    );
  }
  const busy = double.playingKey === key;
  const label = busy ? tc(REWARDED_AD_DOUBLE_COPY.busy) : tc(REWARDED_AD_DOUBLE_COPY.offer, { points: offer.points });
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: double.playing }}
      disabled={double.playing}
      hitSlop={{ bottom: 6, top: 6 }}
      {...(double.playing ? {} : { onPress: () => double.watch(offer) })}
      pressedTint={g.greenPressed}
      style={{ alignItems: "center", alignSelf: "flex-start", flexDirection: "row", gap: 4, marginTop: 6 }}
      testID={`guide-quest-task-double-${taskKey}`}
    >
      <PlayCircle color={g.greenText} size={16} />
      <GText bold color={g.greenText} size={12}>
        {label}
      </GText>
    </MotionPressable>
  );
}

function TaskRow({
  double,
  last,
  onGo,
  task,
}: {
  double: QuestDoubleBinding | null;
  last: boolean;
  onGo: (task: QuestGuideTask) => void;
  task: QuestGuideTask;
}) {
  const g = useGuide();
  const tc = useCopy();
  const title = task.title ?? (task.brand === "LINE" ? tc("Add LINE GoGoCash as a friend") : tc("Shop {brand} for the first time", { brand: task.brand }));
  const goLabel = task.action === "addFriend" ? tc("Add friend") : task.action === "invite" ? tc("Invite friends") : tc("Go shop");
  const doubleOffer = task.done && double ? findQuestTaskDoubleOffer(double.offers, task.row?.questId, task.row?.taskKey) : null;
  return (
    <View
      style={{ alignItems: "center", borderBottomColor: g.line, borderBottomWidth: last ? 0 : 1, flexDirection: "row", gap: 12, paddingVertical: 12 }}
      testID={`guide-quest-task-${task.key}`}
    >
      <TaskLogoTile task={task} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <GText bold numberOfLines={2} size={14}>
          {title}
        </GText>
        <TaskPoints once={task.once} points={task.points} />
        {doubleOffer && double ? <TaskDoubleOffer double={double} offer={doubleOffer} taskKey={task.key} /> : null}
      </View>
      {task.done ? (
        <View style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", flexShrink: 0, gap: 4, height: 32, paddingHorizontal: 12 }}>
          <CheckCircle color={g.ink3} size={16} />
          <GText bold color={g.ink3} size={14}>
            {tc("Got it")}
          </GText>
        </View>
      ) : (
        <MotionPressable
          hoverLift={false}
          accessibilityRole="link"
          hitSlop={{ bottom: 6, top: 6 }}
          onPress={() => onGo(task)}
          pressedTint={g.greenPressed}
          style={{
            alignItems: "center",
            backgroundColor: g.button,
            borderRadius: GUIDE_ROUND,
            flexShrink: 0,
            height: 32,
            justifyContent: "center",
            paddingHorizontal: 16,
          }}
        >
          <GText bold color={g.white} size={14} style={guideButtonWords()}>
            {goLabel}
          </GText>
        </MotionPressable>
      )}
    </View>
  );
}

/**
 * The Watch ads card (#4000). It plays the same rewarded ad as Home's Daily
 * Bonus, through the same hook and the server's one `daily_bonus` allowance,
 * and it never navigates. It shows only when an ad can really run, as Home
 * decides: the build and the platform allow rewarded ads (`RewardedAdsSurface`),
 * the member is signed in, and the server has answered with today's allowance
 * (a 404 means ads are off server-side, and the card goes away). The web build
 * cannot play an ad, so its slot points to the app stores instead.
 */
function QuestWatchAdsCard({ onDouble }: { onDouble: (binding: QuestDoubleBinding | null) => void }) {
  if (rewardedAdPlatformClient.storeAppOnly === true) return <WatchAdsInAppCard />;
  return (
    <RewardedAdsSurface client={rewardedAdPlatformClient} enabled={isRewardedAdsEnabled()}>
      <QuestWatchAdsHost client={rewardedAdPlatformClient} onDouble={onDouble} />
    </RewardedAdsSurface>
  );
}

function QuestWatchAdsHost({ client, onDouble }: { client: RewardedAdPlatformClient; onDouble: (binding: QuestDoubleBinding | null) => void }) {
  // Hidden until the status arrives, so a failed load has nothing to report.
  const ad = useRewardedAdPlay(client, { sourceSection: "quest_tasks", toastStatusErrors: false });
  const doubleFlag = useUiFlag(REWARDED_AD_DOUBLE_UI_FLAG, false, [false, true]);
  // One status read serves both this card and the task rows' double offers.
  const doubleOn = doubleFlag && ad.playable && !ad.unavailable && ad.remainingToday !== null && ad.remainingToday > 0;
  const binding = useMemo<QuestDoubleBinding | null>(
    () =>
      doubleOn
        ? {
            offers: ad.doubleOffers,
            pendingKeys: ad.doublePendingKeys,
            playing: ad.playing,
            playingKey: ad.doublePlayingKey,
            watch: ad.watchDouble,
          }
        : null,
    [ad.doubleOffers, ad.doublePendingKeys, ad.doublePlayingKey, ad.playing, ad.watchDouble, doubleOn],
  );
  useEffect(() => {
    onDouble(binding);
  }, [binding, onDouble]);
  useEffect(() => () => onDouble(null), [onDouble]);
  if (!ad.playable || ad.unavailable || ad.remainingToday === null) return null;
  return (
    <WatchAdsCard
      confirming={ad.confirming}
      earnedPoints={ad.earnedPoints}
      onPress={ad.watch}
      playing={ad.playing}
      remainingToday={ad.remainingToday}
    />
  );
}

/**
 * Dark card, 200 as drawn (168 inside + 16 padding): a pill, a white play
 * button, the title and how many ads are left today. An ad pays bonus points,
 * never quest points (founder, 11 Nov 2026, option A; called bonus coins until
 * 11 Dec 2026), so the pill shows the member's bonus points as the server
 * counts them, or "Daily bonus" from a server that sends no total. None left
 * today disables it, and so does an ad in progress, until the server confirms.
 */
function WatchAdsCard({
  confirming,
  earnedPoints,
  onPress,
  playing,
  remainingToday,
}: {
  confirming: boolean;
  earnedPoints: number | null;
  onPress: () => void;
  playing: boolean;
  remainingToday: number;
}) {
  const g = useGuide();
  const tc = useCopy();
  const atCap = remainingToday <= 0;
  const disabled = atCap || playing;
  const title = tc("Watch ads, get bonus points");
  const earned =
    earnedPoints === null
      ? null
      : earnedPoints === 1
        ? tc("1 bonus point")
        : tc("{count} bonus points", { count: groupNumber(earnedPoints) });
  const status = confirming
    ? tc(DAILY_BONUS_COPY.confirming)
    : playing
      ? tc(DAILY_BONUS_COPY.loading)
      : atCap
        ? tc(DAILY_BONUS_COPY.cap)
        : tc(DAILY_BONUS_COPY.remaining, { remaining: remainingToday });
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={disabled ? 1 : motion.scale.tilePress}
      accessibilityLabel={earned === null ? `${title}, ${status}` : `${title}, ${earned}, ${status}`}
      accessibilityRole="button"
      accessibilityState={{ busy: playing, disabled }}
      disabled={disabled}
      {...(disabled ? {} : { onPress })}
      style={{ borderRadius: 20, height: 200, justifyContent: "flex-end", overflow: "hidden", padding: 16 }}
      testID="guide-quest-watch-ads"
    >
      <GuideGradientFill stops={GUIDE_DARK_CARD_STOPS} />
      <View
        style={{
          alignItems: "center",
          backgroundColor: g.onDarkSoft,
          borderRadius: GUIDE_ROUND,
          flexDirection: "row",
          gap: 4,
          height: 28,
          paddingHorizontal: 12,
          position: "absolute",
          right: 12,
          top: 12,
        }}
      >
        <CoinVertical color={g.goldLight} size={16} weight="fill" />
        <GText bold color={g.white} size={12}>
          {earned ?? tc("Daily bonus")}
        </GText>
      </View>
      <View
        style={{
          alignItems: "center",
          alignSelf: "center",
          // The dark card is the same by day and night, so its white play button is too.
          backgroundColor: GUIDE_ON_BAND.white,
          borderRadius: GUIDE_ROUND,
          height: 56,
          justifyContent: "center",
          // None left today: the play button fades, and the card does not press.
          opacity: atCap ? 0.5 : 1,
          position: "absolute",
          top: 40,
          width: 56,
        }}
      >
        <PlayCircle color={GUIDE_ON_BAND.ink} size={32} />
      </View>
      <View style={{ alignItems: "flex-end", flexDirection: "row", justifyContent: "space-between" }}>
        <GText bold color={g.white} size={16}>
          {title}
        </GText>
        <GText color={g.onBandWordsSoft} size={12}>
          {status}
        </GText>
      </View>
    </MotionPressable>
  );
}

/**
 * The web build's Watch ads card (web option A, founder, 11 Dec 2026). AdMob
 * plays rewarded ads only in the phone app, so on the web the dark card says
 * so, with what one ad pays and the daily cap, and links to both app stores.
 * It shows on the phone card's terms: a signed-in member and the server's
 * numbers (a 404 means ads are off server-side, and the card goes away). It
 * needs no build flag (the web build pins rewarded ads off), and it plays
 * nothing, asks for no permit and pays nothing.
 */
function WatchAdsInAppCard() {
  const g = useGuide();
  const tc = useCopy();
  const allowance = useRewardedAdsAllowance();
  if (!allowance) return null;
  const line =
    allowance.pointsPerAd === 1
      ? tc("Ads play only in the GoGoCash app. +1 bonus point each time.")
      : tc("Ads play only in the GoGoCash app. +{points} bonus points each time.", { points: allowance.pointsPerAd });
  return (
    <View
      // design-ok: guideTokens has no card corner, inset or gap (only GUIDE_ROUND 999 and the page edge), so this card
      // copies the phone Watch ads card it stands in for: its 20 corner and 16 inset, and 12 between its rows.
      style={{ borderRadius: 20, gap: 12, overflow: "hidden", padding: 16 }}
      testID="guide-quest-watch-ads-in-app"
    >
      <GuideGradientFill stops={GUIDE_DARK_CARD_STOPS} />
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
        <View
          style={{
            alignItems: "center",
            // The dark card is the same by day and night, so its white circle is too.
            backgroundColor: GUIDE_ON_BAND.white,
            borderRadius: GUIDE_ROUND,
            height: 40,
            justifyContent: "center",
            width: 40,
          }}
        >
          <DeviceMobile color={GUIDE_ON_BAND.ink} size={24} />
        </View>
        <View
          style={{
            alignItems: "center",
            backgroundColor: g.onDarkSoft,
            borderRadius: GUIDE_ROUND,
            flexDirection: "row",
            // design-ok: the phone card's pill as drawn: 4 between the coin and its words, 12 a side.
            gap: 4,
            height: 28,
            paddingHorizontal: 12,
          }}
        >
          <CoinVertical color={g.goldLight} size={16} weight="fill" />
          <GText bold color={g.white} size={12}>
            {tc("Up to {count} a day", { count: allowance.dailyCap })}
          </GText>
        </View>
      </View>
      {/* design-ok: 4 between the title and its line, the pill's own 4 between a coin and its words. */}
      <View style={{ gap: 4 }}>
        <GText bold color={g.white} size={16}>
          {tc("Watch ads, get bonus points")}
        </GText>
        <GText color={g.onBandWordsSoft} size={12}>
          {line}
        </GText>
      </View>
      {/* design-ok: 8 between the two stores, as the invite card just below sets Share link and Copy. */}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <StoreLinkButton label={tc("Apple Store")} testID="guide-quest-watch-ads-app-store" url={APP_STORE_LISTING_URL} />
        <StoreLinkButton label={tc("Play Store")} testID="guide-quest-watch-ads-play-store" url={PLAY_STORE_LISTING_URL} />
      </View>
    </View>
  );
}

/**
 * What react-native-web reads to render a view as a real anchor: `href`, plus
 * `hrefAttrs` for its rel and target. React Native's own types list neither.
 */
type WebAnchorProps = { href: string; hrefAttrs: { rel: string; target: string } };

/**
 * A white pill on the dark card that opens one store's GoGoCash page in a new tab.
 *
 * It is a real anchor on the web, so Enter opens it: a browser sends a focused
 * anchor a click on Enter, while react-native-web skips onPress on Enter for a
 * view with role="link" and waits for that click (#9013 review). The anchor
 * also keeps the browser's own link actions, such as copying the address. The
 * click still opens the tab through openExternalUrl, so the anchor's own
 * navigation is cancelled: one tab, not two.
 */
function StoreLinkButton({ label, testID, url }: { label: string; testID: string; url: string }) {
  const anchor: WebAnchorProps = { href: url, hrefAttrs: { rel: "noopener noreferrer", target: "_blank" } };
  return (
    <MotionPressable
      {...(anchor as object)}
      accessibilityLabel={label}
      accessibilityRole="link"
      onPress={(event) => {
        event.preventDefault();
        openExternalUrl(url);
      }}
      pressScale={motion.scale.tilePress}
      style={{
        alignItems: "center",
        backgroundColor: GUIDE_ON_BAND.white,
        borderRadius: GUIDE_ROUND,
        flex: 1,
        flexDirection: "row",
        // design-ok: 4 between a store's name and its new-tab mark, the pill's 4 between a coin and its words.
        gap: 4,
        height: 44,
        justifyContent: "center",
      }}
      testID={testID}
    >
      <GText bold color={GUIDE_ON_BAND.ink} size={14}>
        {label}
      </GText>
      <ExternalLink color={GUIDE_ON_BAND.ink} size={16} />
    </MotionPressable>
  );
}

/** 32 Tint circles in a white 3 ring, overlapping by 10. */
function AvatarStack({ letters }: { letters: readonly string[] }) {
  const g = useGuide();
  return (
    <View style={{ flexDirection: "row" }}>
      {letters.map((letter, index) => (
        <View
          key={letter}
          style={{
            alignItems: "center",
            backgroundColor: g.tint,
            borderRadius: GUIDE_ROUND,
            boxShadow: `0px 0px 0px 3px ${g.card}`,
            height: 32,
            justifyContent: "center",
            marginLeft: index === 0 ? 0 : -10,
            width: 32,
          }}
        >
          <GText bold color={g.greenText} size={16}>
            {letter}
          </GText>
        </View>
      ))}
    </View>
  );
}

/**
 * Soft green invite card: 50 points a friend, my count so far, share or copy my
 * link. `onShare` (the Quest share sheet, design mix `guideShare`) takes the
 * place of the phone's share sheet.
 */
function InviteCard({ onShare, sampleFaces }: { onShare?: () => void; sampleFaces: boolean }) {
  const g = useGuide();
  const softStops = useGuideSoftCardStops();
  const tc = useCopy();
  const withInviteLink = useInviteLinkOrSignIn();
  const [copied, flagCopied] = useGuideCopiedFlag();
  const referral = useCustomerAccountResource({ fixtureData: [] as ReferralPointRecord[], resourceId: "referral" });
  // The drawn "earned {points}" is the friend count times 50, and the count also
  // holds friends still waiting on a phone check, who earned nothing yet. The
  // points a member really earned are not that product, so outside the preview
  // build (fixtures) the line keeps to "No limit" and invents no total.
  const invited =
    !sampleFaces
      ? null
      : referral.status === "ready" && isReferralPointList(referral.data)
        ? countReferralInvites(referral.data)
        : referral.status === "empty"
          ? 0
          : null;
  const CopyIcon = copied ? Check : Copy;
  return (
    <View style={{ borderRadius: 20, gap: 12, overflow: "hidden", padding: 16 }}>
      <GuideGradientFill stops={softStops} />
      <View style={{ alignItems: "flex-start", flexDirection: "row", gap: 8, justifyContent: "space-between" }}>
        <View style={{ flex: 1 }}>
          <GText bold size={16}>
            {tc("Invite 1 friend = 50 points")}
          </GText>
          <GText color={g.ink2} size={12}>
            {invited === null ? tc("No limit") : tc("Unlimited · invited {count}, earned {points} points", { count: invited, points: invited * 50 })}
          </GText>
        </View>
        {sampleFaces ? <AvatarStack letters={["A", "M", "+"]} /> : null}
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <MotionPressable
          hoverLift={false}
          accessibilityRole="button"
          hitSlop={{ bottom: 2, top: 2 }}
          onPress={() => {
            if (onShare) return onShare();
            withInviteLink((url) => void Share.share({ message: url }).catch(() => undefined));
          }}
          pressedTint={g.greenPressed}
          style={{
            alignItems: "center",
            backgroundColor: g.button,
            borderRadius: GUIDE_ROUND,
            flex: 1,
            flexDirection: "row",
            gap: 8,
            height: 40,
            justifyContent: "center",
          }}
        >
          <View style={guideButtonIcon()}>
            <Export color={g.white} size={20} />
          </View>
          <GText bold color={g.white} size={14} style={guideButtonWords()}>
            {tc("Share link")}
          </GText>
        </MotionPressable>
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={copied ? tc("Copied") : tc("Copy")}
          accessibilityRole="button"
          hitSlop={{ bottom: 2, top: 2 }}
          onPress={() => {
            withInviteLink((url) => {
              // Same channel the referral page reports for a copied link (the server keeps a fixed list).
              void reportReferralShare({ channel: "copy" });
              void copyToClipboard(url).then((ok) => {
                if (!ok) return;
                playHaptic("valueCopied");
                flagCopied();
              });
            });
          }}
          pressedTint={g.surface}
          style={{
            alignItems: "center",
            backgroundColor: g.card,
            borderRadius: GUIDE_ROUND,
            flexDirection: "row",
            gap: 4,
            height: 40,
            paddingHorizontal: 14,
          }}
        >
          <CopyIcon color={g.greenText} size={16} />
          <GText bold color={g.greenText} size={14}>
            {copied ? tc("Copied") : tc("Copy")}
          </GText>
        </MotionPressable>
      </View>
    </View>
  );
}

/** Tasks tab, the sheet half (drawing "Quest tasks"). */
export function QuestTasksSheet({
  onGo,
  onInviteShare,
  sample,
  tasks,
}: {
  onGo: (task: QuestGuideTask) => void;
  /** The invite card's Share link opens the Quest share sheet instead of the phone's. */
  onInviteShare?: () => void;
  /** Preview build: the drawing's sample faces on the invite card. */
  sample: boolean;
  tasks: readonly QuestGuideTask[];
}) {
  const g = useGuide();
  const tc = useCopy();
  const [double, setDouble] = useState<QuestDoubleBinding | null>(null);
  return (
    <GuideSection title={tc("This month's tasks")}>
      <View style={{ alignItems: "flex-start", backgroundColor: g.tint, borderRadius: 12, flexDirection: "row", gap: 8, padding: 12 }}>
        <Info color={g.greenText} size={16} />
        <GText color={g.greenText} size={12} style={{ flex: 1 }}>
          {tc("Every approved order from a listed brand earns 1 point per 1 baht. The +50 bonus is once per brand.")}
        </GText>
      </View>
      <View style={{ marginTop: 4 }}>
        {tasks.map((task, index) => (
          <TaskRow double={double} key={task.key} last={index === tasks.length - 1} onGo={onGo} task={task} />
        ))}
      </View>
      <View style={{ gap: 12, marginTop: 16 }}>
        <QuestWatchAdsCard onDouble={setDouble} />
        <InviteCard onShare={onInviteShare} sampleFaces={sample} />
      </View>
    </GuideSection>
  );
}
