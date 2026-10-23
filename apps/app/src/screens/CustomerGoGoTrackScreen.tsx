import { Link, Redirect } from "expo-router";
import {
  ChevronLeft as ChevronLeftIcon,
  ShieldCheck as ShieldIcon,
  Store as StoreIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { type ComponentType } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { DualPaneLayout } from "@mobile/components/layout/DualPaneLayout";
import { GoGoTrackDualPaneList } from "@mobile/components/layout/GoGoTrackDualPaneList";
import {
  getGoGoTrackMode,
  type GoGoTrackMode,
} from "@mobile/config/featureFlags";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useWindowLayout } from "@mobile/hooks/useWindowLayout";
import { haptics } from "@mobile/lib/haptics";
import { useCopy } from "@mobile/i18n/useCopy";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { motion } from "@mobile/theme/motion";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import {
  findGoGoTrackMerchant,
  type GoGoTrackMerchant,
  useGoGoTrackMerchants,
} from "@mobile/gototrack/useGoGoTrackMerchants";

/**
 * The GoGoTrack shop page (`/gototrack/merchant/[id]`). The GoGoTrack page
 * itself, with turning it on and off, is the guide page
 * (`screens/guide/gototrack`, design approved 2026-10-23); the old setup,
 * permissions and settings sub-pages redirect there.
 */
export type GoGoTrackFlowMode = "merchant";

type GoGoTrackIcon = ComponentType<{
  color?: string;
  size?: number;
  strokeWidth?: number;
}>;

type GoGoTrackScreenProps = {
  capabilityOverride?: GoGoTrackMode;
  merchantId?: string;
  merchantCatalogOverride?: GoGoTrackMerchant[];
  mode: GoGoTrackFlowMode;
};

const merchantFlowCopy = {
  detection: {
    eyebrow: "Merchant detail",
    title: "Merchant tracking detail",
    body: "Check supported detection methods and activation status for this merchant.",
  },
  storeSafe: {
    eyebrow: "Verified merchant",
    title: "Merchant cashback detail",
    body: "Confirm this store is supported, then start the cashback session in GoGoLink before opening the shopping app.",
  },
} as const;

export function CustomerGoGoTrackScreen({
  capabilityOverride,
  merchantId,
  merchantCatalogOverride,
}: GoGoTrackScreenProps) {
  const styles = useThemedStyles(createGoGoTrackScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const windowLayout = useWindowLayout();
  const chrome = useSessionAppChrome();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const capability = capabilityOverride ?? getGoGoTrackMode();
  const catalogOnly = capability === "catalog";
  const copy = catalogOnly ? merchantFlowCopy.storeSafe : merchantFlowCopy.detection;
  const {
    loading: queriedMerchantLoading,
    merchant: queriedMerchant,
    merchants: queriedMerchants,
  } = useGoGoTrackMerchants(
    merchantId,
    undefined,
    merchantCatalogOverride === undefined,
  );
  const merchants = merchantCatalogOverride ?? queriedMerchants;
  const merchant = merchantCatalogOverride
    ? findGoGoTrackMerchant(merchantCatalogOverride, merchantId)
    : queriedMerchant;
  const merchantLoading = merchantCatalogOverride
    ? false
    : queriedMerchantLoading;
  const merchantLabel = merchant?.name ?? merchantId;

  // GoGoTrack rollout flag (and the market's own switch, as the Profile menu
  // reads it): when hidden every gototrack route bounces to the profile hub.
  // Guard sits below the hooks so hook order stays unconditional.
  if (capability === "hidden" || chrome.features.gototrack === "hidden") {
    return <Redirect href="/profile" />;
  }

  return (
    <AccountPageShell
      activeRouteId="profile"
      showProfileRail
      showTitle={false}
      title={tc(copy.title)}
    >
      <View style={styles.page}>
        {isDesktop ? null : (
          <Link asChild href="/gototrack">
            <MotionPressable
              accessibilityRole="link"
              hitSlop={{ bottom: 8, left: 8, right: 8, top: 8 }}
              pressScale={0.98}
              style={styles.backLink}
            >
              <ChevronLeftIcon
                color={colors.accent}
                size={26}
                strokeWidth={typography.iconStrokeWidth}
              />
              <Text style={styles.backLinkText}>{tc("GoGoTrack")}</Text>
            </MotionPressable>
          </Link>
        )}

        <View style={styles.hero}>
          <View style={styles.heroIcon}>
            <ShieldIcon
              color={colors.onPrimary}
              size={28}
              strokeWidth={typography.iconStrokeWidth}
            />
          </View>
          <Text numberOfLines={1} style={styles.eyebrow}>
            {tc(copy.eyebrow)}
          </Text>
          <Text numberOfLines={1} style={styles.title}>
            {tc(copy.title)}
          </Text>
          <Text style={styles.body}>{tc(copy.body)}</Text>
          {merchantId ? (
            <View style={styles.merchantIdPill}>
              <Text style={styles.merchantIdLabel}>
                {merchant ? "merchant" : "merchantId"}
              </Text>
              <Text style={styles.merchantIdValue}>{merchantLabel}</Text>
            </View>
          ) : null}
        </View>

        {windowLayout.canDualPane ? (
          <DualPaneLayout
            collapseToStack={false}
            detail={
              <MerchantContent
                loading={merchantLoading}
                merchant={merchant}
                merchantId={merchantId}
                storeSafe={catalogOnly}
              />
            }
            hasDetail
            hingeBounds={windowLayout.hingeBounds}
            isSeparating={windowLayout.isSeparating}
            list={
              <GoGoTrackDualPaneList
                merchants={merchants}
                selectedMerchantId={merchantId}
              />
            }
          />
        ) : (
          <MerchantContent
            loading={merchantLoading}
            merchant={merchant}
            merchantId={merchantId}
            storeSafe={catalogOnly}
          />
        )}
      </View>
    </AccountPageShell>
  );
}

type MerchantContentProps = {
  loading: boolean;
  merchant: GoGoTrackMerchant | null;
  merchantId?: string;
  storeSafe?: boolean;
};

function MerchantContent({
  loading,
  merchant,
  merchantId,
  storeSafe = false,
}: MerchantContentProps) {
  const styles = useThemedStyles(createGoGoTrackScreenStyles);
  const merchantName = merchant?.name ?? merchantId ?? "Selected merchant";
  const catalogStatus = loading
    ? "Checking live merchant catalog."
    : merchant
      ? merchant.enabled
        ? "Live catalog marks this merchant as supported."
        : "Live catalog found this merchant, but tracking is disabled."
      : "Merchant is not in the live GoGoTrack catalog yet.";
  // Every live brand is listed (2026-10-19), but only mapped ones carry Android
  // packages; the rest start in GoGoLink even where detection is on.
  const startWithGoLink = storeSafe || (merchant !== null && merchant.androidPackages.length === 0);
  const packageSummary = storeSafe
    ? "Automatic app detection is unavailable in this Play build. Start in GoGoLink before opening the supported store."
    : merchant?.androidPackages.length
      ? `Android packages: ${merchant.androidPackages.join(", ")}.`
      : merchant
        ? "This store isn't detected automatically yet. Start in GoGoLink before you shop to earn cashback."
        : "Android package detection details are not available for this route yet.";
  return (
    <>
      <View style={styles.card}>
        <SectionHeader
          icon={StoreIcon}
          subtitle="Merchant support is explicit so unsupported flows do not look tracked."
          title={merchantName}
        />
        <InfoRow
          body={catalogStatus}
          icon={ShieldIcon}
          title="Catalog status"
        />
        <InfoRow
          body={packageSummary}
          icon={StoreIcon}
          title={storeSafe ? "Store-safe mode" : "Android package detection"}
        />
        <InfoRow
          body={
            startWithGoLink
              ? "GoGoLink creates the attributable link before the shopping app opens."
              : "Cashback evidence stays on-device until activation is confirmed."
          }
          icon={ShieldIcon}
          title="Cashback evidence"
        />
      </View>
      <View style={styles.actionGrid}>
        <PrimaryLink href="/gototrack" label="GoGoTrack overview" />
        <SecondaryLink
          href={startWithGoLink ? "/golink" : "/gototrack/settings"}
          label={startWithGoLink ? "Start with GoGoLink" : "Tracking settings"}
        />
      </View>
    </>
  );
}

function SectionHeader({
  icon: Icon,
  subtitle,
  title,
}: {
  icon: GoGoTrackIcon;
  subtitle: string;
  title: string;
}) {
  const styles = useThemedStyles(createGoGoTrackScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionIcon}>
        <Icon
          color={colors.primaryDark}
          size={20}
          strokeWidth={typography.iconStrokeWidth}
        />
      </View>
      <View style={styles.sectionCopy}>
        <Text numberOfLines={1} style={styles.sectionTitle}>
          {tc(title)}
        </Text>
        <Text style={styles.sectionSubtitle}>{tc(subtitle)}</Text>
      </View>
    </View>
  );
}

function InfoRow({
  body,
  icon: Icon,
  title,
}: {
  body: string;
  icon: GoGoTrackIcon;
  title: string;
}) {
  const styles = useThemedStyles(createGoGoTrackScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.infoRow}>
      <View style={styles.infoIcon}>
        <Icon
          color={colors.primaryDark}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
      </View>
      <View style={styles.infoCopy}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {tc(title)}
        </Text>
        <Text style={styles.rowBody}>{tc(body)}</Text>
      </View>
    </View>
  );
}

function PrimaryLink({ href, label }: { href: string; label: string }) {
  const styles = useThemedStyles(createGoGoTrackScreenStyles);
  const tc = useCopy();
  return (
    <Link asChild href={href as never}>
      <MotionPressable
        onPress={() => {
          // Fire-and-forget selection cue; navigation still flows through Link.
          void haptics.impact();
        }}
        pressScale={motion.scale.subtlePress}
        style={styles.primaryButton}
      >
        <Text numberOfLines={1} style={styles.primaryButtonText}>
          {tc(label)}
        </Text>
      </MotionPressable>
    </Link>
  );
}

function SecondaryLink({ href, label }: { href: string; label: string }) {
  const styles = useThemedStyles(createGoGoTrackScreenStyles);
  const tc = useCopy();
  return (
    <Link asChild href={href as never}>
      <MotionPressable
        onPress={() => {
          // Fire-and-forget selection cue; navigation still flows through Link.
          void haptics.impact();
        }}
        pressScale={motion.scale.subtlePress}
        style={styles.secondaryButton}
      >
        <Text numberOfLines={1} style={styles.secondaryButtonText}>
          {tc(label)}
        </Text>
      </MotionPressable>
    </Link>
  );
}

function createGoGoTrackScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    page: {
      gap: spacing.md,
      width: "100%",
    },
    backLink: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.xs,
      minHeight: 44,
    },
    backLinkText: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "700",
    },
    hero: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.lg,
      boxShadow: shadows.cardCss,
    },
    heroIcon: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 18,
      height: 52,
      justifyContent: "center",
      width: 52,
    },
    eyebrow: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "700",
      textTransform: "uppercase",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: "700",
      lineHeight: 34,
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: 22,
    },
    merchantIdPill: {
      alignSelf: "flex-start",
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    merchantIdLabel: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "700",
    },
    merchantIdValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "700",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
      boxShadow: shadows.cardCss,
    },
    sectionHeader: {
      flexDirection: "row",
      gap: spacing.md,
    },
    sectionIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: 14,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    sectionCopy: {
      flex: 1,
      gap: 4,
    },
    sectionTitle: sectionHeaderStyle(colors),
    sectionSubtitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    infoRow: {
      alignItems: "flex-start",
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.md,
      padding: spacing.md,
    },
    infoIcon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: 12,
      height: 34,
      justifyContent: "center",
      width: 34,
    },
    infoCopy: {
      flex: 1,
      gap: 4,
    },
    rowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
    rowBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 18,
    },
    actionGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
    },
    primaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      minHeight: 46,
      justifyContent: "center",
      paddingHorizontal: spacing.lg,
    },
    primaryButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
    secondaryButton: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      minHeight: 46,
      justifyContent: "center",
      paddingHorizontal: spacing.lg,
    },
    secondaryButtonText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "800",
    },
  });
}
