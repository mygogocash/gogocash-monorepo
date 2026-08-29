import { Redirect, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Share, StyleSheet, Text, View } from "react-native";

import {
  trackCompareKitOpen,
  trackCompareWinnerClick,
} from "@mobile/analytics/events";
import {
  postCompareRankItems,
  type CompareRankedItem,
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
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { compareCopy } from "@mobile/screens/compareCopy";
import {
  getCompareKit,
  type CompareKitRow,
} from "@mobile/screens/compare/kitCatalog";
import {
  defaultReminderKindForKit,
  rememberCompareKitReminder,
  scheduledCompareKitSlugs,
} from "@mobile/screens/compare/kitReminder";
import {
  compareKitShareTemplate,
  getCompareWinnerClickCount,
  isCompareKitShareUnlocked,
  recordCompareWinnerClick,
} from "@mobile/screens/compare/kitShare";
import { compareOfferFromRank } from "@mobile/screens/compareGoLinkMint";

export function CustomerCompareKitScreen({ kitSlug }: { kitSlug: string }) {
  const styles = useThemedStyles(createKitStyles);
  const tc = useCopy();
  const router = useRouter();
  const compareLive = useMarketCompareEnabled();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const region = useCatalogCountry();
  const kit = getCompareKit(kitSlug);
  const [rankedBySlot, setRankedBySlot] = useState<
    Record<number, CompareRankedItem>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [consentWallOffer, setConsentWallOffer] =
    useState<GoLinkOfferLike | null>(null);
  const [winnerClicks, setWinnerClicks] = useState(getCompareWinnerClickCount);
  const [reminderSlugs, setReminderSlugs] = useState(scheduledCompareKitSlugs);
  const { show: showToast } = useToast();

  const sessionIdentity = resolveMobileSessionIdentity(session);
  const sessionAccountId = sessionIdentity?.accountId ?? "";

  useFocusEffect(
    useCallback(() => {
      setWinnerClicks(getCompareWinnerClickCount());
      setReminderSlugs([...scheduledCompareKitSlugs()]);
    }, []),
  );

  useEffect(() => {
    if (!isCompareEnabled() || !compareLive || !kit) return;
    trackCompareKitOpen({ kitId: kit.slug });
  }, [compareLive, kitSlug]);

  useEffect(() => {
    if (!isCompareEnabled() || !compareLive || !kit || !authReady) return;
    const indexed = kit.rows
      .map((item, index) => ({ index, url: item.url }))
      .filter((item): item is { index: number; url: string } =>
        Boolean(item.url),
      );
    if (indexed.length === 0) return;
    setError(null);
    setRankedBySlot({});
    let cancelled = false;
    void (async () => {
      const next: Record<number, CompareRankedItem> = {};
      try {
        for (let offset = 0; offset < indexed.length; offset += 3) {
          if (cancelled) return;
          const chunk = indexed.slice(offset, offset + 3);
          const result = await postCompareRankItems({
            apiUrl: getMobileEnv().apiUrl,
            items: chunk.map((item, slot) => ({ slot, url: item.url })),
            country: region,
            requestIdentity: resolveMobileSessionIdentity(session) ?? undefined,
          });
          if (cancelled) return;
          for (const ranked of result.items) {
            const original = chunk[ranked.slot];
            if (!original) continue;
            next[original.index] = { ...ranked, slot: original.index };
          }
        }
        if (!cancelled) {
          setRankedBySlot(next);
          setError(null);
        }
      } catch {
        if (!cancelled) {
          setRankedBySlot({});
          setError(tc(compareCopy.rankFailed));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [compareLive, kit, region, sessionAccountId, authReady, tc]);

  if (!isCompareEnabled() || !compareLive) {
    return <Redirect href="/" />;
  }
  if (!kit) {
    return <Redirect href="/compare" />;
  }

  const loginHref = buildLoginRedirectWithCallback(`/compare/${kit.slug}`);

  const mintRow = async (item: CompareKitRow, slot: number) => {
    const ranked = rankedBySlot[slot];
    const offer = ranked ? compareOfferFromRank(ranked) : null;
    if (!item.url || !offer) return;
    if (!authReady) return;
    if (!isAuthed) {
      router.push(loginHref as never);
      return;
    }
    const identity = resolveMobileSessionIdentity(session);
    if (!identity) {
      router.push(loginHref as never);
      return;
    }
    trackCompareWinnerClick({
      kitId: kit.slug,
      brandToken: ranked.brand_token,
    });
    setWinnerClicks(recordCompareWinnerClick());
    try {
      const outcome = await openGoLinkTracked(offer, item.url, {
        apiUrl: getMobileEnv().apiUrl,
        region,
        requestIdentity: identity,
        userId: identity.accountId,
      });
      const remedy = goLinkFailureRemedy(outcome);
      if (remedy === "none") {
        setError(null);
        return;
      }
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

  const shareUnlocked = isCompareKitShareUnlocked(winnerClicks);
  const reminderAlreadySet = reminderSlugs.includes(kit.slug);

  const shareKit = () => {
    const clicks = getCompareWinnerClickCount();
    setWinnerClicks(clicks);
    if (!isCompareKitShareUnlocked(clicks)) return;
    void Share.share({
      message: compareKitShareTemplate({
        city: kit.destination,
        kitTitle: tc(kit.title),
      }),
    }).catch(() => {
      showToast(tc(compareCopy.shareFailed), {
        durationMs: motion.duration.toastLong,
      });
    });
  };

  const setReminder = () => {
    const kind = defaultReminderKindForKit(kit.rows.map((row) => row.kind));
    const decision = rememberCompareKitReminder(kit.slug, kind);
    if (!decision.ok) {
      showToast(tc(compareCopy.reminderSet), {
        durationMs: motion.duration.toastLong,
      });
      return;
    }
    setReminderSlugs(scheduledCompareKitSlugs());
  };

  return (
    <ProfileSubPageFrame
      onBackPress={() => router.back()}
      title={tc(kit.title)}
    >
      <Text style={styles.intro}>{tc(kit.subtitle)}</Text>
      {shareUnlocked ? (
        <Pressable accessibilityRole="button" onPress={shareKit}>
          <Text style={styles.share}>{tc(compareCopy.shareKit)}</Text>
        </Pressable>
      ) : (
        <Text style={styles.status}>{tc(compareCopy.shareKitLocked)}</Text>
      )}
      {reminderAlreadySet ? (
        <Text style={styles.status}>{tc(compareCopy.reminderSet)}</Text>
      ) : (
        <Pressable accessibilityRole="button" onPress={setReminder}>
          <Text style={styles.share}>{tc(compareCopy.reminderAction)}</Text>
        </Pressable>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {kit.rows.map((item, slot) => {
        const ranked = rankedBySlot[slot];
        const canMint = Boolean(item.url && ranked?.mintable);
        return (
          <View key={item.id} style={styles.card}>
            <Text style={styles.window}>{tc(item.window)}</Text>
            <Text style={styles.title}>{tc(item.title)}</Text>
            {item.kind === "exclusion" ? (
              <Text style={styles.status}>{tc(compareCopy.noMint)}</Text>
            ) : null}
            {canMint ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void mintRow(item, slot);
                }}
                style={styles.primaryButton}
              >
                <Text style={styles.primaryButtonText}>{tc("Shop Now")}</Text>
              </Pressable>
            ) : item.url ? (
              <Text style={styles.status}>{tc(compareCopy.noMint)}</Text>
            ) : null}
          </View>
        );
      })}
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

function createKitStyles(colors: ThemeColors) {
  return StyleSheet.create({
    intro: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 20,
    },
    share: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    error: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    window: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "700",
    },
    title: {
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
  });
}
