import { Link, Redirect, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  trackCompareKitOpen,
  trackCompareRankView,
  trackCompareWinnerClick,
} from "@mobile/analytics/events";
import {
  buildCompareRankItems,
  compareMintUrl,
  compareShopNowItem,
  formatCompareAsOf,
  formatMinorBaht,
  gogocashNetBeatsShopback,
  postCompareRank,
  shopbackEstimate,
  type CompareCompetitorEstimate,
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
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { getMobileEnv } from "@mobile/config/env";
import { isCompareEnabled } from "@mobile/config/featureFlags";
import { useMarketCompareEnabled } from "@mobile/navigation/appChrome";
import { normalizeGoLinkUrl } from "@mobile/features/golink";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { compareCopy } from "@mobile/screens/compareCopy";
import { listCompareKits } from "@mobile/screens/compare/kitCatalog";
import { recordCompareWinnerClick } from "@mobile/screens/compare/kitShare";

const EMPTY_SLOTS: CompareSlotInput[] = [
  { url: "", priceBaht: "" },
  { url: "", priceBaht: "" },
  { url: "", priceBaht: "" },
];

function caveatCopy(
  caveat: CompareCompetitorEstimate["caveat"],
  tc: (value: string) => string,
): string | null {
  if (caveat === "in_app_only") return tc(compareCopy.caveatInApp);
  if (caveat === "web_excluded") return tc(compareCopy.caveatWebExcluded);
  return null;
}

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

export function CustomerCompareScreen() {
  const styles = useThemedStyles(createCompareStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const router = useRouter();
  const compareLive = useMarketCompareEnabled();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const region = useCatalogCountry();
  const [slots, setSlots] = useState(EMPTY_SLOTS);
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

  const shopNowItem = useMemo(
    () => compareShopNowItem(ranked),
    [ranked],
  );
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
    const hasUrl = slots.some((slot) => normalizeGoLinkUrl(slot.url));
    if (!hasUrl) {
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
      rankGeneration.current += 1;
      setRanked(null);
      setRankedPayload([]);
      setEstimatesVisible(false);
      setPending(false);
      return;
    }
    if (!becameAuthed) return;
    void handleRankRef.current({ silentEmpty: true, force: true });
  }, [authReady, isAuthed, compareLive]);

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

  return (
    <ProfileSubPageFrame
      keyboardAware
      onBackPress={() => router.back()}
      title={tc(compareCopy.title)}
    >
      <Text style={styles.intro}>{tc(compareCopy.intro)}</Text>
      <Text style={styles.brand}>{tc(compareCopy.kitsHeading)}</Text>
      <Text style={styles.intro}>{tc(compareCopy.kitsIntro)}</Text>
      {listCompareKits().map((kit) => (
        <Link key={kit.slug} asChild href={`/compare/${kit.slug}` as never}>
          <Pressable accessibilityRole="link" style={styles.card}>
            <Text style={styles.brand}>{tc(kit.title)}</Text>
            <Text style={styles.status}>{tc(kit.subtitle)}</Text>
            <Text style={styles.signIn}>{tc(compareCopy.openKit)}</Text>
          </Pressable>
        </Link>
      ))}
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
      {authReady && !isAuthed ? (
        <Pressable
          accessibilityRole="link"
          onPress={() =>
            router.push(buildLoginRedirectWithCallback("/compare") as never)
          }
        >
          <Text style={styles.guestPrompt}>{tc(compareCopy.guestPrompt)}</Text>
          <Text style={styles.signIn}>{tc(compareCopy.signIn)}</Text>
        </Pressable>
      ) : null}
      {ranked?.map((item) => (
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
              : (item.brand_name ?? item.brand_token ?? tc(compareCopy.unmatched))}
          </Text>
          {statusCopy(item.status, tc) ? (
            <Text style={styles.status}>{statusCopy(item.status, tc)}</Text>
          ) : null}
          {estimatesVisible && item.expected_cb_minor != null ? (
            <>
              <Text style={styles.metric}>
                {tc(compareCopy.estCashback)}{" "}
                {formatMinorBaht(item.expected_cb_minor)}
                {" · "}
                {tc(compareCopy.estimateNote)}
              </Text>
              {item.net_pay_minor != null ? (
                <Text style={styles.metric}>
                  {tc(compareCopy.youPay)} {formatMinorBaht(item.net_pay_minor)}
                </Text>
              ) : null}
            </>
          ) : null}
          {estimatesVisible && shopbackEstimate(item)?.expected_cb_minor != null
            ? (() => {
                const shopback = shopbackEstimate(item);
                if (shopback?.expected_cb_minor == null) return null;
                const caveat = caveatCopy(shopback.caveat, tc);
                const beats = gogocashNetBeatsShopback(item);
                return (
                  <>
                    <Text style={styles.status}>
                      {tc(compareCopy.shopbackEst)}{" "}
                      {formatMinorBaht(shopback.expected_cb_minor)}
                      {" ("}
                      {tc(compareCopy.asOf)} {formatCompareAsOf(shopback.as_of)}
                      {caveat ? `, ${caveat}` : ""}
                      {")"}
                    </Text>
                    {beats === true ? (
                      <Text style={styles.status}>
                        {tc(compareCopy.beatsShopback)}
                      </Text>
                    ) : null}
                    {beats === false ? (
                      <Text style={styles.status}>
                        {tc(compareCopy.shopbackHigher)}
                      </Text>
                    ) : null}
                  </>
                );
              })()
            : null}
          {authReady &&
          !isAuthed &&
          item.status === "matched" &&
          item.rate_source === "shopback" ? (
            <Text style={styles.status}>
              {tc(compareCopy.guestVsShopback)}
            </Text>
          ) : null}
          {estimatesVisible && item.max_cap_minor != null ? (
            <Text style={styles.metric}>
              {tc(compareCopy.maxCashback)}{" "}
              {formatMinorBaht(item.max_cap_minor)}
            </Text>
          ) : null}
        </View>
      ))}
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
      {consentWallOffer ? (
        <ShopRedirectOverlay
          brand={goLinkConsentWallBrand(consentWallOffer)}
          failed
          failureKind="consent"
          onCancel={() => setConsentWallOffer(null)}
          onReviewTerms={reviewTermsForConsentWall}
        />
      ) : null}
    </ProfileSubPageFrame>
  );
}

function createCompareStyles(colors: ThemeColors) {
  return StyleSheet.create({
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
    guestPrompt: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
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
