import { iosTextWeight } from "@mobile/design/designMixType";
import { useLocalSearchParams, usePathname, useRouter } from "expo-router";
import {
  type ComponentType,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  Animated,
  type LayoutChangeEvent,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import Reanimated, {
  interpolate,
  useAnimatedStyle,
  type SharedValue,
} from "react-native-reanimated";
import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import {
  CircleUserRound as ProfileIcon,
  Heart as HeartIcon,
  Home as HomeIcon,
  Link2 as LinkIcon,
  Trophy as TrophyIcon,
  WalletCards as WalletIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";

import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import * as Haptics from "expo-haptics";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  NAV_COLLAPSED_MIN_TAP_TARGET,
  resolveCollapsedNavInset,
  useBottomNavCollapseProgress,
  WALLET_TAB_FLEX,
} from "@mobile/components/bottomNavScrollCollapse";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { isDesignMixOn } from "@mobile/design/designMix";
import { GuideDock } from "@mobile/design/guide/GuideDock";
import { WalletRevealOverlay } from "@mobile/components/WalletRevealOverlay";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { queueProtectedBottomNavWhileSessionHydrates } from "@mobile/auth/protectedBottomNavPress";
import {
  getBottomNavEdgeInsets,
  mobileShellLayout,
  webMobileBottomNavItems,
} from "@mobile/design/webDesignParity";
import {
  GOLINK_COMING_SOON_OPACITY,
  GoLinkSoonBadge,
} from "@mobile/components/goLinkNavTab";
import { useWalletReveal } from "@mobile/hooks/useWalletReveal";
import { haptics } from "@mobile/lib/haptics";
import { measureWalletFabOrigin } from "@mobile/lib/measureWalletFabOrigin";
import { normalizePathname } from "@mobile/auth/routeGuard";
import { resolveProfileInitials } from "@mobile/account/profileIdentity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import {
  bottomNavRouteIdFromHref,
  resolveBottomNavActiveRouteId,
  type BottomNavRouteId,
} from "@mobile/navigation/bottomNavActiveRoute";
import {
  resolveEffectiveMobileNavDensity,
  resolveMobileNavDensity,
} from "@gogocash/contracts";
import {
  resolveMarketGoLinkMode,
  useAppChrome,
} from "@mobile/navigation/appChrome";
import {
  applyGoLinkChrome,
  resolveBottomNavMarket,
  resolveMobileBottomNavItems,
} from "@mobile/navigation/bottomNavMarketItems";
import { useNavDensityPreference } from "@mobile/navigation/NavDensityProvider";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, typography } from "@mobile/theme/tokens";

/**
 * Shrunk-state geometry (owner-approved 2026-08-06). The open values stay where they
 * are: `mobileShellLayout.bottomNavMinHeight` (76) is read by
 * `getToastBottomClearance`, and toasts deliberately keep clearing the OPEN height —
 * sizing them to the shrunk bar would let a toast slide under the nav the moment it
 * re-expands.
 */
const BOTTOM_NAV_COLLAPSED_MIN_HEIGHT = 46;
/**
 * Wallet is a fully rounded mint FRAME inside the bar, not a raised disc
 * (owner-approved 2026-08-06, design D1 wide).
 *
 * The raised 46pt disc overhung the pill by 26pt, which put its "Wallet" title below
 * the other four titles — the owner's actual complaint. Wrapping the icon and the
 * title in one frame lands the title on the same line as its neighbours, and with
 * nothing overhanging, the bar shrinks as a single shape.
 *
 * Wider than tall on purpose: at full radius a near-square frame just reads as a
 * circle, which is what the disc already was.
 */
const BOTTOM_NAV_WALLET_FRAME_PAD_X = 6;
const BOTTOM_NAV_WALLET_FRAME_MARGIN_X = 2;

/**
 * Pill chrome. Named because the collapsed-width floor has to reserve it — the tabs
 * divide the bar MINUS these, and treating them as zero silently broke the 44pt
 * minimum on small phones.
 */
const BOTTOM_NAV_PILL_PAD_X = 6;
const BOTTOM_NAV_PILL_BORDER = 1;

/**
 * Local design mix (designMix.ts): the legacy dock as members' phones show it —
 * the 3 Sep production build (79c1250dd9), from before #2692 filled every
 * selected tab and #2735/#2750 equalised the tabs and enlarged the labels
 * (owner, 2026-10-07). Read on use; release builds never turn it on.
 */
function isPhoneDock(): boolean {
  return isDesignMixOn("phoneDock");
}

/**
 * Local design mix: dock words at the Thai bank apps' size in an even number,
 * 10 instead of 9 (owner, 2026-10-07). The icon-to-word gap closes (2 → 0) as
 * the line grows (12 → 14), so the icons stay put and the dock keeps its height.
 */
function isDockLabelsBank(): boolean {
  return isPhoneDock() && isDesignMixOn("dockLabelsBank");
}
const PHONE_DOCK_MIN_HEIGHT = 62;
/*
 * Wallet frame width, matched to the owner's phone (screenshot 2026-10-07: an
 * 80pt frame beside 68pt tabs on a 368pt bar, so 1.18x). The 3 Sep source said
 * flex 1.5 with 10pt padding, but on web that padding sits on top of the grow
 * share and the frame came out 1.7x; equal 2pt padding and grow 1.2 reproduce
 * the phone.
 */
const PHONE_DOCK_WALLET_FLEX = 1.2;
const PHONE_DOCK_TAB_PAD_X = 2;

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
  favorite: HeartIcon,
  golink: LinkIcon,
  home: HomeIcon,
  profile: ProfileIcon,
  quest: TrophyIcon,
  wallet: WalletIcon,
};

export function CustomerMobileBottomNav({
  activeRouteId: activeRouteIdOverride,
  bottomInset,
  onActiveTabPress,
  webScrollContainerChild = false,
}: {
  activeRouteId?: BottomNavRouteId;
  bottomInset: number;
  /** Re-select the route root that is already visible (scroll-to-top / refresh). */
  onActiveTabPress?: (routeId: BottomNavRouteId) => void;
  /** When set, GoGoLink opens as a sheet overlay instead of navigating to `/golink`. */
  /**
   * Mobile web only: render this nav inside the page ScrollView and keep it
   * visually fixed. Wheel/touch gestures then bubble to the actual scroller
   * instead of being trapped by a sibling overlay.
   */
  webScrollContainerChild?: boolean;
}) {
  const tc = useCopy();
  const { region } = useRegion();
  const router = useRouter();
  const pathname = usePathname();
  const { callbackUrl } = useLocalSearchParams<{
    callbackUrl?: string | string[];
  }>();
  const session = useMobileSessionSnapshot();
  const { isAuthed, ready } = useAuthGuardSession();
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
  const navMarket = resolveBottomNavMarket(
    typeof session?.market === "string" ? session.market : undefined,
    region,
  );
  const chrome = useAppChrome(navMarket);
  const { override: densityOverride } = useNavDensityPreference();
  const goLinkMode = resolveMarketGoLinkMode(
    chrome,
    process.env.EXPO_PUBLIC_ENABLE_GOLINK === "0",
  );
  const density = resolveEffectiveMobileNavDensity(
    resolveMobileNavDensity(chrome.mobile?.density),
    densityOverride,
  );
  const visibleNavItems = applyGoLinkChrome(
    resolveMobileBottomNavItems(webMobileBottomNavItems, {
      ...chrome,
      mobile: { density },
    }),
    goLinkMode,
  );
  const phoneDock = isPhoneDock();
  // Local design mix: how much shorter the phone dock is than the standard bar (0 otherwise).
  const dockHeightTrim = phoneDock ? mobileShellLayout.bottomNavMinHeight - PHONE_DOCK_MIN_HEIGHT : 0;
  const dockMinHeight = mobileShellLayout.bottomNavMinHeight - dockHeightTrim;
  const navAvailableWidth =
    Math.min(windowWidth, mobileShellLayout.bottomNavMaxWidth) -
    mobileShellLayout.bottomNavEdgeGap * 2;
  const collapsedInset = resolveCollapsedNavInset({
    availableWidth: navAvailableWidth,
    // Chrome the tabs never get to share. Derived, not a literal: the pill's
    // border and padding plus the Wallet frame's margins. Omitting it measured
    // 38.2pt per neighbour on a 320pt phone while the sums claimed 44.
    chromeWidth:
      BOTTOM_NAV_PILL_BORDER * 2 +
      BOTTOM_NAV_PILL_PAD_X * 2 +
      // The phone dock's plain tabs carry no margins; only the Wallet frame does.
      BOTTOM_NAV_WALLET_FRAME_MARGIN_X * (phoneDock ? 1 : visibleNavItems.length) * 2,
    // Flex UNITS, not a tab count: tab widths are equalized at flex: 1.
    flexUnits:
      visibleNavItems.length - 1 + (phoneDock ? PHONE_DOCK_WALLET_FLEX : WALLET_TAB_FLEX),
  });
  /*
   * Every collapse-driven style is a Reanimated worklet, so the 220ms shrink
   * renders on the UI thread — the Android stutter was these exact properties
   * tweening on a JS thread that list mounts owned mid-scroll. Non-shared
   * inputs (widths, heights) are dependencies: the worklet captures them at
   * build time, so a rotation or tab-count change must rebuild it.
   */
  const shellCollapseStyle = useAnimatedStyle(
    () => ({
      marginHorizontal: interpolate(collapse.value, [0, 1], [0, collapsedInset]),
      minHeight: interpolate(
        collapse.value,
        [0, 1],
        [dockMinHeight, BOTTOM_NAV_COLLAPSED_MIN_HEIGHT],
      ),
    }),
    [collapsedInset, dockMinHeight],
  );
  // Holds the strip the pill gave up, so a scroll-and-tap cannot reach the offer
  // underneath it — the exact mis-tap Instagram users report on their own collapse.
  const deadZoneStyle = useAnimatedStyle(
    () => ({
      height: interpolate(
        collapse.value,
        [0, 1],
        [0, mobileShellLayout.bottomNavMinHeight - BOTTOM_NAV_COLLAPSED_MIN_HEIGHT - dockHeightTrim],
      ),
    }),
    [dockHeightTrim],
  );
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
    bottomNav4: chrome.bottom_nav_4,
    callbackUrl,
    pathname,
  });

  function handleBottomNavPress(href: string) {
    // checklist.design mobile tab bar: a selection haptic on every tab press.
    // Fire-and-forget — navigation must never wait on the haptics engine —
    // and native-only, since expo-haptics has no web implementation.
    if (Platform.OS !== "web") {
      void Haptics.selectionAsync();
    }
    const protectedTarget = queueProtectedBottomNavWhileSessionHydrates(href, {
      isAuthed,
      ready,
    });
    const isExactRouteReselect = normalizePathname(pathname) === href;
    const canUseProtectedRoute =
      !protectedTarget || (ready && isAuthed && protectedTarget === href);
    if (isExactRouteReselect && canUseProtectedRoute && onActiveTabPress) {
      onActiveTabPress(bottomNavRouteIdFromHref(href));
      return;
    }

    // The auth screen renders this nav, and a login redirect keeps the tab you
    // are signing in for marked selected — so re-tapping it is expected. A
    // push() never dedupes, so without this the stack would grow one identical
    // /login per tap. `protectedTarget !== href` isolates the resolved login
    // redirect from the hydrating case, where the target is still the tab.
    const isRedirectingToLogin =
      Boolean(protectedTarget) && protectedTarget !== href;
    if (isRedirectingToLogin && normalizePathname(pathname) === "/login") {
      // Switching which tab you are signing in for is a real intent, so it
      // still navigates — replace, not push, so the depth stays at one login.
      if (bottomNavRouteIdFromHref(href) !== activeRouteId) {
        router.replace(protectedTarget as never);
      }
      return;
    }

    if (href === "/wallet") {
      // The reveal must never bypass the auth guard: an unauthed tap has to
      // land wherever the guard actually sends it (login), not on a wallet
      // reveal it's about to be redirected away from. A not-ready (hydrating)
      // session resolves to "/wallet" here too (queued), so it falls through
      // to the reveal below exactly like the authed case.
      if (protectedTarget && protectedTarget !== "/wallet") {
        router.push(protectedTarget as never);
        return;
      }

      // Fire-and-forget: selection feedback confirms the destination change and
      // never delays the reveal or navigation.
      if (ready && isAuthed && activeRouteId !== "wallet") {
        void haptics.selection();
      }

      // Cancel any measurement still in flight from a previous tap before
      // starting a new one, so a stale callback can't fire the wrong reveal.
      walletMeasureCancelRef.current?.();
      walletMeasureCancelRef.current = measureWalletFabOrigin(
        walletFabRef.current,
        (origin) => {
          walletMeasureCancelRef.current = null;
          walletReveal.start(origin, () =>
            router.navigate("/wallet" as never),
          );
        },
      );
      return;
    }

    const routeChanged = bottomNavRouteIdFromHref(href) !== activeRouteId;
    if (protectedTarget) {
      if (ready && isAuthed && protectedTarget === href && routeChanged) {
        void haptics.selection();
      }
      /*
       * `protectedTarget === href` is the tab the user asked for, so it dedupes
       * like any other tab. Anything else is the resolved /login redirect — a
       * genuine forward move that must stack, so it stays a push.
       */
      if (protectedTarget === href) {
        router.navigate(protectedTarget as never);
      } else {
        router.push(protectedTarget as never);
      }
      return;
    }

    if (routeChanged) {
      void haptics.selection();
    }
    /*
     * navigate(), not push(): a dock tab is a destination you return to, not a
     * step forward. push() never dedupes, so Home -> Wallet -> Home used to
     * stack a second (tabs) entry on top of /wallet and slide in from the right
     * on the way *back* — the space only ever extended forward and nothing ever
     * felt like returning. navigate() pops to the existing entry instead.
     */
    router.navigate(href as never);
  }

  // Design guide (owner approved, 2026-10-08): the drawn glass bar, four tabs
  // (Home, Wallet, Quest, Profile). Same press handling as every bar.
  if (isDesignMixOn("guideDock")) {
    return (
      <GuideDock
        activeRouteId={activeRouteId}
        bottomInset={bottomInset}
        items={visibleNavItems.filter((item) => bottomNavRouteIdFromHref(item.href) !== "golink")}
        onPress={(item) => handleBottomNavPress(item.href)}
      />
    );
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
        <Reanimated.View style={[styles.bottomNavDeadZone, deadZoneStyle]} />
        <Reanimated.View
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
            },
            phoneDock ? { minHeight: dockMinHeight } : null,
            // Pulls the pill in from both sides while shrunk (the tabs are flex:1
            // and redistribute) and shortens it — on the UI thread.
            shellCollapseStyle,
          ]}
        >
          {/* Frosted pill: the blur samples whatever scrolls beneath the nav, and
              the translucent bottomNavBackground above tints it back toward the
              brand surface so labels keep their contrast over bright artwork.
              the clip wrapper below holds the 26pt radius — without it the blur
              renders as a square behind the rounded pill.
              bottomNavMinHeight is now 76 (the approved design's bar height).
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
              <View
                style={[StyleSheet.absoluteFill, styles.bottomNavBlurWeb]}
              />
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
            const emphasized = item.emphasized === true;
            const comingSoon =
              item.href === "/golink" && goLinkMode === "comingSoon";
            const label = tc(item.label);
            const webSelectedProps =
              Platform.OS === "web"
                ? ({ "aria-selected": active } as const)
                : null;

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
                  comingSoon ? undefined : () => handleBottomNavPress(item.href)
                }
                pressScale={motion.scale.subtlePress}
                style={StyleSheet.flatten([
                  styles.bottomNavItem,
                  phoneDock ? styles.bottomNavItemPhoneDock : null,
                  isDockLabelsBank() ? styles.bottomNavItemDockBank : null,
                  emphasized ? styles.bottomNavItemEmphasized : null,
                  phoneDock && emphasized
                    ? styles.bottomNavItemEmphasizedPhoneDock
                    : null,
                ])}
              >
                <BottomNavSelectionVisual
                  active={active}
                  avatarUrl={
                    typeof session?.avatar_url === "string" &&
                    session.avatar_url.trim()
                      ? session.avatar_url.trim()
                      : null
                  }
                  collapse={collapse}
                  comingSoon={comingSoon}
                  emphasized={emphasized}
                  initials={profileInitials}
                  label={label}
                  labelBox={labelBox}
                  name={item.icon}
                  onLabelLayout={onLabelLayout}
                  phoneDock={phoneDock}
                  profileMode={profileMode}
                  reducedMotion={reducedMotion}
                  routeId={routeId}
                  styles={styles}
                  walletFabRef={walletFabRef}
                />
              </MotionPressable>
            );
          })}
        </Reanimated.View>
      </View>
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

type BottomNavStyles = ReturnType<typeof createBottomNavStyles>;

function useBottomNavSelectionProgress(
  active: boolean,
  reducedMotion: boolean,
): Animated.Value {
  const progress = useRef(
    new Animated.Value(reducedMotion && active ? 1 : 0),
  ).current;
  const lastTarget = useRef<number | null>(null);

  useEffect(() => {
    const toValue = active ? 1 : 0;

    if (reducedMotion) {
      progress.stopAnimation();
      progress.setValue(toValue);
      lastTarget.current = toValue;
      return;
    }

    // Inactive tabs mount at their final state. The selected destination still
    // enters from zero so route-level remounts get the same polished settle as an
    // in-place active-route update.
    if (lastTarget.current === null && !active) {
      progress.setValue(0);
      lastTarget.current = 0;
      return;
    }

    if (lastTarget.current === toValue) {
      return;
    }

    const animation = Animated.timing(progress, {
      duration: motion.duration.bottomNavSelection,
      easing: motion.easing.out,
      toValue,
      useNativeDriver: motion.useNativeDriver,
    });
    lastTarget.current = toValue;
    animation.start();

    return () => {
      animation.stop();
    };
  }, [active, progress, reducedMotion]);

  return progress;
}

function BottomNavSelectionVisual({
  active,
  avatarUrl,
  collapse,
  comingSoon,
  emphasized,
  initials,
  label,
  labelBox,
  name,
  onLabelLayout,
  phoneDock,
  profileMode,
  reducedMotion,
  routeId,
  styles,
  walletFabRef,
}: {
  active: boolean;
  avatarUrl: string | null;
  collapse: SharedValue<number>;
  comingSoon: boolean;
  emphasized: boolean;
  initials: string | null;
  label: string;
  labelBox: number | null;
  name: string;
  onLabelLayout: (event: LayoutChangeEvent) => void;
  /** Local design mix: only Wallet is filled; other tabs show selection in colour. */
  phoneDock: boolean;
  profileMode: "pending" | "signedIn" | "signedOut";
  reducedMotion: boolean;
  routeId: BottomNavRouteId;
  styles: BottomNavStyles;
  walletFabRef: RefObject<View | null>;
}) {
  const selection = useBottomNavSelectionProgress(active, reducedMotion);
  const inactiveOpacity = selection.interpolate({
    extrapolate: "clamp",
    inputRange: [0, 1],
    outputRange: [1, 0],
  });
  const iconScale = selection.interpolate({
    extrapolate: "clamp",
    inputRange: [0, 1],
    outputRange: [motion.bottomNavSelection.inactiveIconScale, 1],
  });
  const iconTranslateY = selection.interpolate({
    extrapolate: "clamp",
    inputRange: [0, 1],
    outputRange: [motion.bottomNavSelection.inactiveIconOffsetY, 0],
  });
  const dotScale = selection.interpolate({
    extrapolate: "clamp",
    inputRange: [0, 1],
    outputRange: [motion.bottomNavSelection.inactiveDotScale, 1],
  });
  /*
   * Collapse-driven styles are UI-thread worklets; selection stays on RN
   * Animated above (opacity/transform ride its native driver already). The
   * label box keeps `height: auto` until measured — the nav mounts open, and a
   * number is only needed once the user scrolls.
   */
  const labelBoxStyle = useAnimatedStyle(() => {
    const style: { opacity: number; height?: number } = {
      opacity: interpolate(collapse.value, [0, 1], [1, 0]),
    };
    if (labelBox !== null) {
      style.height = interpolate(collapse.value, [0, 1], [labelBox, 0]);
    }
    return style;
  }, [labelBox]);
  const dotVisibilityStyle = useAnimatedStyle(() => ({
    opacity: collapse.value,
  }), []);
  const crossfadeIcon = name !== "profile" || profileMode === "signedOut";
  // The phone dock fills Wallet alone; every other tab marks selection in colour.
  const filled = !phoneDock || emphasized;
  const iconProps = {
    avatarUrl,
    initials,
    name,
    phoneDock,
    profileMode,
    selectionInColour: !filled,
  } as const;

  return (
    <>
      {/* Selection fill for EVERY tab (owner call, 2026-09-13 — see the note on
          bottomNavItem). Persistent layer, opacity = selection, so the fade stays
          on the compositor exactly as Wallet's always did. */}
      {filled ? (
        <Animated.View
          style={[styles.bottomNavItemEmphasizedActive, { opacity: selection }]}
          testID={`bottom-nav-active-rim-${routeId}`}
        />
      ) : null}
      <Animated.View
        ref={emphasized ? walletFabRef : undefined}
        style={[
          styles.bottomNavIcon,
          { transform: [{ translateY: iconTranslateY }, { scale: iconScale }] },
        ]}
      >
        {!crossfadeIcon ? (
          <View style={comingSoon ? styles.bottomNavComingSoonIcon : null}>
            <BottomNavIcon active={active} {...iconProps} />
          </View>
        ) : (
          <>
            <Animated.View
              style={{ opacity: inactiveOpacity }}
              testID={`bottom-nav-icon-${routeId}-inactive`}
            >
              <View style={comingSoon ? styles.bottomNavComingSoonIcon : null}>
                <BottomNavIcon active={false} {...iconProps} />
              </View>
            </Animated.View>
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                styles.bottomNavIconLayerActive,
                { opacity: selection },
              ]}
              testID={`bottom-nav-icon-${routeId}-active`}
            >
              <View style={comingSoon ? styles.bottomNavComingSoonIcon : null}>
                <BottomNavIcon active {...iconProps} />
              </View>
            </Animated.View>
          </>
        )}
        {comingSoon ? <GoLinkSoonBadge /> : null}
      </Animated.View>
      {/* The dot is rendered for every item so deselection can fade out rather
          than disappearing for a frame. Collapse still owns whether dots are
          visible at all; selection only owns which one is visible. */}
      <Reanimated.View
        style={[styles.bottomNavActiveDot, dotVisibilityStyle]}
        testID={`bottom-nav-active-dot-${routeId}`}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            styles.bottomNavActiveDotFill,
            filled ? styles.bottomNavActiveDotEmphasized : null,
            { opacity: selection, transform: [{ scale: dotScale }] },
          ]}
        />
      </Reanimated.View>
      <Reanimated.View
        onLayout={labelBox === null ? onLabelLayout : undefined}
        style={[styles.bottomNavLabelBox, labelBoxStyle]}
      >
        <Animated.View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ opacity: inactiveOpacity }}
          testID={`bottom-nav-label-${routeId}-inactive`}
        >
          <Text
            numberOfLines={2}
            textRole="tabBar"
            style={[
              styles.bottomNavLabel,
              phoneDock ? styles.bottomNavLabelPhoneDock : null,
              phoneDock && isDockLabelsBank() ? styles.bottomNavLabelDockBank : null,
              comingSoon ? styles.bottomNavComingSoonLabel : null,
              // Local design mix: the iPhone tab bar's Medium, selected or not.
              phoneDock ? iosTextWeight("label") : null,
            ]}
          >
            {label}
          </Text>
        </Animated.View>
        <Animated.View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            StyleSheet.absoluteFill,
            styles.bottomNavLabelLayerActive,
            { opacity: selection },
          ]}
          testID={`bottom-nav-label-${routeId}-active`}
        >
          <Text
            numberOfLines={2}
            textRole="tabBar"
            style={[
              styles.bottomNavLabel,
              phoneDock ? styles.bottomNavLabelPhoneDock : null,
              phoneDock && isDockLabelsBank() ? styles.bottomNavLabelDockBank : null,
              styles.bottomNavTextActive,
              filled ? styles.bottomNavLabelEmphasized : null,
              comingSoon ? styles.bottomNavComingSoonLabel : null,
              phoneDock ? iosTextWeight("label") : null,
            ]}
          >
            {label}
          </Text>
        </Animated.View>
      </Reanimated.View>
    </>
  );
}

function BottomNavIcon({
  active,
  avatarUrl,
  initials,
  name,
  profileMode,
  phoneDock = false,
  selectionInColour = false,
}: {
  active: boolean;
  avatarUrl?: string | null;
  initials: string | null;
  name: string;
  profileMode: "pending" | "signedIn" | "signedOut";
  /** Local design mix: the phone dock's smaller profile initials. */
  phoneDock?: boolean;
  /** Local design mix: a selected tab with no fill behind it shows in brand colour. */
  selectionInColour?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createBottomNavStyles);
  const Icon = bottomNavIcons[name] ?? HomeIcon;
  const color = active ? colors.onPrimary : colors.muted;
  // Local design mix: a selected tab with no fill behind it shows in brand colour.
  const iconColor = active && selectionInColour ? colors.primaryDark : color;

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
          color={iconColor}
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
        <View
          accessibilityLabel="Profile initials"
          style={styles.bottomNavProfileInitials}
        >
          <Text
            textRole="tabBar"
            style={[
              styles.bottomNavProfileInitialsText,
              phoneDock ? styles.bottomNavProfileInitialsTextPhoneDock : null,
            ]}
          >
            {initials}
          </Text>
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
    <Icon color={iconColor} size={21} strokeWidth={typography.iconStrokeWidth} />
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
      borderWidth: BOTTOM_NAV_PILL_BORDER,
      boxShadow: shadows.bottomNavCss,
      flexDirection: "row",
      justifyContent: "space-between",
      // Single source of truth: the toast measures this to clear the nav
      // (getToastBottomClearance). Two copies of 86 would drift apart.
      minHeight: mobileShellLayout.bottomNavMinHeight,
      paddingHorizontal: BOTTOM_NAV_PILL_PAD_X,
    },
    // The blur is clipped by its OWN wrapper, not by the nav. Putting
    // overflow:"hidden" on bottomNav is still wrong, but no longer because of the
    // Wallet item — that stopped overhanging when it became an inline frame. The
    // remaining reason is the GoGoLink "Soon" badge, which sits at right:-12/top:-8
    // and would be clipped.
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
      borderRadius: radii.chip,
      /*
       * 2026-09-14, owner decision: all 5 tabs are equal width (flex: 1) with
       * consistent padding, margins, and active stadium pill so tabs are evenly
       * spaced and aligned on Home, Wallet, and every route.
       */
      flex: 1,
      gap: 2,
      justifyContent: "center",
      marginHorizontal: BOTTOM_NAV_WALLET_FRAME_MARGIN_X,
      /**
       * A floor, not a calculation. Every tab refuses to render below the minimum,
       * so no arithmetic error can produce an untappable tab.
       */
      minWidth: NAV_COLLAPSED_MIN_TAP_TARGET,
      overflow: "hidden",
      paddingHorizontal: BOTTOM_NAV_WALLET_FRAME_PAD_X,
      paddingVertical: 6,
    },
    // (2026-08) marked the active tab with colour alone — no filled pill — on the
    // grounds that a wash fights the frosted panel. Superseded 2026-09-13; see
    // the note on bottomNavItem above.
    /**
     * The Wallet frame slot. No `marginTop` — it does not overhang any more.
     *
     * Idle Wallet is not mint-filled: Profile and Wallet share the same hero, so a
     * permanent fill made Profile look like a selected Wallet. Mint lives on
     * `bottomNavItemEmphasizedActive` (opacity = selection).
     *
     * `flex: WALLET_TAB_FLEX` makes it wider than tall, which is what lets the full
     * radius read as a stadium instead of collapsing back into a circle. It also
     * takes width from the four neighbours, which is why the collapsed-width floor
     * counts flex units rather than tabs.
     *
     * `overflow: hidden` is what tightens the frame around the icon alone once the
     * label box has surrendered its height.
     */
    bottomNavItemEmphasized: {
      borderRadius: radii.chip,
      flex: WALLET_TAB_FLEX,
      marginHorizontal: BOTTOM_NAV_WALLET_FRAME_MARGIN_X,
      overflow: "hidden",
      paddingHorizontal: BOTTOM_NAV_WALLET_FRAME_PAD_X,
    },
    // Local design mix (isPhoneDock): the 3 Sep phone dock. Plain tabs sit flush
    // with no frame; Wallet is the wider frame (layered after bottomNavItemEmphasized).
    bottomNavItemPhoneDock: {
      borderRadius: 0,
      flexBasis: 0,
      marginHorizontal: 0,
      overflow: "visible",
      paddingHorizontal: PHONE_DOCK_TAB_PAD_X,
    },
    bottomNavItemEmphasizedPhoneDock: {
      flexBasis: 0,
      flexGrow: PHONE_DOCK_WALLET_FLEX,
      paddingHorizontal: PHONE_DOCK_TAB_PAD_X,
    },
    bottomNavLabelPhoneDock: {
      fontSize: 9,
      lineHeight: 12,
    },
    bottomNavItemDockBank: {
      gap: 0,
    },
    bottomNavLabelDockBank: {
      fontSize: 10,
      lineHeight: 14,
    },
    bottomNavProfileInitialsTextPhoneDock: {
      fontSize: 9,
      lineHeight: 11,
    },
    /**
     * Wallet mint fill + inner rim. Persistent child layer: expensive paint is
     * static; only opacity animates with selection so the transition stays on the
     * compositor.
     */
    bottomNavItemEmphasizedActive: {
      backgroundColor: colors.primary,
      bottom: 0,
      borderRadius: radii.chip,
      boxShadow:
        "inset 0 0 0 2px rgba(255, 255, 255, 0.9), inset 0 0 12px rgba(255, 255, 255, 0.28)",
      left: 0,
      pointerEvents: "none",
      position: "absolute",
      right: 0,
      top: 0,
    },
    bottomNavIcon: {
      alignItems: "center",
      height: 21,
      justifyContent: "center",
      minWidth: 21,
    },
    bottomNavIconLayerActive: {
      alignItems: "center",
      justifyContent: "center",
      pointerEvents: "none",
    },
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
      fontSize: 13,
      fontWeight: "700",
      lineHeight: 18,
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
    bottomNavLabelLayerActive: {
      pointerEvents: "none",
    },
    // Non-colour marker for the shrunk state, where the label is gone. 3pt is
    // deliberately small: at rest the labels already say where you are, so this
    // must not read as a second selection style in the open state.
    bottomNavActiveDot: {
      bottom: 3,
      height: 3,
      position: "absolute",
      pointerEvents: "none",
      width: 3,
    },
    bottomNavActiveDotFill: {
      backgroundColor: colors.primaryDark,
      borderRadius: radii.chip,
    },
    // Absorbs taps in the strip the shrunk pill no longer covers.
    bottomNavDeadZone: {
      width: "100%",
    },
    /**
     * White, per the owner's explicit call on design D1 after being shown the
     * measurement: white on colors.primary is 2.08:1, under the 4.5:1 that 9px text
     * wants. Their decision, recorded here so it reads as a choice rather than an
     * oversight — the alternatives offered were a near-black title (9.15:1) or a
     * deeper green frame (5.12:1).
     */
    bottomNavLabelEmphasized: {
      color: colors.onPrimary,
    },
    // White rather than mint: the dot sits ON the mint frame here.
    bottomNavActiveDotEmphasized: {
      backgroundColor: colors.white,
    },
    bottomNavLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      // Thai labels (e.g. กระเป๋าเงิน) wrap to two lines instead of clipping (#1148).
      lineHeight: 18,
      textAlign: "center",
      width: "100%",
    },
    bottomNavTextActive: {
      color: colors.primaryDark,
      fontWeight: "600",
    },
  });
}
