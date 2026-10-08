import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { iosTextWeight } from "@mobile/design/designMixType";
import { resolveCustomerV2PrimaryItems } from "@mobile/navigation/customerShellVariant";
import { resolveCustomerV2NavigationAction } from "@mobile/navigation/customerV2Navigation";
import { useLocalSearchParams, usePathname, useRouter } from "expo-router";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Animated,
  type LayoutChangeEvent,
  Platform,
  type PressableStateCallbackType,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import Reanimated, {
  interpolate,
  makeMutable,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import {
  CircleUserRound as ProfileIcon,
  Heart as HeartIcon,
  Home as HomeIcon,
  Link2 as LinkIcon,
  MessageCircle as MessageIcon,
  ReceiptText as ActivityIcon,
  Trophy as TrophyIcon,
  WalletCards as WalletIcon,
  Tag as TicketIcon,
  type IconComponent,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { v2ChromeLabelLines, v2ChromeLabelMaxFontScale } from "@mobile/theme/v2Tokens";

import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { ActivityTabBadgeV2 } from "@mobile/components/v2/ActivityTabBadgeV2";
import {
  messageTabAccessibilityLabel,
  type ActivityTabUnread,
} from "@mobile/chat/activityTabUnread";
import {
  ActivityTabUnreadSource,
  lastReportedChatsAvailability,
} from "@mobile/chat/ActivityTabUnreadSource";
import type { ChatsAvailability } from "@mobile/screens/v2/activity/messages/activityMessagesModel";
import { isChatHubEnabled } from "@mobile/config/featureFlags";
import { LinearGradientFill } from "@mobile/components/GradientFill";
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
  type MobileBottomNavItem,
} from "@mobile/navigation/bottomNavMarketItems";
import { useNavDensityPreference } from "@mobile/navigation/NavDensityProvider";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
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

const bottomNavIcons: Record<string, IconComponent> = {
  // v2 only (Gojek pattern): a speech bubble for Message, and a receipt for
  // Activity (Message's name when the market has no Messages), which lists
  // transactions, not a wallet.
  activity: ActivityIcon,
  coupons: TicketIcon,
  favorite: HeartIcon,
  golink: LinkIcon,
  home: HomeIcon,
  message: MessageIcon,
  profile: ProfileIcon,
  quest: TrophyIcon,
  wallet: WalletIcon,
};

/** Horizontal padding of the v2 bar; the sliding marker's track sits inside it. */
const V2_BAR_PAD_X = 8;
/** Depth of the brand glow under the v2 marker (Gojek measures ~16dp on a 65dp bar). */
const V2_INDICATOR_GLOW_HEIGHT = 24;
/** Primary at this alpha is the glow's top stop; it fades to fully transparent. */
const V2_INDICATOR_GLOW_ALPHA = 0.12;

/*
 * v2 sliding marker (Gojek pattern): ONE indicator per bar travels between
 * cells on `motion.spring.indicator`, on the UI thread.
 *
 * Its position lives in module scope, in CELL units, because a menu switch
 * usually changes which dock instance is on screen: Home (and Profile, opened
 * from Home's avatar) share the hosted dock, but the Message module (/wallet,
 * and /coupons on its Promos tab) and sign-in are stack screens that mount
 * their own. A per-instance value would restart the slide from the old cell
 * the moment the new screen paints — a visible jump back. One shared value
 * lets the incoming dock pick the spring up mid-flight; cell units let docks
 * of different widths share it.
 *
 * Only the most recently mounted dock that is still mounted — the one on top
 * of the navigation stack — writes, so a covered dock re-rendering on a
 * pathname change can never fight the visible one. `target` is the last
 * commanded cell: -1 means no tab is selected (shop detail, search), null
 * means nothing has been commanded yet this session.
 */
type V2IndicatorDock = { readonly resync: () => void };

type V2IndicatorState = {
  docks: V2IndicatorDock[];
  readonly position: SharedValue<number>;
  /** Bumped on every new target, so a deferred resync can tell it is stale. */
  revision: number;
  target: number | null;
  readonly visibility: SharedValue<number>;
};

let v2Indicator: V2IndicatorState | null = null;

function getV2Indicator(): V2IndicatorState {
  if (!v2Indicator) {
    v2Indicator = {
      docks: [],
      position: makeMutable(0),
      revision: 0,
      target: null,
      visibility: makeMutable(0),
    };
  }
  return v2Indicator;
}

function isTopV2Dock(dock: V2IndicatorDock | null): boolean {
  const { docks } = getV2Indicator();
  return dock !== null && docks[docks.length - 1] === dock;
}

function moveV2Indicator(
  index: number,
  { reducedMotion, snap = false }: { reducedMotion: boolean; snap?: boolean },
) {
  const indicator = getV2Indicator();
  if (indicator.target === index) {
    return;
  }
  const wasHidden = indicator.target === null || indicator.target < 0;
  const instant = snap || reducedMotion;
  indicator.target = index;
  indicator.revision += 1;
  if (index < 0) {
    indicator.visibility.value = instant
      ? 0
      : withTiming(0, timingConfig(motion.duration.micro, "out"));
    return;
  }
  // Assigning a new animation replaces the running one, so a rapid second
  // switch re-aims the spring from wherever the marker is, keeping its
  // velocity. Arriving from "no tab" lands in place and fades in instead of
  // sweeping across cells the user never left.
  indicator.position.value =
    instant || wasHidden
      ? index
      : withSpring(index, springConfig("indicator"));
  indicator.visibility.value =
    instant || !wasHidden
      ? 1
      : withTiming(1, timingConfig(motion.duration.micro, "out"));
}

/**
 * Registers this dock with the shared marker and keeps the marker on its
 * selected cell while it is the visible dock. Writes only shared values — no
 * React state — so a menu switch adds no JS-thread render work.
 */
function useV2IndicatorAuthority(
  activeIndex: number,
  reducedMotion: boolean,
  routeKey: string,
) {
  const latest = useRef({ activeIndex, reducedMotion });
  const dockRef = useRef<V2IndicatorDock | null>(null);
  const snapNext = useRef(false);

  useEffect(() => {
    const indicator = getV2Indicator();
    const dock: V2IndicatorDock = {
      resync: () =>
        moveV2Indicator(latest.current.activeIndex, {
          reducedMotion: latest.current.reducedMotion,
        }),
    };
    // The first dock on screen (cold start) lands in place: launch is not a
    // tab switch, so nothing slides.
    snapNext.current = indicator.docks.length === 0;
    indicator.docks.push(dock);
    dockRef.current = dock;
    return () => {
      const wasTop = isTopV2Dock(dock);
      indicator.docks = indicator.docks.filter((entry) => entry !== dock);
      dockRef.current = null;
      if (wasTop) {
        // The dock underneath is visible again (back, pop, dismissTo). Let
        // the rest of this navigation's renders land, then re-aim at the cell
        // it actually shows — unless something (a tab press, the revealed
        // dock's own route change) has already aimed the marker since.
        const revision = indicator.revision;
        requestAnimationFrame(() => {
          const current = getV2Indicator();
          if (current.revision !== revision) {
            return;
          }
          current.docks[current.docks.length - 1]?.resync();
        });
      }
    };
  }, []);

  useEffect(() => {
    latest.current = { activeIndex, reducedMotion };
    if (!isTopV2Dock(dockRef.current)) {
      return;
    }
    moveV2Indicator(activeIndex, { reducedMotion, snap: snapNext.current });
    snapNext.current = false;
    // `routeKey`: re-aim after every navigation, not only when the selected
    // index changes. A tab press moves the marker before the route settles; if
    // the destination resolves to the tab that was already selected, the index
    // never changes and the marker would stay on the pressed cell.
  }, [activeIndex, reducedMotion, routeKey]);
}

/** `#RRGGBB` / `#RGB` at `alpha`, so the glow stays the theme's own primary. */
function withAlpha(hex: string, alpha: number): string {
  const raw = hex.replace("#", "");
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((digit) => digit + digit)
          .join("")
      : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return hex;
  }
  const value = Number.parseInt(full, 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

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
  const shellVariant = useCustomerShellVariant();
  /*
   * v2 Message tab (in-app support chat plan §10.1). The source mounts only in
   * the v2 shell with EXPO_PUBLIC_ENABLE_CHAT_HUB at "1"; it reports the
   * server's unread total for the badge, and whether Messages exists at all
   * (the same availability the module reads), which names the tab Message or
   * Activity. Without the source there is no badge and the tab is Activity.
   */
  const activityBadgeEnabled = shellVariant === "v2" && isChatHubEnabled();
  const [activityUnreadReport, setActivityUnreadReport] =
    useState<ActivityTabUnread | null>(null);
  const activityUnread = activityBadgeEnabled ? activityUnreadReport : null;
  const [chatsReport, setChatsReport] = useState<ChatsAvailability>(
    lastReportedChatsAvailability,
  );
  const chats: ChatsAvailability = activityBadgeEnabled ? chatsReport : "hidden";
  const visibleNavItems =
    shellVariant === "v2"
      ? resolveCustomerV2PrimaryItems({ messages: chats !== "hidden" })
      : applyGoLinkChrome(
          resolveMobileBottomNavItems(webMobileBottomNavItems, {
            ...chrome,
            mobile: { density },
          }),
          goLinkMode,
        );
  const phoneDock = shellVariant === "legacy" && isPhoneDock();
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
      marginHorizontal: interpolate(
        collapse.value,
        [0, 1],
        [0, collapsedInset],
      ),
      minHeight: interpolate(
        collapse.value,
        [0, 1],
        [dockMinHeight, BOTTOM_NAV_COLLAPSED_MIN_HEIGHT],
      ),
    }),
    Platform.OS === "web" ? [collapsedInset, dockMinHeight] : undefined,
  );
  // Holds the strip the pill gave up, so a scroll-and-tap cannot reach the offer
  // underneath it — the exact mis-tap Instagram users report on their own collapse.
  const deadZoneStyle = useAnimatedStyle(
    () => ({
      height: interpolate(
        collapse.value,
        [0, 1],
        [
          0,
          mobileShellLayout.bottomNavMinHeight -
            BOTTOM_NAV_COLLAPSED_MIN_HEIGHT -
            dockHeightTrim,
        ],
      ),
    }),
    Platform.OS === "web" ? [dockHeightTrim] : undefined,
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
    shellVariant,
    callbackUrl,
    pathname,
  });
  const v2ActiveIndex =
    shellVariant === "v2"
      ? visibleNavItems.findIndex(
          (item) => bottomNavRouteIdFromHref(item.href) === activeRouteId,
        )
      : -1;

  function handleBottomNavPress(item: MobileBottomNavItem) {
    // `href` is the tab's identity (selection, re-tap); `landing` is where the
    // press goes, auth guard included (v2 Message opens on its Messages tab).
    // Legacy items have no landingHref, so for them the two are the same.
    const href = item.href;
    const landing = item.landingHref ?? href;
    // checklist.design mobile tab bar: a selection haptic on every tab press.
    // Fire-and-forget — navigation must never wait on the haptics engine —
    // and native-only, since expo-haptics has no web implementation.
    if (Platform.OS !== "web") {
      void Haptics.selectionAsync();
    }
    if (shellVariant === "v2" && bottomNavRouteIdFromHref(href) !== activeRouteId) {
      // Same frame as the navigate call below: the marker starts travelling on
      // the UI thread now, so the tap is answered even if the destination
      // takes a while to paint. The route change then finds it already aimed.
      const pressedIndex = visibleNavItems.findIndex(
        (candidate) => candidate.href === href,
      );
      if (pressedIndex >= 0) {
        moveV2Indicator(pressedIndex, { reducedMotion });
      }
    }
    const protectedTarget = queueProtectedBottomNavWhileSessionHydrates(landing, {
      isAuthed,
      ready,
    });
    const isExactRouteReselect = normalizePathname(pathname) === href;
    const canUseProtectedRoute =
      !protectedTarget || (ready && isAuthed && protectedTarget === landing);
    if (isExactRouteReselect && canUseProtectedRoute && onActiveTabPress) {
      onActiveTabPress(bottomNavRouteIdFromHref(href));
      return;
    }

    // The auth screen renders this nav, and a login redirect keeps the tab you
    // are signing in for marked selected — so re-tapping it is expected. A
    // push() never dedupes, so without this the stack would grow one identical
    // /login per tap. `protectedTarget !== landing` isolates the resolved
    // login redirect from the hydrating case, where the target is still the tab.
    const isRedirectingToLogin =
      Boolean(protectedTarget) && protectedTarget !== landing;
    if (isRedirectingToLogin && normalizePathname(pathname) === "/login") {
      // Switching which tab you are signing in for is a real intent, so it
      // still navigates — replace, not push, so the depth stays at one login.
      if (bottomNavRouteIdFromHref(href) !== activeRouteId) {
        router.replace(protectedTarget as never);
      }
      return;
    }

    if (shellVariant === "v2") {
      const destination = protectedTarget ?? landing;
      const action = resolveCustomerV2NavigationAction(pathname, destination);
      router[action](destination as never);
      return;
    }

    if (href === "/wallet" && shellVariant === "legacy") {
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
          walletReveal.start(origin, () => router.navigate("/wallet" as never));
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
     * Legacy keeps its existing navigator behavior. V2 above explicitly pops
     * to the tab host or replaces a menu screen: this router version does not
     * pop an existing stack entry for a plain navigate() call.
     */
    router.navigate(href as never);
  }

  // Design guide (owner approved, 2026-10-08): the drawn glass bar, four tabs
  // (Home, Wallet, Quest, Profile). Same press handling as every bar.
  if (shellVariant === "legacy" && isDesignMixOn("guideDock")) {
    return (
      <GuideDock
        activeRouteId={activeRouteId}
        bottomInset={bottomInset}
        items={visibleNavItems.filter((item) => bottomNavRouteIdFromHref(item.href) !== "golink")}
        onPress={handleBottomNavPress}
      />
    );
  }

  return (
    <>
      {activityBadgeEnabled ? (
        <ActivityTabUnreadSource
          onChange={setActivityUnreadReport}
          onChatsChange={setChatsReport}
        />
      ) : null}
      <View
        style={[
          styles.bottomNavWrap,
          shellVariant === "v2"
            ? [styles.bottomNavBarWrap, { paddingBottom: bottomInset }]
            : getBottomNavEdgeInsets(bottomInset),
          webScrollContainerChild ? webFixedBottomNavStyle : null,
        ]}
      >
        {/* Inert filler for the height the pill gave up. It must sit OUTSIDE the
            pill: once the pill is short, this is the only thing standing between a
            mid-scroll tap and the offer card underneath. */}
        {shellVariant === "legacy" ? (
          <Reanimated.View style={[styles.bottomNavDeadZone, deadZoneStyle]} />
        ) : null}
        <Reanimated.View
          testID={shellVariant === "v2" ? "customer-bottom-nav-bar" : undefined}
          style={[
            shellVariant === "v2" ? styles.bottomNavBar : styles.bottomNav,
            {
              // Liquid Glass brings its own material. Keeping the 0.52 tint on top
              // of it would be the "glass sandwich" — two translucent layers
              // fighting, and the tint wins, so the real glass would be paid for
              // and then hidden. The rim goes too: the material draws its own edge.
              backgroundColor:
                shellVariant === "v2"
                  ? colors.card
                  : usesLiquidGlass
                    ? "transparent"
                    : surfaces.bottomNavBackground,
              borderColor:
                shellVariant === "v2"
                  ? colors.border
                  : usesLiquidGlass
                    ? "transparent"
                    : surfaces.bottomNavBorder,
            },
            phoneDock ? { minHeight: dockMinHeight } : null,
            // Pulls the pill in from both sides while shrunk (the tabs are flex:1
            // and redistribute) and shortens it — on the UI thread.
            shellVariant === "legacy" ? shellCollapseStyle : null,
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
          {shellVariant === "legacy" ? (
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
          ) : null}
          {shellVariant === "v2" ? (
            <BottomNavBarIndicator
              activeIndex={v2ActiveIndex}
              count={visibleNavItems.length}
              reducedMotion={reducedMotion}
              routeKey={normalizePathname(pathname)}
              styles={styles}
              windowWidth={windowWidth}
            />
          ) : null}
          {visibleNavItems.map((item) => {
            const routeId = bottomNavRouteIdFromHref(item.href);
            const active = routeId === activeRouteId;
            const emphasized = item.emphasized === true;
            const comingSoon =
              item.href === "/golink" && goLinkMode === "comingSoon";
            const label = tc(item.label);
            const unread = item.icon === "message" ? activityUnread : null;
            // The Message tab speaks its unread count ("Message, 3 unread
            // messages"); every other tab, and Message with nothing unread,
            // speaks the translated label as before.
            const spokenLabel = unread ? messageTabAccessibilityLabel(tc, unread) : label;
            const webSelectedProps =
              Platform.OS === "web"
                ? ({ "aria-selected": active } as const)
                : null;

            return (
              <MotionPressable
                accessibilityLabel={spokenLabel}
                accessibilityRole="button"
                accessibilityState={{
                  disabled: comingSoon || undefined,
                  selected: active,
                }}
                {...webSelectedProps}
                disabled={comingSoon}
                // By href, not label: v2 Message and its Activity name are one
                // tab, so a rename must not remount it and drop focus.
                key={item.href}
                onPress={
                  comingSoon ? undefined : () => handleBottomNavPress(item)
                }
                pressScale={
                  shellVariant === "v2" ? 1 : motion.scale.subtlePress
                }
                style={StyleSheet.flatten([
                  shellVariant === "v2"
                    ? styles.bottomNavBarItem
                    : styles.bottomNavItem,
                  phoneDock ? styles.bottomNavItemPhoneDock : null,
                  isDockLabelsBank() ? styles.bottomNavItemDockBank : null,
                  shellVariant === "legacy" && emphasized
                    ? styles.bottomNavItemEmphasized
                    : null,
                  phoneDock && emphasized
                    ? styles.bottomNavItemEmphasizedPhoneDock
                    : null,
                ])}
              >
                {shellVariant === "v2" ? (
                  // Render prop: the icon dips while the finger is down. The
                  // pressable itself stays still (pressScale 1) so the marker
                  // edge never wobbles.
                  ({ pressed }: PressableStateCallbackType) => (
                    <BottomNavBarVisual
                      active={active}
                      badge={
                        unread ? <ActivityTabBadgeV2 unread={unread} /> : null
                      }
                      avatarUrl={
                        typeof session?.avatar_url === "string"
                          ? session.avatar_url.trim() || null
                          : null
                      }
                      initials={profileInitials}
                      label={label}
                      name={item.icon}
                      pressed={pressed}
                      profileMode={profileMode}
                      reducedMotion={reducedMotion}
                      styles={styles}
                      walletFabRef={emphasized ? walletFabRef : undefined}
                    />
                  )
                ) : (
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
                )}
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

/**
 * The v2 bar's one marker: a 3dp primaryDark edge over a soft brand glow,
 * sliding between cells (see `moveV2Indicator`). Decorative — selection is
 * announced by each tab's `accessibilityState.selected`.
 */
function BottomNavBarIndicator({
  activeIndex,
  count,
  reducedMotion,
  routeKey,
  styles,
  windowWidth,
}: {
  activeIndex: number;
  count: number;
  reducedMotion: boolean;
  routeKey: string;
  styles: BottomNavStyles;
  windowWidth: number;
}) {
  const { colors } = useTheme();
  useV2IndicatorAuthority(activeIndex, reducedMotion, routeKey);
  const { position, visibility } = getV2Indicator();
  /*
   * The v2 bar spans its parent (maxWidth 100%), which is the window on every
   * phone route, so the estimate puts the first frame on the right cell; the
   * track's own layout corrects it wherever the parent is narrower.
   */
  const [trackWidth, setTrackWidth] = useState<number | null>(null);
  const width = trackWidth ?? Math.max(0, windowWidth - V2_BAR_PAD_X * 2);
  const cellWidth = count > 0 ? width / count : 0;
  const slideStyle = useAnimatedStyle(
    () => ({
      opacity: visibility.value,
      transform: [{ translateX: position.value * cellWidth }],
    }),
    Platform.OS === "web" ? [cellWidth] : undefined,
  );

  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event: LayoutChangeEvent) => {
        const measured = event.nativeEvent.layout.width;
        setTrackWidth((current) =>
          measured > 0 && measured !== current ? measured : current,
        );
      }}
      style={styles.bottomNavBarIndicatorTrack}
      testID="customer-bottom-nav-indicator"
    >
      <Reanimated.View
        style={[styles.bottomNavBarIndicatorCell, { width: cellWidth }, slideStyle]}
        testID="customer-bottom-nav-indicator-cell"
      >
        <LinearGradientFill
          direction="toBottom"
          stops={[
            ["0%", withAlpha(colors.primary, V2_INDICATOR_GLOW_ALPHA)],
            ["100%", withAlpha(colors.primary, 0)],
          ]}
        />
        <View style={styles.bottomNavBarIndicator} />
      </Reanimated.View>
    </View>
  );
}

/** V2 follows the supplied Gojek pattern: a top marker, soft wash and stable labels. */
function BottomNavBarVisual({
  active,
  avatarUrl,
  badge,
  initials,
  label,
  name,
  pressed,
  profileMode,
  reducedMotion,
  styles,
  walletFabRef,
}: BottomNavIconProps & {
  /** v2 Message unread badge, pinned to the glyph's top-right. */
  badge?: ReactNode;
  label: string;
  pressed: boolean;
  reducedMotion: boolean;
  styles: BottomNavStyles;
  walletFabRef?: RefObject<View | null>;
}) {
  const iconPulse = useRef(new Animated.Value(1)).current;
  const pressScale = useSharedValue(1);
  const wasPressed = useRef(false);

  useEffect(() => {
    // Touch-down dips the glyph over `micro`; release settles on spring.press
    // (critically damped — no bounce on a control). Reduce Motion: no dip.
    if (reducedMotion) {
      pressScale.value = 1;
    } else if (pressed) {
      pressScale.value = withTiming(
        motion.scale.tabIconPress,
        timingConfig(motion.duration.micro, "out"),
      );
    } else if (wasPressed.current) {
      pressScale.value = withSpring(1, springConfig("press"));
    }
    wasPressed.current = pressed;
  }, [pressScale, pressed, reducedMotion]);

  const pressStyle = useAnimatedStyle(
    () => ({ transform: [{ scale: pressScale.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  useEffect(() => {
    iconPulse.stopAnimation();
    if (!active || reducedMotion) {
      iconPulse.setValue(1);
      return;
    }

    // Only the newly selected icon lifts. Deselection and reselecting the same
    // destination don't replay a pulse; rapid switches cancel the old one.
    iconPulse.setValue(0);
    const animation = Animated.timing(iconPulse, {
      duration: motion.duration.bottomNavIcon,
      easing: motion.easing.standard,
      toValue: 1,
      useNativeDriver: motion.useNativeDriver,
    });
    animation.start();
    return () => animation.stop();
  }, [active, iconPulse, reducedMotion]);

  const iconScale = iconPulse.interpolate({
    inputRange: [0, 0.45, 1],
    outputRange: [1, motion.bottomNavBarSelection.iconPeakScale, 1],
    extrapolate: "clamp",
  });
  const iconLift = iconPulse.interpolate({
    inputRange: [0, 0.45, 1],
    outputRange: [0, motion.bottomNavBarSelection.iconLiftY, 0],
    extrapolate: "clamp",
  });

  return (
    <>
      {/* Press dip (UI thread) wraps the selection lift (native driver): two
          owners, two views, so neither transform overwrites the other. */}
      <Reanimated.View style={[styles.bottomNavBarIcon, pressStyle]}>
        <Animated.View
          ref={walletFabRef}
          style={{ transform: [{ translateY: iconLift }, { scale: iconScale }] }}
        >
          <BottomNavIcon
            active={active}
            avatarUrl={avatarUrl}
            initials={initials}
            name={name}
            profileMode={profileMode}
            flat
          />
        </Animated.View>
        {badge}
      </Reanimated.View>
      {/* 200% text (device pass 2026-09-27): a one-word Latin label stays on
          one line — a crowded bar (five cells then, four now) cannot fit
          "Home" at 2x, and Android split it "Hom / e"; a phrase ("Trang chủ") and any Thai label ("หน้าแรก")
          keep two lines and wrap between words. Capped like the Quest tabs;
          native shrinks what still does not fit. The tab's
          accessibilityLabel keeps the full name. */}
      <Text
        adjustsFontSizeToFit
        ellipsizeMode="tail"
        maxFontSizeMultiplier={v2ChromeLabelMaxFontScale}
        numberOfLines={v2ChromeLabelLines(label)}
        style={[
          styles.bottomNavBarLabel,
          active ? styles.bottomNavBarLabelActive : null,
        ]}
      >
        {label}
      </Text>
    </>
  );
}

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
  }, Platform.OS === "web" ? [labelBox] : undefined);
  const dotVisibilityStyle = useAnimatedStyle(
    () => ({
      opacity: collapse.value,
    }),
    Platform.OS === "web" ? [] : undefined,
  );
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

type BottomNavIconProps = {
  active: boolean;
  avatarUrl?: string | null;
  initials: string | null;
  name: string;
  profileMode: "pending" | "signedIn" | "signedOut";
  flat?: boolean;
  /** Local design mix: the phone dock's smaller profile initials. */
  phoneDock?: boolean;
  /** Local design mix: a selected tab with no fill behind it shows in brand colour. */
  selectionInColour?: boolean;
};

function BottomNavIcon({
  active,
  avatarUrl,
  initials,
  name,
  profileMode,
  flat = false,
  phoneDock = false,
  selectionInColour = false,
}: BottomNavIconProps) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createBottomNavStyles);
  const Icon = bottomNavIcons[name] ?? HomeIcon;
  const color = active
    ? flat
      ? colors.primaryDark
      : colors.onPrimary
    : colors.muted;
  // Local design mix: a selected tab with no fill behind it shows in brand colour.
  const iconColor = active && selectionInColour ? colors.primaryDark : color;
  const size = flat ? 24 : 21;
  const profileSize = flat ? { width: size, height: size } : null;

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
      return <View style={[styles.bottomNavProfilePending, profileSize]} />;
    }

    // Signed out: the generic outline, which is what ProfileIcon was already
    // imported for before #1409 replaced it with the always-on avatar.
    if (profileMode === "signedOut") {
      return (
        <ProfileIcon
          color={iconColor}
          size={size}
          strokeWidth={typography.iconStrokeWidth}
          weight={flat ? "fill" : undefined}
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
          size={size}
          style={[styles.bottomNavProfileAvatar, profileSize]}
        />
      );
    }

    // Signed in, no photo, but we know their name — initials in the brand circle.
    if (initials) {
      return (
        <View
          accessibilityLabel="Profile initials"
          style={[styles.bottomNavProfileInitials, profileSize]}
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
        size={size}
        style={[styles.bottomNavProfileAvatar, profileSize]}
      />
    );
  }

  return (
    <Icon
      color={iconColor}
      size={size}
      strokeWidth={typography.iconStrokeWidth}
      weight={flat ? (V2_ICON_WEIGHT_OVERRIDES[name] ?? "fill") : undefined}
    />
  );
}

/*
 * The v2 bar draws its glyphs in Phosphor's "fill" style, but a link has no
 * enclosed area: Phosphor's filled link is a solid rounded square with the
 * chain cut out, which read as a broken tile on the GoGoLink tab. The chain
 * is drawn "bold" instead — a clean link at the filled glyphs' visual weight.
 */
const V2_ICON_WEIGHT_OVERRIDES: Readonly<Record<string, "bold">> = {
  golink: "bold",
};

function createBottomNavStyles(colors: ThemeColors) {
  return StyleSheet.create({
    bottomNavBarWrap: {
      backgroundColor: colors.card,
      maxWidth: "100%",
    },
    bottomNavBar: {
      alignItems: "stretch",
      borderTopWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      paddingHorizontal: V2_BAR_PAD_X,
    },
    bottomNavBarItem: {
      alignItems: "center",
      flex: 1,
      gap: 4,
      justifyContent: "center",
      minHeight: 72,
      minWidth: NAV_COLLAPSED_MIN_TAP_TARGET,
      paddingHorizontal: 4,
      paddingVertical: 12,
    },
    // Spans the cells (inside the bar padding); the marker cell slides in it.
    bottomNavBarIndicatorTrack: {
      height: V2_INDICATOR_GLOW_HEIGHT,
      left: V2_BAR_PAD_X,
      pointerEvents: "none",
      position: "absolute",
      right: V2_BAR_PAD_X,
      top: 0,
    },
    bottomNavBarIndicatorCell: {
      height: V2_INDICATOR_GLOW_HEIGHT,
      left: 0,
      overflow: "hidden",
      position: "absolute",
      top: 0,
    },
    // Gojek: 3dp edge inset 8dp from each side of the cell.
    bottomNavBarIndicator: {
      backgroundColor: colors.primaryDark,
      borderBottomLeftRadius: 3,
      borderBottomRightRadius: 3,
      height: 3,
      left: 8,
      position: "absolute",
      right: 8,
      top: 0,
    },
    bottomNavBarIcon: {
      alignItems: "center",
      height: 24,
      justifyContent: "center",
      width: 24,
    },
    bottomNavBarLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
      lineHeight: 18,
      textAlign: "center",
      width: "100%",
    },
    bottomNavBarLabelActive: {
      color: colors.ink,
      fontWeight: "700",
    },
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
