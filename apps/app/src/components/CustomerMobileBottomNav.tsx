import { useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { type ComponentType, useEffect, useRef, useState } from "react";
import {
  Animated,
  type LayoutChangeEvent,
  Modal,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import {
  CircleUserRound as ProfileIcon,
  Home as HomeIcon,
  Link2 as LinkIcon,
  Trophy as TrophyIcon,
  WalletCards as WalletIcon,
} from "@mobile/theme/icons";

import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  resolveCollapsedNavInset,
  useBottomNavCollapseProgress,
} from "@mobile/components/bottomNavScrollCollapse";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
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
import { resolveProfileInitials } from "@mobile/account/profileIdentity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  bottomNavRouteIdFromHref,
  resolveBottomNavActiveRouteId,
  type BottomNavRouteId,
} from "@mobile/navigation/bottomNavActiveRoute";
import { CustomerGoLinkScreen } from "@mobile/screens/CustomerGoLinkScreen";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, typography } from "@mobile/theme/tokens";

/**
 * Shrunk-state geometry (owner-approved 2026-08-06). The open values stay where they
 * are: `mobileShellLayout.bottomNavMinHeight` (62) is read by
 * `getToastBottomClearance`, and toasts deliberately keep clearing the OPEN height —
 * sizing them to the shrunk bar would let a toast slide under the nav the moment it
 * re-expands.
 */
const BOTTOM_NAV_COLLAPSED_MIN_HEIGHT = 46;
const BOTTOM_NAV_WALLET_DISC = 46;
const BOTTOM_NAV_WALLET_DISC_COLLAPSED = 38;

/**
 * True Liquid Glass, where the OS has it (owner-approved 2026-08-06: "both versions
 * — real glass for those that have it, current design for the rest").
 *
 * iOS 26 only; expo-glass-effect falls back to a plain View on Android and web,
 * which is why the frosted path below is not optional — it is what everyone else
 * actually sees, and the fallback would otherwise be an untinted transparent box.
 *
 * Resolved once at module scope: the OS cannot gain Liquid Glass mid-session, and
 * calling it per render would be a native bridge hop on every collapse frame.
 */
const usesLiquidGlass = isLiquidGlassAvailable();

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
  const { width: windowWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const collapse = useBottomNavCollapseProgress(reducedMotion);
  /**
   * Natural label height, measured once. It cannot be a constant: Thai labels wrap
   * to two lines by design (#1148), so the box is 12pt or 24pt depending on locale,
   * and a hardcoded value would clip Thai in the OPEN state.
   *
   * Until it is known the labels keep `height: auto`, which is already correct —
   * the nav mounts open, and a number is only needed once the user scrolls.
   */
  const [labelBox, setLabelBox] = useState<number | null>(null);
  const onLabelLayout = (event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.height;
    setLabelBox((current) =>
      current === null && measured > 0 ? measured : current,
    );
  };
  /**
   * The shrunk bar also loses LENGTH, matching Instagram's minimised bar.
   *
   * Derived from the real width and the real visible tab count rather than being a
   * constant: featureFlags can hide tabs, and an inset tuned on a 430pt phone would
   * leave a 320pt one with unreachable targets. resolveCollapsedNavInset gives up
   * the shrink before it gives up reachability.
   */
  const visibleNavItems = filterHiddenBottomNavItems(webMobileBottomNavItems);
  const navAvailableWidth =
    Math.min(windowWidth, mobileShellLayout.bottomNavMaxWidth) -
    mobileShellLayout.bottomNavEdgeGap * 2;
  const navSideInset = collapse.interpolate({
    inputRange: [0, 1],
    outputRange: [
      0,
      resolveCollapsedNavInset({
        availableWidth: navAvailableWidth,
        itemCount: visibleNavItems.length,
      }),
    ],
  });
  const navMinHeight = collapse.interpolate({
    inputRange: [0, 1],
    outputRange: [
      mobileShellLayout.bottomNavMinHeight,
      BOTTOM_NAV_COLLAPSED_MIN_HEIGHT,
    ],
  });
  const labelOpacity = collapse.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0],
  });
  const labelHeight =
    labelBox === null
      ? undefined
      : collapse.interpolate({ inputRange: [0, 1], outputRange: [labelBox, 0] });
  const walletDiscSize = collapse.interpolate({
    inputRange: [0, 1],
    outputRange: [BOTTOM_NAV_WALLET_DISC, BOTTOM_NAV_WALLET_DISC_COLLAPSED],
  });
  // Holds the strip the pill gave up, so a scroll-and-tap cannot reach the offer
  // underneath it — the exact mis-tap Instagram users report on their own collapse.
  const deadZoneHeight = collapse.interpolate({
    inputRange: [0, 1],
    outputRange: [
      0,
      mobileShellLayout.bottomNavMinHeight - BOTTOM_NAV_COLLAPSED_MIN_HEIGHT,
    ],
  });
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

  /*
   * Owner call 2026-08-06 — the Profile tab had ONE state. ProfileAvatarImage
   * falls back to a bundled stock portrait whenever there is no photo, so a
   * signed-OUT visitor saw a stranger's face and read as signed in.
   *
   * `ready` gates the neutral placeholder: on web useAuthGuardSession resolves
   * synchronously from localStorage, but native defers to an async read, and
   * guessing either way flashes the wrong state on every launch.
   */
  const profileMode = !ready ? "pending" : isAuthed ? "signedIn" : "signedOut";
  const profileInitials = resolveProfileInitials(session);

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
        {/* Inert filler for the height the pill gave up. It must sit OUTSIDE the
            pill: once the pill is short, this is the only thing standing between a
            mid-scroll tap and the offer card underneath. */}
        <Animated.View style={[styles.bottomNavDeadZone, { height: deadZoneHeight }]} />
        <Animated.View
          style={[
            styles.bottomNav,
            {
              // Liquid Glass brings its own material. Keeping the 0.52 tint on top
              // of it would be the "glass sandwich" — two translucent layers
              // fighting, and the tint wins, so the real glass would be paid for
              // and then hidden. The rim goes too: the material draws its own edge.
              backgroundColor: usesLiquidGlass
                ? "transparent"
                : surfaces.bottomNavBackground,
              borderColor: usesLiquidGlass
                ? "transparent"
                : surfaces.bottomNavBorder,
              // Pulls the pill in from both sides while shrunk. The tabs are
              // flex:1 so they redistribute themselves inside the narrower bar.
              marginHorizontal: navSideInset,
              minHeight: navMinHeight,
            },
          ]}
        >
          {/* Frosted pill: the blur samples whatever scrolls beneath the nav, and
              the translucent bottomNavBackground above tints it back toward the
              brand surface so labels keep their contrast over bright artwork.
              the clip wrapper below holds the 26pt radius — without it the blur
              renders as a square behind the rounded pill.
              bottomNavMinHeight is now 62 (the approved design's bar height).
              getToastBottomClearance derives from that constant, so toasts
              follow automatically and the #1421 contract still holds. */}
          <View style={[StyleSheet.absoluteFill, styles.bottomNavBlurClip]}>
            {usesLiquidGlass ? (
              // iOS 26. "regular" rather than "clear": clear is for glass over a
              // controlled backdrop, and this pill floats over arbitrary brand
              // artwork where the labels still have to be readable.
              <GlassView
                glassEffectStyle="regular"
                style={StyleSheet.absoluteFill}
              />
            ) : Platform.OS === "web" ? (
              // Web: drive backdrop-filter directly. expo-blur's web build ties
              // its scrim alpha to `intensity` — the 18px blur the design calls
              // for drags a ~0.7 darkening with it, which alone is heavier than
              // the approved 0.52 tint and buries the blur it just produced.
              // A bare backdrop-filter gives the exact blur with no scrim, so
              // bottomNavBackground stays the single tint.
              <View style={[StyleSheet.absoluteFill, styles.bottomNavBlurWeb]} />
            ) : (
              <BlurView
                experimentalBlurMethod="dimezisBlurView"
                intensity={90}
                style={StyleSheet.absoluteFill}
                tint={resolved === "dark" ? "dark" : "light"}
              />
            )}
          </View>
          {visibleNavItems.map((item) => {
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
                ])}
              >
                <Animated.View
                  ref={emphasized ? walletFabRef : undefined}
                  style={[
                    styles.bottomNavIcon,
                    emphasized ? styles.bottomNavIconEmphasized : null,
                    emphasized && active
                      ? styles.bottomNavIconEmphasizedActive
                      : null,
                    // Only the Wallet disc resizes. The flat tabs keep their 21pt
                    // icons at full size while shrunk, so the bar stays legible
                    // rather than turning into a row of tiny glyphs.
                    emphasized
                      ? { height: walletDiscSize, width: walletDiscSize }
                      : null,
                  ]}
                >
                  {/* The fade sits HERE, not on the pressable: opacity applies
                      to the whole subtree and a child can never be more opaque
                      than its parent, so a dimmed container dragged the "Soon"
                      badge down with it. */}
                  <View style={comingSoon ? styles.bottomNavComingSoonIcon : null}>
                    <BottomNavIcon
                      active={active}
                      avatarUrl={
                        typeof session?.avatar_url === "string" &&
                        session.avatar_url.trim()
                          ? session.avatar_url.trim()
                          : null
                      }
                      emphasized={emphasized}
                      initials={profileInitials}
                      name={item.icon}
                      profileMode={profileMode}
                    />
                  </View>
                  {comingSoon ? <GoLinkSoonBadge /> : null}
                </Animated.View>
                {/* Once the labels are gone, colour is the ONLY thing left marking
                    the active tab — and it sits over a blurred photo. This dot is
                    the non-colour cue, fading in exactly as the label fades out.
                    Absolutely positioned so it needs none of the height the label
                    just surrendered. */}
                {showActivePill ? (
                  <Animated.View
                    style={[styles.bottomNavActiveDot, { opacity: collapse }]}
                  />
                ) : null}
                <Animated.View
                  onLayout={labelBox === null ? onLabelLayout : undefined}
                  style={[
                    styles.bottomNavLabelBox,
                    { opacity: labelOpacity },
                    labelHeight === undefined ? null : { height: labelHeight },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={[
                      styles.bottomNavLabel,
                      active ? styles.bottomNavTextActive : null,
                      comingSoon ? styles.bottomNavComingSoonLabel : null,
                    ]}
                  >
                    {label}
                  </Text>
                </Animated.View>
              </MotionPressable>
            );
          })}
        </Animated.View>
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
  initials,
  name,
  profileMode,
}: {
  active: boolean;
  avatarUrl?: string | null;
  emphasized: boolean;
  initials: string | null;
  name: string;
  profileMode: "pending" | "signedIn" | "signedOut";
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
    // Auth state not resolved yet — a neutral disc, so neither state is guessed.
    if (profileMode === "pending") {
      return <View style={styles.bottomNavProfilePending} />;
    }

    // Signed out: the generic outline, which is what ProfileIcon was already
    // imported for before #1409 replaced it with the always-on avatar.
    if (profileMode === "signedOut") {
      return (
        <ProfileIcon
          color={color}
          size={21}
          strokeWidth={typography.iconStrokeWidth}
        />
      );
    }

    // Signed in with a photo — #1409's rule, unchanged: the photo shows on EVERY
    // route, not just the Profile screen.
    if (avatarUrl) {
      return (
        <ProfileAvatarImage
          accessibilityLabel="Profile avatar"
          avatarUrl={avatarUrl}
          size={21}
          style={styles.bottomNavProfileAvatar}
        />
      );
    }

    // Signed in, no photo, but we know their name — initials in the brand circle.
    if (initials) {
      return (
        <View accessibilityLabel="Profile initials" style={styles.bottomNavProfileInitials}>
          <Text style={styles.bottomNavProfileInitialsText}>{initials}</Text>
        </View>
      );
    }

    // Signed in with neither a photo nor a username: resolveProfileInitials
    // returns null rather than initials cut from a masked phone or id. Fall back
    // to the bundled portrait — today's behaviour, and safe here because this
    // branch is already inside "signed in", so it cannot read as signed out.
    return (
      <ProfileAvatarImage
        accessibilityLabel="Profile avatar"
        avatarUrl={null}
        size={21}
        style={styles.bottomNavProfileAvatar}
      />
    );
  }

  return (
    <Icon
      color={color}
      size={emphasized ? 20 : 21}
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
      borderRadius: 26,
      borderWidth: 1,
      boxShadow: shadows.bottomNavCss,
      flexDirection: "row",
      justifyContent: "space-between",
      // Single source of truth: the toast measures this to clear the nav
      // (getToastBottomClearance). Two copies of 86 would drift apart.
      minHeight: mobileShellLayout.bottomNavMinHeight,
      paddingHorizontal: 6,
    },
    // The blur is clipped by its OWN wrapper, not by the nav. Putting
    // overflow:"hidden" on bottomNav would clip the emphasized Wallet item,
    // which deliberately overhangs the pill by 32pt (bottomNavItemEmphasized).
    bottomNavBlurClip: {
      borderRadius: 26,
      overflow: "hidden",
      // Style, not the deprecated prop — web-style-deprecation-parity guards this.
      pointerEvents: "none",
    },
    // Web-only frost. The two values come straight from the approved design;
    // native gets the same blur through BlurView's platform material instead.
    bottomNavBlurWeb: {
      backdropFilter: "blur(18px) saturate(150%)",
      WebkitBackdropFilter: "blur(18px) saturate(150%)",
    } as ViewStyle,
    bottomNavItem: {
      alignItems: "center",
      // No radius on the tab itself. It only existed to round the filled active
      // pill, and the approved design marks the active tab with colour alone —
      // a leftover 24pt corner still showed on press and focus.
      flex: 1,
      gap: 2,
      justifyContent: "center",
      paddingHorizontal: 2,
      paddingVertical: 6,
    },
    // The approved design marks the active tab with colour alone — no filled
    // pill behind it. A wash would fight the frosted panel it sits on.
    bottomNavItemActive: {},
    bottomNavItemEmphasized: {
      marginTop: -26,
    },
    bottomNavIcon: {
      alignItems: "center",
      height: 21,
      justifyContent: "center",
      minWidth: 21,
    },
    // Emphasize ≠ selected: neutral ring while inactive so the FAB never looks "on".
    bottomNavIconEmphasized: {
      backgroundColor: colors.primary,
      // Dark: a near-black rim so the disc punches a hole in the frosted panel
      // rather than sitting on it as a light ring.
      // Light: that same rim read as a hard black outline on the white bar, so
      // the ring borrows the green the selected tab label already uses.
      borderColor: pickThemed(colors, colors.primaryDark, "rgba(15,17,16,0.9)"),
      borderRadius: radii.chip,
      borderWidth: 3,
      boxShadow: "0 6px 16px rgba(0, 204, 153, 0.4)",
      height: 46,
      width: 46,
    },
    // Emphasize is not selection: the approved design draws one Wallet disc and
    // never grows it, so selected and unselected share the same geometry.
    bottomNavIconEmphasizedActive: {},
    // Auth not yet resolved: a neutral disc that matches neither final state.
    bottomNavProfilePending: {
      backgroundColor: colors.borderStrong,
      borderRadius: radii.chip,
      height: 21,
      width: 21,
    },
    bottomNavProfileInitials: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderColor: colors.primaryDark,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 21,
      justifyContent: "center",
      width: 21,
    },
    bottomNavProfileInitialsText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 9,
      fontWeight: "700",
      lineHeight: 11,
      textAlign: "center",
    },
    bottomNavComingSoonIcon: {
      opacity: GOLINK_COMING_SOON_OPACITY,
    },
    bottomNavComingSoonLabel: {
      opacity: GOLINK_COMING_SOON_OPACITY,
    },
    bottomNavProfileAvatar: {
      // Circular crop is owned by ProfileAvatarImage — no borderRadius here.
      height: 21,
      width: 21,
    },
    // Wraps the label so its height can collapse to zero. The Text itself cannot
    // own that: clipping a Text to 0 leaves the glyphs painted outside the box on
    // web, and the pill only shrinks if this space is actually surrendered.
    bottomNavLabelBox: {
      overflow: "hidden",
      width: "100%",
    },
    // Non-colour marker for the shrunk state, where the label is gone. 3pt is
    // deliberately small: at rest the labels already say where you are, so this
    // must not read as a second selection style in the open state.
    bottomNavActiveDot: {
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
      bottom: 3,
      height: 3,
      position: "absolute",
      width: 3,
    },
    // Absorbs taps in the strip the shrunk pill no longer covers.
    bottomNavDeadZone: {
      width: "100%",
    },
    bottomNavLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 9,
      fontWeight: "600",
      // Thai labels (e.g. กระเป๋าเงิน) wrap to two lines instead of clipping (#1148).
      lineHeight: 12,
      textAlign: "center",
      width: "100%",
    },
    bottomNavTextActive: {
      color: colors.primaryDark,
      fontWeight: "600",
    },
  });
}
