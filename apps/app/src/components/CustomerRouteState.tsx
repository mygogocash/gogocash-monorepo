import { useContext, useEffect, type ReactNode } from "react";
import { Link, usePathname } from "expo-router";
import { IntlContext, type MessageDescriptor } from "react-intl";
import {
  AlertCircle as AlertIcon,
  CheckCircle2 as CheckIcon,
  Inbox as EmptyIcon,
  Lock as LockIcon,
  WifiOff as OfflineIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import {
  ActivityIndicator,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import {
  trackEmptyStateShown,
  trackErrorScreenShown,
} from "@mobile/analytics/events";
import { getMobilePageType } from "@mobile/analytics/pageTracking";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { RouteLoadingSkeleton } from "@mobile/components/Skeleton";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

export type CustomerRouteStateVariant =
  | "empty"
  | "error"
  | "loading"
  | "offline"
  | "success"
  | "unauthenticated";

export type CustomerRouteStateAction = {
  accessibilityLabel?: string;
  href?: string;
  label: string;
  onPress?: () => void;
};

export type CustomerRouteLoadingPresentation = "skeleton" | "status";

// Resolve a message via react-intl when an IntlProvider is mounted (the real app: LocaleProvider),
// else fall back to the descriptor's English `defaultMessage`. Reading IntlContext directly (rather
// than useIntl()) is non-throwing, so the component still renders when mounted in isolation.
function useSafeFormatMessage(): (descriptor: MessageDescriptor) => string {
  const intl = useContext(IntlContext);
  return (descriptor: MessageDescriptor): string =>
    intl ? intl.formatMessage(descriptor) : (descriptor.defaultMessage as string);
}

// react-intl message descriptors per variant. `id` resolves against the merged catalog (web + mobile
// overlay) under the active locale; `defaultMessage` preserves the original English so the copy still
// renders correctly when no IntlProvider is mounted (e.g. isolated render smoke tests).
const routeStateCopy = {
  empty: {
    body: { defaultMessage: "Nothing is available here yet.", id: "mobileStateEmptyBody" },
    title: { defaultMessage: "No activity yet", id: "mobileStateEmptyTitle" },
  },
  error: {
    body: {
      defaultMessage: toastErrorMessages.generic,
      id: "mobileStateErrorBody",
    },
    title: { defaultMessage: "We could not load this page", id: "mobileStateErrorTitle" },
  },
  loading: {
    body: { defaultMessage: "Preparing your GoGoCash experience.", id: "mobileStateLoadingBody" },
    title: { defaultMessage: "Loading GoGoCash", id: "mobileStateLoadingTitle" },
  },
  offline: {
    body: {
      defaultMessage: "Reconnect to the internet, then try again.",
      id: "mobileStateOfflineBody",
    },
    title: { defaultMessage: "You are offline", id: "mobileStateOfflineTitle" },
  },
  success: {
    body: { defaultMessage: "Your request was completed.", id: "mobileStateSuccessBody" },
    title: { defaultMessage: "Done", id: "mobileStateSuccessTitle" },
  },
  unauthenticated: {
    body: {
      defaultMessage: "Sign in to continue to this GoGoCash page.",
      id: "mobileStateUnauthenticatedBody",
    },
    title: { defaultMessage: "Sign in required", id: "mobileStateUnauthenticatedTitle" },
  },
} satisfies Record<
  CustomerRouteStateVariant,
  { body: { defaultMessage: string; id: string }; title: { defaultMessage: string; id: string } }
>;

/**
 * Why an empty state is empty (#1864). "zero" = the member genuinely has
 * nothing yet; "no-results" = their filters/search matched nothing. Emitted as
 * `empty_reason` on empty_state_shown so the funnel can tell the two apart.
 */
export type CustomerRouteStateEmptyReason = "zero" | "no-results";

export function CustomerRouteState({
  action,
  body,
  embedded = false,
  icon,
  loadingPresentation = "skeleton",
  loadingSkeleton,
  reason,
  secondaryAction,
  testID,
  title,
  variant,
  wide = false,
}: {
  action?: CustomerRouteStateAction;
  body?: string;
  embedded?: boolean;
  /**
   * Founder-approved artwork in place of the variant's default icon shell
   * (#1864: withdraw's wallet illustration, favorites' heart badge). The node
   * replaces the whole 76pt chip, not just the glyph inside it, because the
   * approved drawings carry their own size and surface — cropping them into
   * the chip is exactly the redraw the review forbade. Callers that want the
   * chip look bring their own badge wrapper. Ignored while loading: a spinner
   * is a promise of progress no artwork should silently replace.
   */
  icon?: ReactNode;
  loadingPresentation?: CustomerRouteLoadingPresentation;
  loadingSkeleton?: ReactNode;
  reason?: CustomerRouteStateEmptyReason;
  secondaryAction?: CustomerRouteStateAction;
  testID?: string;
  title?: string;
  variant: CustomerRouteStateVariant;
  /**
   * Full-bleed zero-state card: drops the 430pt cap so the box spans its
   * section instead of floating as a narrow tile on wide layouts. Opt-in —
   * every other caller keeps the compact card.
   */
  wide?: boolean;
}) {
  const styles = useThemedStyles(createRouteStateStyles);
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const formatMessage = useSafeFormatMessage();
  const copy = routeStateCopy[variant];
  const isAlertVariant = variant === "error" || variant === "offline";
  const pathname = usePathname() ?? "/";
  const pageType = getMobilePageType(pathname);
  const isRetryable = Boolean(action?.onPress || action?.href);
  const resolvedTitle = title ?? formatMessage(copy.title);
  const resolvedBody = body ?? formatMessage(copy.body);

  // D9 friction: empty / error surfaces (never loading).
  useEffect(() => {
    if (variant === "loading" || variant === "success") {
      return;
    }
    try {
      if (variant === "empty") {
        trackEmptyStateShown({ pageType, emptyReason: reason });
        return;
      }
      if (
        variant === "error" ||
        variant === "offline" ||
        variant === "unauthenticated"
      ) {
        trackErrorScreenShown({
          pageType,
          errorType: variant,
          isRetryable,
        });
      }
    } catch {
      // Telemetry must never break route-state rendering.
    }
  }, [variant, pageType, isRetryable, reason]);

  // Passive route hydration is content-shaped by default. A screen can still
  // supply a closer skeleton (Wallet, Shop Detail, etc.), while the surrounding
  // progressbar keeps the loading state available to assistive technology.
  if (variant === "loading" && loadingPresentation === "skeleton") {
    const skeleton = loadingSkeleton ?? (
      <RouteLoadingSkeleton embedded={embedded} />
    );
    const loadingState = (
      <View
        accessibilityLabel={`${resolvedTitle}. ${resolvedBody}`}
        accessibilityLiveRegion="polite"
        accessibilityRole="progressbar"
        style={styles.loadingState}
      >
        {skeleton}
      </View>
    );

    if (embedded) {
      return (
        <View style={styles.embeddedRoot} testID={testID}>
          {loadingState}
        </View>
      );
    }

    return (
      <View style={styles.viewport} testID={testID}>
        <View style={[styles.phoneFrame, isDesktop ? styles.phoneFrameDesktop : null]}>
          {loadingState}
        </View>
        <CustomerDesktopFooterSlot
          style={[styles.desktopFooter, isDesktop ? styles.desktopFooterPinned : null]}
        />
      </View>
    );
  }

  const stateCard = (
    <View
      accessibilityLabel={
        variant === "loading" ? `${resolvedTitle}. ${resolvedBody}` : undefined
      }
      accessibilityLiveRegion={variant === "loading" ? "polite" : undefined}
      accessibilityRole={
        variant === "loading"
          ? "progressbar"
          : isAlertVariant
            ? "alert"
            : undefined
      }
      style={[styles.card, wide ? styles.cardWide : null]}
    >
      {icon !== undefined && variant !== "loading" ? (
        icon
      ) : (
        <View style={[styles.iconShell, styles[`${variant}IconShell`]]}>
          {variant === "loading" ? (
            <ActivityIndicator
              accessibilityElementsHidden
              accessible={false}
              aria-hidden
              color={colors.primaryDark}
              importantForAccessibility="no-hide-descendants"
              size="large"
            />
          ) : (
            renderStateIcon(variant, colors)
          )}
        </View>
      )}
      <Text style={styles.title}>{resolvedTitle}</Text>
      <Text style={styles.body}>{resolvedBody}</Text>
      {action || secondaryAction ? (
        <View style={styles.actionStack}>
          {action ? <RouteStateAction action={action} emphasis="primary" /> : null}
          {secondaryAction ? (
            <RouteStateAction action={secondaryAction} emphasis="secondary" />
          ) : null}
        </View>
      ) : null}
    </View>
  );

  if (embedded) {
    return (
      <View style={styles.embeddedRoot} testID={testID}>
        {stateCard}
      </View>
    );
  }

  return (
    <View style={styles.viewport} testID={testID}>
      <View style={[styles.phoneFrame, isDesktop ? styles.phoneFrameDesktop : null]}>{stateCard}</View>
      <CustomerDesktopFooterSlot
        style={[styles.desktopFooter, isDesktop ? styles.desktopFooterPinned : null]}
      />
    </View>
  );
}

function renderStateIcon(variant: Exclude<CustomerRouteStateVariant, "loading">, colors: ThemeColors) {
  if (variant === "error") {
    return <AlertIcon color={colors.danger} size={34} strokeWidth={typography.iconStrokeWidth} />;
  }

  if (variant === "offline") {
    return (
      <OfflineIcon color={colors.accent} size={34} strokeWidth={typography.iconStrokeWidth} />
    );
  }

  if (variant === "unauthenticated") {
    return <LockIcon color={colors.accent} size={34} strokeWidth={typography.iconStrokeWidth} />;
  }

  if (variant === "success") {
    return (
      <CheckIcon color={colors.primaryDark} size={34} strokeWidth={typography.iconStrokeWidth} />
    );
  }

  return <EmptyIcon color={colors.primaryDark} size={34} strokeWidth={typography.iconStrokeWidth} />;
}

function RouteStateAction({
  action,
  emphasis,
}: {
  action: CustomerRouteStateAction;
  emphasis: "primary" | "secondary";
}) {
  const styles = useThemedStyles(createRouteStateStyles);
  const button = (
    <MotionPressable
      accessibilityLabel={action.accessibilityLabel}
      accessibilityRole={action.href ? "link" : "button"}
      onPress={action.onPress}
      pressScale={0.98}
      style={StyleSheet.flatten([
        styles.actionButton,
        emphasis === "secondary" ? styles.secondaryAction : null,
      ])}
    >
      <Text
        style={[
          styles.actionText,
          emphasis === "secondary" ? styles.secondaryActionText : null,
        ]}
      >
        {action.label}
      </Text>
    </MotionPressable>
  );

  if (!action.href) {
    return button;
  }

  return (
    <Link asChild href={action.href as never}>
      {button}
    </Link>
  );
}

function createRouteStateStyles(colors: ThemeColors) {
  return StyleSheet.create({
  viewport: {
    alignItems: "center",
    backgroundColor: colors.background,
    flex: 1,
  },
  phoneFrame: {
    alignItems: "center",
    backgroundColor: colors.background,
    flex: 1,
    justifyContent: "center",
    maxWidth: mobileShellLayout.contentMaxWidth,
    padding: spacing.lg,
    width: "100%",
  },
  phoneFrameDesktop: {
    flexGrow: 1,
    justifyContent: "flex-start",
    paddingTop: spacing.xl,
  },
  desktopFooter: {
    width: "100%",
  },
  desktopFooterPinned: {
    flexShrink: 0,
    marginTop: "auto",
  },
  embeddedRoot: {
    alignSelf: "stretch",
    width: "100%",
  },
  card: {
    alignItems: "center",
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    gap: spacing.md,
    maxWidth: 430,
    padding: spacing.xl,
    width: "100%",
    boxShadow: shadows.cardCss,
  },
  cardWide: {
    maxWidth: "100%",
  },
  iconShell: {
    alignItems: "center",
    backgroundColor: colors.primarySoft,
    borderRadius: radii.chip,
    height: 76,
    justifyContent: "center",
    width: 76,
  },
  emptyIconShell: {
    backgroundColor: colors.primarySoft,
  },
  errorIconShell: {
    backgroundColor: colors.warningSoft,
  },
  loadingIconShell: {
    backgroundColor: colors.primarySoft,
  },
  loadingState: {
    width: "100%",
  },
  offlineIconShell: {
    backgroundColor: colors.warningSoft,
  },
  successIconShell: {
    backgroundColor: colors.primarySoft,
  },
  unauthenticatedIconShell: {
    backgroundColor: colors.primarySoft,
  },
  title: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: typography.titleWeight,
    letterSpacing: typography.letterSpacing,
    lineHeight: typography.titleLineHeight,
    textAlign: "center",
  },
  body: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.body,
    fontWeight: typography.bodyWeight,
    lineHeight: typography.bodyLineHeight,
    textAlign: "center",
  },
  actionStack: {
    gap: spacing.sm,
    marginTop: spacing.xs,
    width: "100%",
  },
  actionButton: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderColor: colors.primary,
    borderRadius: radii.chip,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: spacing.lg,
  },
  secondaryAction: {
    backgroundColor: colors.card,
  },
  actionText: {
    color: colors.onPrimary,
    fontFamily: typography.family,
    fontSize: typography.action,
    fontWeight: typography.actionWeight,
    lineHeight: typography.actionLineHeight,
  },
  secondaryActionText: {
    color: colors.primaryDark,
  },
});
}
