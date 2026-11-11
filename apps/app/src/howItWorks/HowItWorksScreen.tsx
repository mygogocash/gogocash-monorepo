import { useRouter } from "expo-router";
import { useMemo, type ReactNode } from "react";
import { Image, Platform, ScrollView, StyleSheet, View, type ImageSourcePropType } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { TopBrandCard } from "@mobile/account/topBrandResource";
import { resolvePayoutMethodTabs } from "@mobile/api/backendIntegrationScope";
import { isMiniPayRuntime } from "@mobile/auth/minipaySiwe";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { getMobileEnv } from "@mobile/config/env";
import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { useGuideTopBrandsResource } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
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
import { brandHref } from "@mobile/screens/home/homeHelpers";
import { ArrowLeft, Check, Info } from "@mobile/theme/icons";

const DISC = 32;

/*
 * The page's own drawings (owner 2026-11-04): unDraw scenes recoloured to the
 * GGC green and ink, on this page only, with no frame. Step one's shopper stands
 * beside a store window whose tiles are the member's real popular stores.
 */
const SHOPPER_ART: ImageSourcePropType = require("../../assets/how-it-works/how-it-works-shopper.png");
const CART_ART: ImageSourcePropType = require("../../assets/how-it-works/how-it-works-cart.png");
const WALLET_ART: ImageSourcePropType = require("../../assets/how-it-works/how-it-works-wallet.png");
/** Each drawing's width over its height, so it keeps its shape at the drawn height. */
const SHOPPER_RATIO = 187 / 516;
const CART_RATIO = 609 / 450;
const WALLET_RATIO = 606 / 450;
const SHOPPER_HEIGHT = 172;
const SCENE_HEIGHT = 150;
/** Web sizes an image by its file unless told its width, so each drawing gets both sides. */
const drawnSize = (height: number, ratio: number) => ({ height, width: Math.round(height * ratio) });
/** Tiles that wear the drawn check mark (the first and third, as drawn). */
const CHECKED_TILES = new Set([0, 2]);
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
              {storeRow.kind === "empty" ? null : (
                <>
                  <View style={styles.storeScene}>
                    <Image
                      {...decorative}
                      accessibilityIgnoresInvertColors
                      resizeMode="contain"
                      source={SHOPPER_ART}
                      style={styles.shopper}
                      testID="how-it-works-shopper-art"
                    />
                    <StoreWindow
                      caption={
                        storeRow.kind === "ready" && countryName
                          ? tc(HOW_IT_WORKS_COPY.popularIn, {
                              country: tc(countryName),
                            })
                          : null
                      }
                      stores={storeRow.kind === "ready" ? storeRow.stores : null}
                    />
                  </View>
                  {storeRow.kind === "ready" ? (
                    <MotionPressable accessibilityRole="link" hoverLift={false} onPress={openStoreList} style={styles.seeAll}>
                      <GText bold color={g.greenText} size={14} style={styles.underline}>
                        {tc(HOW_IT_WORKS_COPY.seeAllStores)}
                      </GText>
                    </MotionPressable>
                  ) : null}
                </>
              )}
            </Step>

            <Step body={tc(HOW_IT_WORKS_COPY.step2Body)} index={2} rule={tc(HOW_IT_WORKS_COPY.step2Rule)} title={tc(HOW_IT_WORKS_COPY.step2Title)}>
              <Scene ratio={CART_RATIO} source={CART_ART} testID="how-it-works-cart-art" />
            </Step>

            <Step body={tc(HOW_IT_WORKS_COPY.step3Body)} extraBody={payoutLine ? tc(payoutLine) : null} index={3} last title={tc(HOW_IT_WORKS_COPY.step3Title)}>
              <Scene ratio={WALLET_RATIO} source={WALLET_ART} testID="how-it-works-wallet-art" />
            </Step>
          </View>

          <View style={styles.goodToKnow} testID="how-it-works-good-to-know">
            <View style={styles.goodToKnowHead}>
              <Info color={g.green} size={20} />
              <GText accessibilityRole="header" bold size={16}>
                {tc(HOW_IT_WORKS_COPY.goodToKnow)}
              </GText>
            </View>
            {GOOD_TO_KNOW.map((line) => (
              <Bullet key={line}>{tc(line)}</Bullet>
            ))}
            {goLinkVisible ? <Bullet>{tc(HOW_IT_WORKS_COPY.goLink)}</Bullet> : null}
          </View>
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: Math.max(16, insets.bottom + 8) }]}>
        <View style={styles.column}>
          <GuideButton haptic="navigate" label={tc(HOW_IT_WORKS_COPY.findStore)} onPress={openStoreList} testID="how-it-works-find-store" />
        </View>
      </View>
    </View>
  );
}

/** The good-to-know lines, in the drawn order; the brand's right to change its terms comes last. */
const GOOD_TO_KNOW = [
  HOW_IT_WORKS_COPY.confirmTime,
  HOW_IT_WORKS_COPY.cancelled,
  HOW_IT_WORKS_COPY.takeBack,
  HOW_IT_WORKS_COPY.otherLinks,
  HOW_IT_WORKS_COPY.noCashbackItems,
  HOW_IT_WORKS_COPY.travel,
  HOW_IT_WORKS_COPY.reserve,
] as const;

/** One numbered step: the disc and the line down to the next step, then the words and its drawing. */
function Step({
  body,
  children,
  extraBody = null,
  index,
  last = false,
  rule = null,
  title,
}: {
  body: string;
  children?: ReactNode;
  extraBody?: string | null;
  index: number;
  last?: boolean;
  /** A rule the member must follow, in bold ink under the body. */
  rule?: string | null;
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
        {rule ? (
          <GText bold size={14}>
            {rule}
          </GText>
        ) : null}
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

/**
 * The store window in step one's drawing: a search bar holding the "Popular in"
 * caption, then up to four real logos for the member's country, each opening
 * its store. While the catalog loads, the tiles are a neutral skeleton.
 */
function StoreWindow({ caption, stores }: { caption: string | null; stores: readonly TopBrandCard[] | null }) {
  const g = useGuide();
  const styles = useGuideStyles(createStyles);
  const router = useRouter();
  const tiles = stores ?? Array.from({ length: HOW_IT_WORKS_LOGO_COUNT }, () => null);
  return (
    <View style={styles.storeWindow} testID={stores ? "how-it-works-stores" : "how-it-works-stores-loading"}>
      <View style={styles.windowBar}>
        <View {...decorative} style={styles.windowDots}>
          {[0, 1, 2].map((dot) => (
            <View key={dot} style={styles.windowDot} />
          ))}
        </View>
        <View style={styles.windowSearch}>
          {caption ? (
            <GText color={g.ink3} numberOfLines={1} size={10}>
              {caption}
            </GText>
          ) : null}
        </View>
      </View>
      <View style={styles.windowGrid}>
        {tiles.map((store, index) =>
          store ? (
            <MotionPressable
              accessibilityLabel={store.brand}
              accessibilityRole="link"
              hoverLift={false}
              key={store.id ?? store.brand}
              onPress={() => router.push((store.href ?? brandHref(store.brand)) as never)}
              style={styles.windowTile}
            >
              <Image accessibilityIgnoresInvertColors resizeMode="contain" source={{ uri: store.logoUri }} style={styles.windowLogo} />
              {CHECKED_TILES.has(index) ? (
                <View {...decorative} style={styles.tileCheck}>
                  <Check color={g.white} size={10} weight="bold" />
                </View>
              ) : null}
            </MotionPressable>
          ) : (
            <View {...decorative} key={index} style={[styles.windowTile, styles.tileSkeleton]} />
          ),
        )}
      </View>
    </View>
  );
}

/** A step's drawing, centred at the drawn height; decoration a screen reader skips. */
function Scene({ ratio, source, testID }: { ratio: number; source: ImageSourcePropType; testID: string }) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.scene}>
      <Image
        {...decorative}
        accessibilityIgnoresInvertColors
        resizeMode="contain"
        source={source}
        style={[styles.sceneImage, drawnSize(SCENE_HEIGHT, ratio)]}
        testID={testID}
      />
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
    rail: { alignItems: "center", width: DISC },
    railLine: { backgroundColor: g.lineStrong, flex: 1, marginVertical: 6, width: 2 },
    root: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: 24 },
    side: { flex: 1, flexDirection: "row", minWidth: 44 },
    step: { flexDirection: "row", gap: 14 },
    stepWords: { flex: 1, gap: 4, minWidth: 0, paddingTop: 4 },
    stepWordsGap: { paddingBottom: 24 },
    steps: { marginTop: 24 },
    topBar: { alignItems: "center", flexDirection: "row" },
    topTitle: { flexShrink: 1, textAlign: "center" },
    scene: { alignItems: "center", marginTop: 8 },
    sceneImage: { maxWidth: "100%" },
    seeAll: { alignSelf: "flex-start", marginTop: 12 },
    shopper: { ...drawnSize(SHOPPER_HEIGHT, SHOPPER_RATIO), marginLeft: -6 },
    storeScene: { alignItems: "flex-end", flexDirection: "row", height: 176, marginTop: 10 },
    storeWindow: {
      alignSelf: "stretch",
      backgroundColor: g.white,
      borderColor: g.ink,
      borderRadius: 10,
      borderWidth: 2,
      flex: 1,
      gap: 8,
      marginBottom: 10,
      marginLeft: 22,
      marginRight: 4,
      marginTop: 4,
      paddingBottom: 10,
      paddingHorizontal: 10,
      paddingTop: 8,
    },
    tileCheck: {
      alignItems: "center",
      backgroundColor: g.button,
      borderRadius: GUIDE_ROUND,
      height: 16,
      justifyContent: "center",
      position: "absolute",
      right: -7,
      top: -7,
      width: 16,
    },
    tileSkeleton: { backgroundColor: g.surface, borderWidth: 0 },
    underline: { textDecorationLine: "underline" },
    windowBar: { alignItems: "center", flexDirection: "row", gap: 6 },
    windowDot: {
      backgroundColor: g.ink,
      borderRadius: GUIDE_ROUND,
      height: 5,
      width: 5,
    },
    windowDots: { flexDirection: "row", gap: 3 },
    windowGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
    windowLogo: { height: 34, width: "70%" },
    windowSearch: {
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1.5,
      flex: 1,
      height: 18,
      justifyContent: "center",
      paddingHorizontal: 8,
    },
    windowTile: {
      alignItems: "center",
      backgroundColor: g.white,
      borderColor: g.line,
      borderRadius: 10,
      borderWidth: 1.5,
      flexBasis: "45%",
      flexGrow: 1,
      height: 46,
      justifyContent: "center",
    },
  });
