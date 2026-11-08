import { useRouter } from "expo-router";
import { useState } from "react";
import { Image, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { SideScrollRow } from "@mobile/components/SideScrollRow";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { countReferralInvites } from "@mobile/api/referralMapper";
import { referralCashBonusPercent, useReferralProgramme } from "@mobile/api/referralProgramme";
import { isReferralPointList, type ReferralPointRecord } from "@mobile/api/referralTypes";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { GuideMoneyCard, GuideTintTop, useGuideCopiedFlag } from "@mobile/design/guide/GuideBlocks";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { GuideMenuRow, GuideRoundButton, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useToast } from "@mobile/hooks/useToast";
import { HOW_IT_WORKS_COPY } from "@mobile/howItWorks/howItWorksModel";
import { useHowItWorksEntry } from "@mobile/howItWorks/useHowItWorksEntry";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT } from "@mobile/referral/referralRewardCards";
import {
  ArrowRight,
  Bell,
  BookOpen,
  Check,
  ChatCircleDots,
  ChevronRight,
  Copy,
  DeviceMobile,
  ExternalLink,
  Eye,
  EyeSlash,
  FileText,
  Gear,
  Gift,
  Globe,
  Headset,
  Heart,
  HelpCircle,
  IdentificationCard,
  Landmark,
  LogOut,
  Megaphone,
  SealCheck,
  ShieldCheck,
  Star,
  Trophy,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";
import { isDesignMixOn } from "@mobile/design/designMix";
import { MINIMUM_TAP_TARGET, minimumTapTargetStyle, TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";

import { guideMoneyText, useGuideWalletMetrics } from "../guideWalletMetrics";
import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";

/** A Profile menu entry as the app already lists it (labels in English, hrefs, outside links, beta). */
export type GuideProfileItem = { beta: boolean; external: boolean; href: string; label: string };

const ICON_BY_LABEL: Record<string, IconComponent> = {
  "Account Setting": Gear,
  "Age Verification": SealCheck,
  "Chat with us": ChatCircleDots,
  "Connect with GoGoCash": Globe,
  FAQs: HelpCircle,
  "GoGoCash Terms and Conditions": FileText,
  "GoGoCash updates": Megaphone,
  "GoGoQuest History": Trophy,
  "Home screen widget": DeviceMobile,
  "Missing Orders": FileText,
  "My Rating Score": Star,
  "My Wallet": Wallet,
  "Personal Information": IdentificationCard,
  "Withdraw Methods": Landmark,
};

/** Which group each row sits in (drawing "Profile"); the four shortcuts and the invite card take the rest. */
const GROUPS: ReadonlyArray<{ title: string; labels: readonly string[] }> = [
  { labels: ["My Wallet", "GoGoQuest History"], title: "Cashback and rewards" },
  { labels: ["Personal Information", "My Rating Score", "Withdraw Methods", "Account Setting", "Home screen widget", "Age Verification"], title: "Account" },
  { labels: ["Missing Orders", "GoGoSpend", "GoGoPass"], title: "Shopping help" },
];
const SHOWN_ELSEWHERE: ReadonlySet<string> = new Set(["Profile", "Invite your Friends", "Activity", "GoGoTrack", "Favorite Brands", "Help Center"]);

export function groupGuideProfileItems(items: readonly GuideProfileItem[]) {
  const placed = new Set<string>();
  const groups = GROUPS.map((group) => {
    const rows = group.labels.flatMap((label) => items.filter((item) => item.label === label));
    rows.forEach((row) => placed.add(row.label));
    return { rows, title: group.title };
  });
  const help = items.filter((item) => !placed.has(item.label) && !SHOWN_ELSEWHERE.has(item.label));
  return [...groups, { rows: help, title: "Help" }].filter((group) => group.rows.length > 0);
}

/** A round shortcut; `highlight` gives it the mint circle and bold words (the rules shortcut, owner 2026-11-04). */
function Shortcut({ highlight = false, icon: Icon, label, onPress }: { highlight?: boolean; icon: IconComponent; label: string; onPress: () => void }) {
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} accessibilityRole="button" onPress={onPress} style={{ alignItems: "center", flex: 1, gap: 8 }}>
      <View
        style={{
          alignItems: "center",
          backgroundColor: highlight ? g.tint : undefined,
          borderColor: highlight ? g.tint : g.line,
          borderRadius: GUIDE_ROUND,
          borderWidth: 1,
          height: 56,
          justifyContent: "center",
          width: 56,
        }}
      >
        <Icon color={highlight ? g.greenText : g.ink} size={24} />
      </View>
      <GText bold={highlight} size={12}>
        {label}
      </GText>
    </MotionPressable>
  );
}

/**
 * Invite card A on card B's background (owner pick): link field with a dark Copy button.
 * It promises cash, at the live purchase ceiling, only while the admin bonus switch is on
 * (#3101); otherwise it simply invites.
 */
function InviteCard() {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const programme = useReferralProgramme();
  const bonus = referralCashBonusPercent(programme) !== null;
  const inviteLink = useReferralInviteLink();
  const [copied, flagCopied] = useGuideCopiedFlag();
  const referral = useCustomerAccountResource({ fixtureData: [] as ReferralPointRecord[], resourceId: "referral" });
  const invited =
    referral.status === "ready" && isReferralPointList(referral.data) ? countReferralInvites(referral.data) : referral.status === "empty" ? 0 : null;
  const shownLink = inviteLink.inviteUrl.replace(/^https?:\/\//, "");
  const CopyIcon = copied ? Check : Copy;
  return (
    <View style={{ backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, gap: 16, overflow: "hidden", padding: 16 }}>
      <GuideGradientFill angle={180} stops={[[0, g.tint], [0.7, g.card], [1, g.card]]} />
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12 }}>
        <View style={{ alignItems: "center", backgroundColor: g.amberBg, borderRadius: 12, height: 48, justifyContent: "center", width: 48 }}>
          <Gift color={g.gold} size={24} />
        </View>
        <View style={{ flex: 1 }}>
          <GText bold size={16}>
            {bonus ? tc("Invite friends, get cash every time they shop") : tc("Invite friends")}
          </GText>
          <GText color={g.ink2} size={12}>
            {bonus
              ? tc("Counts their first {limit} approved orders", { limit: programme?.maxConversions ?? REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT })
              : tc("Share your link and invite your friends.")}
          </GText>
        </View>
      </View>
      <View style={{ alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 8, height: 48, paddingLeft: 16, paddingRight: 4, paddingVertical: 4 }}>
        <GText color={g.ink2} numberOfLines={1} size={14} style={{ flex: 1, minWidth: 0 }}>
          {shownLink}
        </GText>
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={copied ? tc("Copied") : tc("Copy")}
          accessibilityRole="button"
          hitSlop={{ bottom: 2, top: 2 }}
          onPress={() => {
            void copyToClipboard(inviteLink.inviteUrl).then((ok) => {
              if (!ok) return;
              playHaptic("valueCopied");
              flagCopied();
            });
          }}
          pressedTint={g.solidPressed}
          style={{
            alignItems: "center",
            backgroundColor: g.solid,
            borderRadius: GUIDE_ROUND,
            flexDirection: "row",
            gap: 8,
            height: 40,
            paddingHorizontal: 16,
          }}
          testID="guide-profile-copy-link"
        >
          <CopyIcon color={g.white} size={20} />
          <GText bold color={g.white} size={14}>
            {copied ? tc("Copied") : tc("Copy")}
          </GText>
        </MotionPressable>
      </View>
      <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
        <GText color={g.ink2} size={12}>
          {invited === null ? " " : tc("Invited {count}", { count: invited })}
        </GText>
        <GuideTextLink label={tc("See details")} onPress={() => router.push("/referral")} />
      </View>
    </View>
  );
}

function RecommendedShops() {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const shops = useGuideTopBrands(8);
  if (shops.length === 0) return null;
  return (
    <View style={{ gap: 12 }}>
      <MotionPressable
        hoverLift={false}
        accessibilityRole="button"
        hitSlop={{ bottom: 11, top: 11 }}
        // These are brands, so the heading opens Explore Brands (owner, 2026-10-11: brand > brand page).
        onPress={() => router.push("/brand")}
        style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}
      >
        <GText accessibilityRole="header" bold size={16}>
          {tc("Recommended for you")}
        </GText>
        <ChevronRight color={g.ink2} size={20} />
      </MotionPressable>
      <SideScrollRow gap={8} testID="guide-profile-recommended">
        {shops.map((shop) => (
          <MotionPressable
            hoverLift={false}
            accessibilityRole="link"
            key={shop.id ?? shop.brand}
            onPress={() => (shop.href ? router.push(shop.href as never) : undefined)}
            style={{ alignItems: "center", gap: 8, width: 72 }}
          >
            <Image accessibilityIgnoresInvertColors source={{ uri: shop.logoUri }} style={{ backgroundColor: g.surface, borderRadius: GUIDE_ROUND, height: 64, width: 64 }} />
            <GText numberOfLines={1} size={12}>
              {shop.brand}
            </GText>
          </MotionPressable>
        ))}
      </SideScrollRow>
    </View>
  );
}

export type GuideProfileIdentity = { amount: string; currency: string; maskedId: string; name: string; userId: string };

/**
 * The member ID under the name (founder, 2026-11-08). It opens masked every time the page
 * mounts and nothing is saved; the eye beside it shows the whole ID and hides it again.
 * Copy always copies the whole ID, masked or not. A long whole ID wraps inside the copy
 * button, so the copy and eye glyphs stay on screen at 320 wide.
 */
function GuideMemberId({ maskedId, userId }: { maskedId: string; userId: string }) {
  const g = useGuide();
  const tc = useCopy();
  const toast = useToast();
  const [shown, setShown] = useState(false);
  const EyeIcon = shown ? EyeSlash : Eye;
  return (
    // The gap is the eye's touch margin, so a tap on the copy glyph never lands on the eye.
    <View style={{ alignItems: "center", flexDirection: "row", gap: TAP_TARGET_HIT_SLOP }}>
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={`${tc("Copy")} ${userId}`}
        accessibilityRole="button"
        hitSlop={{ bottom: 12, top: 12 }}
        onPress={() => {
          void copyToClipboard(userId).then((ok) => {
            if (!ok) return;
            toast.show(tc("Copied to clipboard"));
            playHaptic("valueCopied");
          });
        }}
        style={{ alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8, minWidth: 0 }}
      >
        <GText color={g.ink2} size={14} style={{ flexShrink: 1, minWidth: 0 }}>
          {tc("ID {id}", { id: shown ? userId : maskedId })}
        </GText>
        <Copy color={g.ink2} size={16} />
      </MotionPressable>
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={tc(shown ? "Hide ID" : "Show ID")}
        accessibilityRole="button"
        accessibilityState={{ expanded: shown }}
        // Native reads accessibilityState; the web build needs the attribute spelled out (as CustomerFaqAccordion).
        aria-expanded={shown}
        hitSlop={TAP_TARGET_HIT_SLOP}
        onPress={() => setShown((open) => !open)}
        style={[minimumTapTargetStyle, { alignItems: "center", width: MINIMUM_TAP_TARGET }]}
        testID="guide-profile-id-eye"
      >
        <EyeIcon color={g.ink2} size={16} />
      </MotionPressable>
    </View>
  );
}

/** The Profile page body (drawing "Profile"): Rakuten-style top, Afterpay-style rest. */
export function ProfileGuidePage({
  identity,
  items,
  onLogout,
}: {
  identity: GuideProfileIdentity;
  items: readonly GuideProfileItem[];
  onLogout: () => void;
}) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const metrics = useGuideWalletMetrics();
  const total = guideMoneyText(metrics?.find((metric) => metric.metricId === "totalEarned"));
  const helpCenter = items.find((item) => item.label === "Help Center");
  const accountSetting = items.find((item) => item.label === "Account Setting");
  const open = (item: GuideProfileItem) => (item.external ? openExternalUrl(item.href) : router.push(item.href as never));
  // A shortcut stands in for its menu row, so it shows only where the market's gates kept that row.
  const kept = (href: string) => items.some((item) => item.href === href);
  // While `how-it-works-v1` is on, the rules take the first shortcut, Activity moves to a bell
  // beside settings, and "Cashback and rewards" opens with How cashback works (owner 2026-11-04).
  const openHowItWorks = useHowItWorksEntry();
  const activityHref = (isDesignMixOn("guideNotifications") ? "/notifications" : "/activity") as never;
  return (
    <View style={{ backgroundColor: g.page, paddingBottom: GUIDE_NAV_CLEARANCE }}>
      <GuideTintTop
        card={
          <GuideMoneyCard
            action={{ icon: ArrowRight, label: tc("Withdraw"), onPress: () => router.push("/withdraw") }}
            amount={identity.amount}
            currency={identity.currency}
            label={tc("Withdrawable cashback")}
            subLabel={tc("Total cashback earned")}
            subValue={total}
          />
        }
        header={
          // The name column takes the room the round buttons leave and wraps inside it; the gap is
          // the eye button's touch margin, so that margin never reaches over the buttons.
          <View style={{ alignItems: "flex-start", flexDirection: "row", gap: TAP_TARGET_HIT_SLOP, justifyContent: "space-between" }}>
            <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
              <GText accessibilityRole="header" bold size={22} testID="guide-profile-name">
                {identity.name}
              </GText>
              <GuideMemberId maskedId={identity.maskedId} userId={identity.userId} />
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {openHowItWorks && kept("/activity") ? (
                <GuideRoundButton accessibilityLabel={tc("Activity")} icon={Bell} iconSize={24} onPress={() => router.push(activityHref)} tone="white" />
              ) : null}
              <GuideRoundButton
                accessibilityLabel={tc("Account Setting")}
                icon={Gear}
                iconSize={24}
                onPress={() => router.push((accountSetting?.href ?? "/language") as never)}
                tone="white"
              />
            </View>
          </View>
        }
      />
      <View style={{ gap: 24, paddingHorizontal: 16, paddingTop: 24 }}>
        <View
          style={{ borderBottomColor: g.line, borderBottomWidth: 1, flexDirection: "row", paddingBottom: 20 }}
          testID="guide-profile-shortcuts"
        >
          {openHowItWorks ? (
            <Shortcut highlight icon={BookOpen} label={tc(HOW_IT_WORKS_COPY.profileShortcut)} onPress={openHowItWorks} />
          ) : kept("/activity") ? (
            // The guide's Notifications page holds Activity too (design mix `guideNotifications`).
            <Shortcut icon={Bell} label={tc("Activity")} onPress={() => router.push(activityHref)} />
          ) : null}
          {/* Named as the page it opens, รายการโปรด (owner, 2026-10-11). */}
          <Shortcut icon={Heart} label={tc("My favorites")} onPress={() => router.push("/favorite")} />
          {kept("/gototrack") ? <Shortcut icon={ShieldCheck} label="GoGoTrack" onPress={() => router.push("/gototrack")} /> : null}
          <Shortcut icon={Headset} label={tc("Help")} onPress={() => (helpCenter ? open(helpCenter) : router.push("/faqs"))} />
        </View>
        <InviteCard />
        <RecommendedShops />
        {groupGuideProfileItems(items).map((group) => (
          <View key={group.title} style={{ gap: 4 }}>
            <View style={{ paddingHorizontal: 4 }}>
              <GText bold color={g.ink2} size={14}>
                {tc(group.title)}
              </GText>
            </View>
            <View>
              {openHowItWorks && group.title === "Cashback and rewards" ? (
                <GuideMenuRow end={ChevronRight} endSize={16} icon={BookOpen} label={tc(HOW_IT_WORKS_COPY.shopLink)} onPress={openHowItWorks} />
              ) : null}
              {group.rows.map((item, index) => (
                <GuideMenuRow
                  badge={item.beta ? tc("Beta") : undefined}
                  end={item.external ? ExternalLink : ChevronRight}
                  endSize={item.external ? 20 : 16}
                  icon={ICON_BY_LABEL[item.label] ?? FileText}
                  key={item.label}
                  label={tc(item.label)}
                  last={index === group.rows.length - 1}
                  onPress={() => open(item)}
                />
              ))}
            </View>
          </View>
        ))}
        <GuideMenuRow icon={LogOut} label={tc("Log Out")} labelTestID="guide-profile-logout-label" last onPress={onLogout} tone="danger" />
      </View>
    </View>
  );
}
