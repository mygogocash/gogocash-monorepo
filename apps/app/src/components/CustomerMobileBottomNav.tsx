import { useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { type ComponentType, useEffect, useRef, useState } from "react";
import {
  Modal,
  Platform,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import {
  CircleUserRound as ProfileIcon,
  Home as HomeIcon,
  Link2 as LinkIcon,
  Trophy as TrophyIcon,
  WalletCards as WalletIcon,
} from "@mobile/theme/icons";

import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { WalletRevealOverlay } from "@mobile/components/WalletRevealOverlay";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { queueProtectedBottomNavWhileSessionHydrates } from "@mobile/auth/protectedBottomNavPress";
import {
  getBottomNavEdgeInsets,
  mobileShellLayout,
  webMobileBottomNavItems,
} from "@mobile/design/webDesignParity";
import { filterHiddenBottomNavItems } from "@mobile/config/featureFlags";
import {
  GOLINK_COMING_SOON_OPACITY,
  GoLinkSoonBadge,
  isGoLinkComingSoonTab,
} from "@mobile/components/goLinkNavTab";
import { useWalletReveal } from "@mobile/hooks/useWalletReveal";
import { haptics } from "@mobile/lib/haptics";
import { measureWalletFabOrigin } from "@mobile/lib/measureWalletFabOrigin";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  bottomNavRouteIdFromHref,
  resolveBottomNavActiveRouteId,
  type BottomNavRouteId,
} from "@mobile/navigation/bottomNavActiveRoute";
import { CustomerGoLinkScreen } from "@mobile/screens/CustomerGoLinkScreen";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

type BottomNavIconComponent = ComponentType<{
  color?: string;
  size?: number;
  strokeWidth?: number;
}>;

const bottomNavIcons: Record<string, BottomNavIconComponent> = {
  golink: LinkIcon,
  home: HomeIcon,
  profile: ProfileIcon,
  quest: TrophyIcon,
  wallet: WalletIcon,
};

export function CustomerMobileBottomNav({
  activeRouteId: activeRouteIdOverride,
  bottomInset,
  onGoLinkPress,
  webScrollContainerChild = false,
}: {
  activeRouteId?: BottomNavRouteId;
  bottomInset: number;
  /** When set, GoGoLink opens as a sheet overlay instead of navigating to `/golink`. */
  onGoLinkPress?: () => void;
  /**
   * Mobile web only: render this nav inside the page ScrollView and keep it
   * visually fixed. Wheel/touch gestures then bubble to the actual scroller
   * instead of being trapped by a sibling overlay.
   */
  webScrollContainerChild?: boolean;
}) {
  const tc = useCopy();
  const router = useRouter();
  const pathname = usePathname();
  const { callbackUrl } = useLocalSearchParams<{ callbackUrl?: string | string[] }>();
  const session = useMobileSessionSnapshot();
  const { isAuthed, ready } = useAuthGuardSession();
  const [goLinkSheetOpen, setGoLinkSheetOpen] = useState(false);
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles(createBottomNavStyles);
  const walletReveal = useWalletReveal();
  const walletFabRef = useRef<View | null>(null);
  // Cancels an in-flight FAB measurement (see measureWalletFabOrigin). Must
  // be invoked on unmount: otherwise a measureInWindow callback that
  // resolves after teardown can still start a reveal — and its navigate
  // timer — that nothing is left to own or cancel.
  const walletMeasureCancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      walletMeasureCancelRef.current?.();
    };
  }, []);

  const activeRouteId = resolveBottomNavActiveRouteId({
    activeRouteId: activeRouteIdOverride,
    callbackUrl,
    pathname,
  });

  function handleBottomNavPress(href: string) {
    if (href === "/golink") {
      if (onGoLinkPress) {
        onGoLinkPress();
      } else {
        setGoLinkSheetOpen(true);
      }
      return;
    }

    if (href === "/wallet") {
      // The reveal must never bypass the auth guard: an unauthed tap has to
      // land wherever the guard actually sends it (login), not on a wallet
      // reveal it's about to be redirected away from. A not-ready (hydrating)
      // session resolves to "/wallet" here too (queued), so it falls through
      // to the reveal below exactly like the authed case.
      const protectedTarget = queueProtectedBottomNavWhileSessionHydrates(href, {
        isAuthed,
        ready,
      });
      if (protectedTarget && protectedTarget !== "/wallet") {
        router.push(protectedTarget as never);
        return;
      }

      // Fire-and-forget: haptics never throws (src/lib/haptics.ts) and must not
      // delay navigation.
      void haptics.impact();

      // Cancel any measurement still in flight from a previous tap before
      // starting a new one, so a stale callback can't fire the wrong reveal.
      walletMeasureCancelRef.current?.();
      walletMeasureCancelRef.current = measureWalletFabOrigin(
        walletFabRef.current,
        (origin) => {
          walletMeasureCancelRef.current = null;
          walletReveal.start(origin, () => router.push("/wallet" as never));
        },
      );
      return;
    }

    const protectedTarget = queueProtectedBottomNavWhileSessionHydrates(href, {
      isAuthed,
      ready,
    });
    if (protectedTarget) {
      router.push(protectedTarget as never);
      return;
    }

    router.push(href as never);
  }

  return (
    <>
      <View
        style={[
          styles.bottomNavWrap,
          getBottomNavEdgeInsets(bottomInset),
          webScrollContainerChild ? webFixedBottomNavStyle : null,
        ]}
      >
        <View
          style={[
            styles.bottomNav,
            {
              backgroundColor: surfaces.bottomNavBackground,
              borderColor: surfaces.bottomNavBorder,
            },
          ]}
        >
          {filterHiddenBottomNavItems(webMobileBottomNavItems).map((item) => {
            const routeId = bottomNavRouteIdFromHref(item.href);
            const active = routeId === activeRouteId;
            const emphasized = "emphasized" in item && item.emphasized;
            const comingSoon = isGoLinkComingSoonTab(item.href);
            // Soft rect wash is for flat tabs only — Wallet FAB uses a circular ring (#992).
            const showActivePill = active && !emphasized;
            const label = tc(item.label);
            const webSelectedProps =
              Platform.OS === "web" ? ({ "aria-selected": active } as const) : null;

            return (
              <MotionPressable
                accessibilityLabel={label}
                accessibilityRole="button"
                accessibilityState={{
                  disabled: comingSoon || undefined,
                  selected: active,
                }}
                {...webSelectedProps}
                disabled={comingSoon}
                key={item.label}
                onPress={
                  comingSoon
                    ? undefined
                    : () => handleBottomNavPress(item.href)
                }
                pressScale={motion.scale.subtlePress}
                style={StyleSheet.flatten([
                  styles.bottomNavItem,
                  emphasized ? styles.bottomNavItemEmphasized : null,
                  showActivePill ? styles.bottomNavItemActive : null,
                  comingSoon ? { opacity: GOLINK_COMING_SOON_OPACITY } : null,
                ])}
              >
                <View
                  ref={emphasized ? walletFabRef : undefined}
                  style={[
                    styles.bottomNavIcon,
                    emphasized ? styles.bottomNavIconEmphasized : null,
                    emphasized && active
                      ? styles.bottomNavIconEmphasizedActive
                      : null,
                  ]}
                >
                  <BottomNavIcon
                    active={active}
                    avatarUrl={
                      typeof session?.avatar_url === "string" &&
                      session.avatar_url.trim()
                        ? session.avatar_url.trim()
                        : null
                    }
                    emphasized={emphasized}
                    name={item.icon}
                  />
                  {comingSoon ? <GoLinkSoonBadge /> : null}
                </View>
                <Text
                  numberOfLines={2}
                  style={[
                    styles.bottomNavLabel,
                    active ? styles.bottomNavTextActive : null,
                  ]}
                >
                  {label}
                </Text>
              </MotionPressable>
            );
          })}
        </View>
      </View>
      {goLinkSheetOpen ? (
        <Modal animationType="none" statusBarTranslucent transparent visible>
          <CustomerGoLinkScreen
            onClose={() => setGoLinkSheetOpen(false)}
            presentation="homeSheet"
          />
        </Modal>
      ) : null}
      <WalletRevealOverlay
        origin={walletReveal.origin}
        progress={walletReveal.progress}
        active={walletReveal.active}
      />
    </>
  );
}

const webFixedBottomNavStyle = {
  position: "fixed",
  zIndex: 20,
} as unknown as ViewStyle;

function BottomNavIcon({
  active,
  avatarUrl,
  emphasized,
  name,
}: {
  active: boolean;
  avatarUrl?: string | null;
  emphasized: boolean;
  name: string;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createBottomNavStyles);
  const Icon = bottomNavIcons[name] ?? HomeIcon;
  const color = emphasized
    ? colors.white
    : active
      ? colors.primaryDark
      : colors.muted;

  /*
   * #1409 — the Profile tab shows the member's photo on EVERY route.
   *
   * This used to read `name === "profile" && active`, so the avatar appeared
   * only on the Profile screen and every other tab fell back to the generic
   * person icon — which reads as having been signed out. `avatarUrl` is passed
   * on every tab from the shared session snapshot, and `ProfileAvatarImage`
   * owns the bundled fallback for a member with no photo, so there was never a
   * data reason for the `active` half of that gate. Active/inactive is a
   * styling distinction, not a reason to swap the component.
   */
  if (name === "profile") {
    return (
      <ProfileAvatarImage
        accessibilityLabel="Profile avatar"
        avatarUrl={avatarUrl}
        size={28}
        style={styles.bottomNavProfileAvatar}
      />
    );
  }

  return (
    <Icon
      color={color}
      size={emphasized ? 28 : 24}
      strokeWidth={typography.iconStrokeWidth}
    />
  );
}

function createBottomNavStyles(colors: ThemeColors) {
  return StyleSheet.create({
    bottomNavWrap: {
      bottom: 0,
      left: 0,
      marginHorizontal: "auto",
      maxWidth: mobileShellLayout.bottomNavMaxWidth,
      position: "absolute",
      right: 0,
    },
    bottomNav: {
      alignItems: "center",
      borderRadius: 28,
      borderWidth: 1,
      boxShadow: shadows.bottomNavCss,
      flexDirection: "row",
      justifyContent: "space-between",
      // Single source of truth: the toast measures this to clear the nav
      // (getToastBottomClearance). Two copies of 86 would drift apart.
      minHeight: mobileShellLayout.bottomNavMinHeight,
      paddingHorizontal: spacing.sm,
    },
    bottomNavItem: {
      alignItems: "center",
      borderRadius: radii.lg,
      flex: 1,
      gap: 2,
      justifyContent: "center",
      minHeight: 62,
      paddingHorizontal: 2,
    },
    bottomNavItemActive: {
      backgroundColor: colors.primarySoft,
    },
    bottomNavItemEmphasized: {
      marginTop: -32,
    },
    bottomNavIcon: {
      alignItems: "center",
      height: 28,
      justifyContent: "center",
      minWidth: 28,
    },
    // Emphasize ≠ selected: neutral ring while inactive so the FAB never looks "on".
    bottomNavIconEmphasized: {
      backgroundColor: colors.primary,
      borderColor: colors.white,
      borderRadius: radii.chip,
      borderWidth: 6,
      height: 64,
      width: 64,
    },
    // Selected Wallet: circular soft ring matching the FAB geometry (#992).
    bottomNavIconEmphasizedActive: {
      borderColor: colors.primarySoft,
      borderWidth: 8,
      height: 68,
      width: 68,
    },
    bottomNavProfileAvatar: {
      // Circular crop is owned by ProfileAvatarImage — no borderRadius here.
      height: 28,
      width: 28,
    },
    bottomNavLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.navLabelWeight,
      // Thai labels (e.g. กระเป๋าเงิน) wrap to two lines instead of clipping (#1148).
      lineHeight: typography.caption + 2,
      textAlign: "center",
      width: "100%",
    },
    bottomNavTextActive: {
      color: colors.primaryDark,
      fontWeight: "600",
    },
  });
}
