import { useRouter } from "expo-router";
import { useMemo, type ReactNode } from "react";
import { Image, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { TopBrandCard } from "@mobile/account/topBrandResource";
import { resolvePayoutMethodTabs } from "@mobile/api/backendIntegrationScope";
import { isMiniPayRuntime } from "@mobile/auth/minipaySiwe";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { getMobileEnv } from "@mobile/config/env";
import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideGradientFill } from "@mobile/design/guide/GuideGradient";
import { useGuideTopBrandsResource } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, GUIDE_SHOP_BUTTON_STOPS, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import {
  HOW_IT_WORKS_COPY,
  HOW_IT_WORKS_LOGO_COUNT,
  HOW_IT_WORKS_STORE_LIST_HREF,
  resolveHowItWorksCountryName,
  resolveHowItWorksPayoutLine,
  resolveHowItWorksStoreRow,
} from "@mobile/howItWorks/howItWorksModel";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { usePublicCountries } from "@mobile/i18n/usePublicCountries";
import { useMarketGoLinkMode } from "@mobile/navigation/appChrome";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { WALLET_STATUS_WORD } from "@mobile/screens/guide/wallet/walletGuideModel";
import { brandHref } from "@mobile/screens/home/homeHelpers";
import { ArrowLeft, Check, ChevronRight, Info, ShoppingCartSimple } from "@mobile/theme/icons";

const LOGO = 52;
const DISC = 32;
/** Wider screens (web, tablets) keep the phone column instead of stretching the steps. */
const COLUMN_MAX = 560;

/** Hidden from screen readers: drawings whose words the step text already says. */
const decorative = {
  "aria-hidden": true,
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants",
} as const;

/**
 * Whether a member can actually reach GoGoLink here: not hidden or "Soon" for
 * the market (appChrome), and not shown as "Soon" by the design mix on Home and
 * All services (`applyDesignMixSoonTags`), so the page never points at a tile
 * the member sees as unavailable.
 */
function useGoLinkVisible(): boolean {
  const mode = useMarketGoLinkMode();
  const [tile] = applyDesignMixSoonTags([{ id: "golink", state: "available" as const }]);
  return mode === "enabled" && tile?.state === "available";
}

/** The payout rails this build and market offer, decided the way Add payout method decides them. */
function usePayoutLine(market: string): string | null {
  const { countries } = usePublicCountries();
  return useMemo(
    () =>
      resolveHowItWorksPayoutLine(
        resolvePayoutMethodTabs(getMobileEnv().accountDataSource, {
          countries,
          market,
          minipayRuntime: Platform.OS === "web" && isMiniPayRuntime(),
        }),
      ),
    [countries, market],
  );
}

/**
 * "How GoGoCash works" (design C1, owner 2026-10-24): earn cashback in three
 * steps, with the member's own country's popular stores, the wallet's real
 * status words and the payout rails this build offers. Drawn in the design
 * guide's parts, so it follows the guide's day and night colours.
 */
export function HowItWorksScreen() {
  const g = useGuide();
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const country = useCatalogCountry();
  const { brands, status } = useGuideTopBrandsResource(HOW_IT_WORKS_LOGO_COUNT * 2);
  const storeRow = resolveHowItWorksStoreRow(status, brands);
  const countryName = resolveHowItWorksCountryName(country);
  const payoutLine = usePayoutLine(country);
  const goLinkVisible = useGoLinkVisible();
  const openStoreList = () => router.push(HOW_IT_WORKS_STORE_LIST_HREF as never);

  return (
    <View style={styles.root} testID="how-it-works">
      <ScrollView contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 16 }]} showsVerticalScrollIndicator={false}>
        <View style={styles.column}>
          <View style={styles.topBar}>
            <View style={styles.side}>
              <GuideRoundButton accessibilityLabel={tc(HOW_IT_WORKS_COPY.back)} icon={ArrowLeft} onPress={() => goBackOr(router, "/")} />
            </View>
            <GText accessibilityRole="header" bold numberOfLines={1} size={16} style={styles.topTitle}>
              {tc(HOW_IT_WORKS_COPY.title)}
            </GText>
            <View style={styles.side} />
          </View>

          <View style={styles.intro}>
            <GText accessibilityRole="header" bold size={22}>
              {tc(HOW_IT_WORKS_COPY.heading)}
            </GText>
            <GText color={g.ink2} size={14}>
              {tc(HOW_IT_WORKS_COPY.subheading)}
            </GText>
          </View>

          <View style={styles.steps}>
            <Step body={tc(HOW_IT_WORKS_COPY.step1Body)} index={1} title={tc(HOW_IT_WORKS_COPY.step1Title)}>
              {storeRow.kind === "ready" ? (
                <View style={styles.stepArt}>
                  <StoreLogos onMore={openStoreList} stores={storeRow.stores} />
                  {countryName ? (
                    <GText color={g.ink3} size={12}>
                      {tc(HOW_IT_WORKS_COPY.popularIn, { country: tc(countryName) })}
                    </GText>
                  ) : null}
                </View>
              ) : storeRow.kind === "loading" ? (
                <View {...decorative} style={[styles.logoRow, styles.stepArt]} testID="how-it-works-stores-loading">
                  {Array.from({ length: HOW_IT_WORKS_LOGO_COUNT + 1 }, (_, index) => (
                    <View key={index} style={styles.logoSkeleton} />
                  ))}
                </View>
              ) : null}
            </Step>

            <Step body={tc(HOW_IT_WORKS_COPY.step2Body)} index={2} title={tc(HOW_IT_WORKS_COPY.step2Title)}>
              <View {...decorative} style={[styles.shopArt, styles.stepArt]} testID="how-it-works-shop-now-art">
                {/* The brand page's own Shop now pill (BrandGuide ShopNowBar), drawn, not pressable. */}
                <View style={styles.shopPill}>
                  <GuideGradientFill stops={GUIDE_SHOP_BUTTON_STOPS} />
                  <View style={styles.shopPillWords}>
                    <ShoppingCartSimple color={g.white} size={20} />
                    <GText bold color={g.white} size={16}>
                      {tc(HOW_IT_WORKS_COPY.shopNow)}
                    </GText>
                  </View>
                </View>
                <View style={styles.trackedPill}>
                  <Check color={g.greenText} size={16} weight="bold" />
                  <GText bold color={g.greenText} numberOfLines={1} size={12}>
                    {tc(HOW_IT_WORKS_COPY.cashbackTracked)}
                  </GText>
                </View>
              </View>
            </Step>

            <Step
              body={tc(HOW_IT_WORKS_COPY.step3Body)}
              extraBody={payoutLine ? tc(payoutLine) : null}
              index={3}
              last
              title={tc(HOW_IT_WORKS_COPY.step3Title)}
            >
              <View {...decorative} style={[styles.statusRow, styles.stepArt]} testID="how-it-works-status-pills">
                <View style={[styles.statusPill, { backgroundColor: g.amberBg }]}>
                  <GText bold color={g.amber} size={12}>
                    {tc(WALLET_STATUS_WORD.pending)}
                  </GText>
                </View>
                <ChevronRight color={g.ink3} size={16} />
                <View style={[styles.statusPill, { backgroundColor: g.tint }]}>
                  <GText bold color={g.greenText} size={12}>
                    {tc(WALLET_STATUS_WORD.success)}
                  </GText>
                </View>
              </View>
            </Step>
          </View>

          <View style={styles.goodToKnow} testID="how-it-works-good-to-know">
            <View style={styles.goodToKnowHead}>
              <Info color={g.green} size={20} />
              <GText accessibilityRole="header" bold size={16}>
                {tc(HOW_IT_WORKS_COPY.goodToKnow)}
              </GText>
            </View>
            <Bullet>{tc(HOW_IT_WORKS_COPY.confirmTime)}</Bullet>
            <Bullet>{tc(HOW_IT_WORKS_COPY.cancelled)}</Bullet>
            {goLinkVisible ? <Bullet>{tc(HOW_IT_WORKS_COPY.goLink)}</Bullet> : null}
          </View>
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(16, insets.bottom + 8) }]}>
        <View style={styles.column}>
          <GuideButton label={tc(HOW_IT_WORKS_COPY.findStore)} onPress={openStoreList} testID="how-it-works-find-store" />
        </View>
      </View>
    </View>
  );
}

/** One numbered step: the disc and the line down to the next step, then the words and its drawing. */
function Step({
  body,
  children,
  extraBody = null,
  index,
  last = false,
  title,
}: {
  body: string;
  children?: ReactNode;
  extraBody?: string | null;
  index: number;
  last?: boolean;
  title: string;
}) {
  const g = useGuide();
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.step} testID={`how-it-works-step-${index}`}>
      <View style={styles.rail}>
        <View style={styles.disc}>
          <GText bold color={g.page} size={14}>
            {String(index)}
          </GText>
        </View>
        {last ? null : <View {...decorative} style={styles.railLine} />}
      </View>
      <View style={[styles.stepWords, last ? null : styles.stepWordsGap]}>
        <GText accessibilityRole="header" bold size={16}>
          {title}
        </GText>
        <GText color={g.ink2} size={14}>
          {body}
        </GText>
        {extraBody ? (
          <GText color={g.ink2} size={14}>
            {extraBody}
          </GText>
        ) : null}
        {children}
      </View>
    </View>
  );
}

/** Up to four real logos for the member's country, each opening its store, then More for the list. */
function StoreLogos({ onMore, stores }: { onMore: () => void; stores: readonly TopBrandCard[] }) {
  const g = useGuide();
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const router = useRouter();
  return (
    <View style={styles.logoRow} testID="how-it-works-stores">
      {stores.map((store) => (
        <MotionPressable
          accessibilityLabel={store.brand}
          accessibilityRole="link"
          hoverLift={false}
          key={store.id ?? store.brand}
          onPress={() => router.push((store.href ?? brandHref(store.brand)) as never)}
          style={styles.logoTile}
        >
          <Image accessibilityIgnoresInvertColors resizeMode="contain" source={{ uri: store.logoUri }} style={styles.logoImage} />
        </MotionPressable>
      ))}
      <MotionPressable
        accessibilityLabel={tc(HOW_IT_WORKS_COPY.seeAllStores)}
        accessibilityRole="link"
        hoverLift={false}
        onPress={onMore}
        pressedTint={g.line}
        style={[styles.logoTile, styles.moreTile]}
      >
        <GText bold numberOfLines={1} size={12}>
          {tc(HOW_IT_WORKS_COPY.more)}
        </GText>
      </MotionPressable>
    </View>
  );
}

function Bullet({ children }: { children: string }) {
  const g = useGuide();
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.bullet}>
      <View {...decorative} style={styles.bulletDot} />
      <GText color={g.ink2} size={14} style={styles.bulletWords}>
        {children}
      </GText>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bullet: { flexDirection: "row", gap: 10 },
    bulletDot: { backgroundColor: g.ink3, borderRadius: GUIDE_ROUND, height: 5, marginTop: 8, width: 5 },
    bulletWords: { flex: 1, minWidth: 0 },
    column: { alignSelf: "center", maxWidth: COLUMN_MAX, paddingHorizontal: GUIDE_EDGE, width: "100%" },
    disc: { alignItems: "center", backgroundColor: g.greenText, borderRadius: GUIDE_ROUND, height: DISC, justifyContent: "center", width: DISC },
    footer: { backgroundColor: g.page, borderTopColor: g.line, borderTopWidth: 1, paddingTop: 12 },
    goodToKnow: { backgroundColor: g.surface, borderRadius: 16, gap: 10, marginTop: 24, padding: 16 },
    goodToKnowHead: { alignItems: "center", flexDirection: "row", gap: 8 },
    intro: { gap: 4, marginTop: 16 },
    logoImage: { height: LOGO - 12, width: LOGO - 12 },
    logoRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    logoSkeleton: { backgroundColor: g.surface, borderRadius: 12, height: LOGO, width: LOGO },
    logoTile: {
      alignItems: "center",
      backgroundColor: g.white,
      borderColor: g.line,
      borderRadius: 12,
      borderWidth: 1,
      height: LOGO,
      justifyContent: "center",
      overflow: "hidden",
      width: LOGO,
    },
    moreTile: { backgroundColor: g.surface, borderWidth: 0 },
    rail: { alignItems: "center", width: DISC },
    railLine: { backgroundColor: g.lineStrong, flex: 1, marginVertical: 6, width: 2 },
    root: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: 24 },
    shopArt: {
      alignItems: "center",
      borderColor: g.line,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      justifyContent: "space-between",
      padding: 12,
    },
    shopPill: { alignItems: "center", borderRadius: GUIDE_ROUND, flexDirection: "row", height: 48, overflow: "hidden", paddingHorizontal: 20 },
    shopPillWords: { alignItems: "center", flexDirection: "row", gap: 8 },
    side: { flex: 1, flexDirection: "row", minWidth: 44 },
    statusPill: { alignItems: "center", borderRadius: GUIDE_ROUND, height: 28, justifyContent: "center", paddingHorizontal: 10 },
    statusRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 6 },
    step: { flexDirection: "row", gap: 14 },
    stepArt: { marginTop: 8 },
    stepWords: { flex: 1, gap: 4, minWidth: 0, paddingTop: 4 },
    stepWordsGap: { paddingBottom: 24 },
    steps: { marginTop: 24 },
    topBar: { alignItems: "center", flexDirection: "row" },
    topTitle: { flexShrink: 1, textAlign: "center" },
    trackedPill: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 6, height: 32, paddingHorizontal: 12 },
  });
