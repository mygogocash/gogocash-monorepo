import { Link, Redirect, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  trackCompareKitOpen,
  trackCompareRankView,
  trackCompareWinnerClick,
} from "@mobile/analytics/events";
import {
  buildCompareRankItems,
  compareMintUrl,
  compareShopNowItem,
  formatMinorBaht,
  gogocashNetBeatsShopback,
  postCompareRank,
  shopbackEstimate,
  type CompareItemStatus,
  type CompareRankedItem,
  type CompareSlotInput,
} from "@mobile/api/compareRank";
import {
  goLinkConsentWallBrand,
  goLinkFailureRemedy,
} from "@mobile/features/goLinkFailureRemedy";
import { ShopRedirectOverlay } from "@mobile/components/ShopRedirectOverlay";
import { useToast } from "@mobile/hooks/useToast";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { motion } from "@mobile/theme/motion";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { buildLoginRedirectWithCallback } from "@mobile/auth/routeGuard";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerDesktopFooter } from "@mobile/components/CustomerDesktopFooter";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { getMobileEnv } from "@mobile/config/env";
import { isCompareEnabled } from "@mobile/config/featureFlags";
import { useMarketCompareEnabled } from "@mobile/navigation/appChrome";
import { normalizeGoLinkUrl } from "@mobile/features/golink";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import {
  getDesktopShellOffset,
  getResponsiveHomeLayoutMetrics,
  mobileShellLayout,
} from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { formatPercentValue } from "@mobile/api/offerCashbackFormat";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { compareCopy } from "@mobile/screens/compareCopy";
import { CompareVsCard } from "@mobile/screens/compare/CompareVsCard";
import { listCompareKits } from "@mobile/screens/compare/kitCatalog";
import { recordCompareWinnerClick } from "@mobile/screens/compare/kitShare";

const EMPTY_SLOTS: CompareSlotInput[] = [
  { url: "", priceBaht: "" },
  { url: "", priceBaht: "" },
  { url: "", priceBaht: "" },
];

function statusCopy(status: CompareItemStatus, tc: (value: string) => string) {
  switch (status) {
    case "unmatched":
      return tc(compareCopy.unmatched);
    case "zero_commission":
      return tc(compareCopy.zeroCommission);
    case "invalid_url":
      return tc(compareCopy.invalidUrl);
    case "needs_price":
      return tc(compareCopy.needsPrice);
    default:
      return null;
  }
}

export function CustomerCompareScreen({
  shopId,
}: {
  shopId?: string;
} = {}) {
  const styles = useThemedStyles(createCompareStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const homeLayout = getResponsiveHomeLayoutMetrics(width);
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const showBottomNav = !isDesktop;
  const webBottomNavInScroll = Platform.OS === "web";
  const desktopFooterHorizontalOffset = getDesktopShellOffset(width);
  const compareLive = useMarketCompareEnabled();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const region = useCatalogCountry();
  const [slots, setSlots] = useState<CompareSlotInput[]>(() =>
    shopId
      ? [
          { url: "", priceBaht: "", shopId },
          { url: "", priceBaht: "" },
          { url: "", priceBaht: "" },
        ]
      : EMPTY_SLOTS,
  );
  const [kitsOpen, setKitsOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ranked, setRanked] = useState<CompareRankedItem[] | null>(null);
  const [rankedPayload, setRankedPayload] = useState<
    ReturnType<typeof buildCompareRankItems>
  >([]);
  const [estimatesVisible, setEstimatesVisible] = useState(false);
  const [consentWallOffer, setConsentWallOffer] =
    useState<GoLinkOfferLike | null>(null);
  const { show: showToast } = useToast();

  useEffect(() => {
    if (!isCompareEnabled() || !compareLive) return;
    trackCompareKitOpen({ kitId: "paste" });
  }, [compareLive]);

  const shopNowItem = useMemo(() => compareShopNowItem(ranked), [ranked]);
  const prevAuthedRef = useRef(isAuthed);

  const updateSlot = (index: number, patch: Partial<CompareSlotInput>) => {
    setSlots((current) =>
      current.map((slot, slotIndex) =>
        slotIndex === index ? { ...slot, ...patch } : slot,
      ),
    );
  };

  const rankGeneration = useRef(0);

  const handleRank = async (opts?: {
    silentEmpty?: boolean;
    force?: boolean;
  }) => {
    if (pending && !opts?.force) return;
    const hasInput = slots.some(
      (slot) => normalizeGoLinkUrl(slot.url) || Boolean(slot.shopId),
    );
    if (!hasInput) {
      if (!opts?.silentEmpty) setError(tc(compareCopy.needUrl));
      return;
    }
    const generation = ++rankGeneration.current;
    const requestIdentity = resolveMobileSessionIdentity(session) ?? undefined;
    setError(null);
    setPending(true);
    try {
      const payload = buildCompareRankItems(slots);
      const result = await postCompareRank({
        apiUrl: getMobileEnv().apiUrl,
        slots,
        country: region,
        requestIdentity,
      });
      if (generation !== rankGeneration.current) return;
      setRankedPayload(payload);
      setRanked(result.items);
      setEstimatesVisible(result.estimates_visible);
      const origin = result.items.find(
        (item) => item.canonical_merchant_url,
      )?.canonical_merchant_url;
      if (origin) {
        setSlots((current) =>
          current.map((slot, index) =>
            index === 0 && !normalizeGoLinkUrl(slot.url)
              ? { ...slot, url: origin }
              : slot,
          ),
        );
      }
      trackCompareRankView({
        kitId: result.kit_id,
        itemCount: result.items.length,
        matchedCount: result.items.filter((item) => item.status === "matched")
          .length,
        hasWinner: result.items.some((item) => item.is_winner),
        hasCompetitorRate: result.items.some(
          (item) =>
            item.competitor_estimates.length > 0 ||
            item.rate_source === "shopback",
        ),
        gogocashNetBeatsCompetitor: result.items.some(
          (item) => gogocashNetBeatsShopback(item) === true,
        ),
      });
    } catch {
      if (generation !== rankGeneration.current) return;
      setRanked(null);
      setError(tc(compareCopy.rankFailed));
    } finally {
      if (generation === rankGeneration.current) {
        setPending(false);
      }
    }
  };

  const handleRankRef = useRef(handleRank);
  handleRankRef.current = handleRank;

  useEffect(() => {
    if (!isCompareEnabled() || !compareLive || !authReady) return;
    const becameAuthed = isAuthed && !prevAuthedRef.current;
    const becameGuest = !isAuthed && prevAuthedRef.current;
    prevAuthedRef.current = isAuthed;
    if (becameGuest) {
      return;
    }
    if (!becameAuthed) return;
    void handleRankRef.current({ silentEmpty: true, force: true });
  }, [authReady, isAuthed, compareLive]);

  useEffect(() => {
    if (!isCompareEnabled() || !compareLive || !authReady) return;
    if (!shopId) return;
    void handleRankRef.current({ silentEmpty: true, force: true });
  }, [shopId, compareLive, authReady]);

  const handleWinner = async () => {
    if (!shopNowItem?.shop_id) return;
    const canMintGoGoCash =
      shopNowItem.mintable ||
      (shopNowItem.rate_source === "shopback" &&
        Boolean(shopNowItem.canonical_merchant_url));
    if (!canMintGoGoCash) return;
    if (!authReady) return;
    if (!isAuthed) {
      router.push(buildLoginRedirectWithCallback("/compare") as never);
      return;
    }
    const identity = resolveMobileSessionIdentity(session);
    if (!identity) {
      router.push(buildLoginRedirectWithCallback("/compare") as never);
      return;
    }
    const localUrl = compareMintUrl(shopNowItem, rankedPayload);
    if (
      !localUrl ||
      shopNowItem.brand_token == null ||
      shopNowItem.catalog_offer_id == null ||
      shopNowItem.merchant_id == null
    ) {
      setError(tc(compareCopy.mintFailed));
      return;
    }
    trackCompareWinnerClick({
      kitId: "paste",
      brandToken: shopNowItem.brand_token,
      hasCompetitorRate:
        shopNowItem.competitor_estimates.length > 0 ||
        shopNowItem.rate_source === "shopback",
      gogocashNetBeatsCompetitor:
        gogocashNetBeatsShopback(shopNowItem) === true,
    });
    recordCompareWinnerClick();
    const offer: GoLinkOfferLike = {
      _id: shopNowItem.shop_id,
      offer_id: shopNowItem.catalog_offer_id,
      merchant_id: shopNowItem.merchant_id,
      offer_name: shopNowItem.brand_name ?? undefined,
      source:
        shopNowItem.source === "involve" ||
        shopNowItem.source === "optimise" ||
        shopNowItem.source === "manual" ||
        shopNowItem.source === "accesstrade"
          ? shopNowItem.source
          : undefined,
    };
    try {
      const outcome = await openGoLinkTracked(offer, localUrl, {
        apiUrl: getMobileEnv().apiUrl,
        region,
        requestIdentity: identity,
        userId: identity.accountId,
      });
      const remedy = goLinkFailureRemedy(outcome);
      if (remedy === "consent") {
        setConsentWallOffer(offer);
        return;
      }
      if (remedy === "coverage") {
        showToast(
          tc("Cashback isn't available for this shop's products yet."),
          {
            durationMs: motion.duration.toastLong,
          },
        );
        return;
      }
      if (remedy === "notice") {
        setError(tc(compareCopy.mintFailed));
      }
    } catch {
      setError(tc(compareCopy.mintFailed));
    }
  };

  const reviewTermsForConsentWall = () => {
    if (requestLegalAcceptancePrompt() === 0) {
      showToast(
        tc(
          "We could not open the Terms right now. Please try again in a moment.",
        ),
        { durationMs: motion.duration.toastLong },
      );
      return;
    }
    setConsentWallOffer(null);
  };

  if (!isCompareEnabled() || !compareLive) {
    return <Redirect href="/" />;
  }

  const compareBody = (
    <>
      <Text style={styles.title}>{tc(compareCopy.title)}</Text>
      <Text style={styles.intro}>{tc(compareCopy.intro)}</Text>
      {slots.map((slot, index) => (
        <View key={index} style={styles.slot}>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            data-ph-capture="false"
            nativeID={`compare-url-${index}`}
            onChangeText={(url) => updateSlot(index, { url })}
            placeholder={tc(compareCopy.urlPlaceholder)}
            placeholderTextColor={colors.placeholder}
            style={styles.inputBox}
            value={slot.url}
          />
          <TextInput
            data-ph-capture="false"
            keyboardType="decimal-pad"
            nativeID={`compare-price-${index}`}
            onChangeText={(priceBaht) => updateSlot(index, { priceBaht })}
            placeholder={tc(compareCopy.pricePlaceholder)}
            placeholderTextColor={colors.placeholder}
            style={styles.inputBox}
            value={slot.priceBaht}
          />
        </View>
      ))}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable
        accessibilityRole="button"
        disabled={pending}
        onPress={() => {
          void handleRank();
        }}
        style={styles.primaryButton}
      >
        <Text style={styles.primaryButtonText}>
          {pending ? tc(compareCopy.ranking) : tc(compareCopy.rankAction)}
        </Text>
      </Pressable>
      {ranked?.map((item) => {
        const shopback = shopbackEstimate(item);
        return (
          <View
            key={item.slot}
            style={[styles.card, item.is_winner ? styles.winnerCard : null]}
          >
            {item.is_winner ? (
              <Text style={styles.winnerLabel}>{tc(compareCopy.winner)}</Text>
            ) : null}
            <Text style={styles.brand}>
              {item.rate_source === "shopback"
                ? `${tc(compareCopy.shopbackLabel)} · ${item.brand_name ?? item.brand_token ?? tc(compareCopy.unmatched)}`
                : (item.brand_name ??
                  item.brand_token ??
                  tc(compareCopy.unmatched))}
            </Text>
            {statusCopy(item.status, tc) ? (
              <Text style={styles.status}>{statusCopy(item.status, tc)}</Text>
            ) : null}
            <CompareVsCard
              beatsShopback={gogocashNetBeatsShopback(item)}
              estimatesVisible={estimatesVisible}
              expectedCbMinor={item.expected_cb_minor}
              gogoCashRate={
                item.sticker_minor != null && item.expected_cb_minor != null
                  ? (formatPercentValue(
                      (item.expected_cb_minor / item.sticker_minor) * 100,
                    ) ?? "—")
                  : "—"
              }
              shopback={
                shopback
                  ? {
                      rate:
                        formatPercentValue(shopback.rate_percent) ??
                        `${shopback.rate_percent}%`,
                      asOf: shopback.as_of,
                      caveat: shopback.caveat,
                    }
                  : null
              }
              shopbackExpectedCbMinor={shopback?.expected_cb_minor}
              showHeading={false}
              youPayMinor={item.net_pay_minor}
            />
            {estimatesVisible && item.max_cap_minor != null ? (
              <Text style={styles.metric}>
                {tc(compareCopy.maxCashback)}{" "}
                {formatMinorBaht(item.max_cap_minor)}
              </Text>
            ) : null}
          </View>
        );
      })}
      {shopNowItem?.shop_id &&
      (shopNowItem.mintable ||
        (shopNowItem.rate_source === "shopback" &&
          Boolean(shopNowItem.canonical_merchant_url))) ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void handleWinner();
          }}
          style={styles.primaryButton}
        >
          <Text style={styles.primaryButtonText}>{tc("Shop Now")}</Text>
        </Pressable>
      ) : null}
      {authReady &&
      !isAuthed &&
      shopNowItem?.shop_id &&
      (shopNowItem.mintable ||
        (shopNowItem.rate_source === "shopback" &&
          Boolean(shopNowItem.canonical_merchant_url))) ? (
        <Pressable
          accessibilityRole="link"
          onPress={() =>
            router.push(buildLoginRedirectWithCallback("/compare") as never)
          }
        >
          <Text style={styles.signIn}>{tc(compareCopy.signIn)}</Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        onPress={() => setKitsOpen((open) => !open)}
        style={styles.kitsToggle}
      >
        <Text style={styles.brand}>
          {tc(kitsOpen ? compareCopy.hideTripKits : compareCopy.showTripKits)}
        </Text>
        <Text style={styles.intro}>{tc(compareCopy.kitsIntro)}</Text>
      </Pressable>
      {kitsOpen
        ? listCompareKits().map((kit) => (
            <Link key={kit.slug} asChild href={`/compare/${kit.slug}` as never}>
              <Pressable accessibilityRole="link" style={styles.card}>
                <Text style={styles.brand}>{tc(kit.title)}</Text>
                <Text style={styles.status}>{tc(kit.subtitle)}</Text>
                <Text style={styles.signIn}>{tc(compareCopy.openKit)}</Text>
              </Pressable>
            </Link>
          ))
        : null}
      {consentWallOffer ? (
        <ShopRedirectOverlay
          brand={goLinkConsentWallBrand(consentWallOffer)}
          failed
          failureKind="consent"
          onCancel={() => setConsentWallOffer(null)}
          onReviewTerms={reviewTermsForConsentWall}
        />
      ) : null}
    </>
  );

  if (isDesktop) {
    return (
      <View style={styles.viewport}>
        <ScrollView
          contentContainerStyle={styles.pageDesktop}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View
            style={[
              styles.desktopContentCap,
              {
                maxWidth: homeLayout.contentMaxWidth,
                paddingHorizontal: homeLayout.contentHorizontalPadding,
              },
            ]}
          >
            {compareBody}
          </View>
          <View
            style={[
              styles.desktopFooterCap,
              { maxWidth: homeLayout.contentMaxWidth },
            ]}
          >
            <CustomerDesktopFooter
              horizontalPadding={desktopFooterHorizontalOffset}
              viewportWidth={width}
            />
          </View>
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      <View
        style={[styles.phoneFrame, { maxWidth: homeLayout.contentMaxWidth }]}
      >
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            styles.page,
            {
              paddingBottom: showBottomNav
                ? mobileShellLayout.bottomNavClearance + 24
                : mobileShellLayout.desktopBottomClearance,
              paddingHorizontal: homeLayout.contentHorizontalPadding,
              paddingTop: Math.max(8, insets.top + 8),
            },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {compareBody}
          <CustomerDesktopFooterSlot
            horizontalPadding={homeLayout.contentHorizontalPadding}
            style={styles.desktopFooter}
          />
          {webBottomNavInScroll ? (
            <CustomerMobileBottomNav
              bottomInset={insets.bottom}
              webScrollContainerChild
            />
          ) : null}
        </ScrollView>
        {showBottomNav && !webBottomNavInScroll ? (
          <CustomerMobileBottomNav bottomInset={insets.bottom} />
        ) : null}
      </View>
    </View>
  );
}

function createCompareStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    phoneFrame: {
      backgroundColor: colors.background,
      flex: 1,
      position: "relative",
      width: "100%",
    },
    page: {
      gap: spacing.lg,
    },
    pageDesktop: {
      gap: spacing.lg,
      paddingTop: mobileShellLayout.desktopPageTopGap,
    },
    desktopContentCap: {
      alignSelf: "center",
      gap: spacing.lg,
      width: "100%",
    },
    desktopFooterCap: {
      alignSelf: "center",
      width: "100%",
    },
    desktopFooter: {
      marginTop: 0,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    kitsToggle: {
      gap: spacing.xs,
    },
    intro: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
    },
    slot: {
      gap: spacing.sm,
    },
    inputBox: {
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    error: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
    },
    primaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
    },
    primaryButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    signIn: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    winnerCard: {
      borderColor: colors.primary,
    },
    winnerLabel: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "700",
    },
    brand: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "600",
    },
    status: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    metric: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
    },
  });
}
