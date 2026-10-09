import { Link } from "expo-router";
import { designMixPageTitle } from "@mobile/design/designMixType";
import type { ReactNode, RefObject } from "react";
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type ScrollView,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronLeft as ChevronLeftIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";

import {
  AccountPageShell,
  type AccountRouteId,
} from "@mobile/components/AccountPageShell";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { useCopy } from "@mobile/i18n/useCopy";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { shadows, spacing, typography } from "@mobile/theme/tokens";

/**
 * Home's content-sheet radius (src/screens/home/customerHomeStyles.ts). Kept in step so
 * the Profile sub-pages and Home read as the same surface language.
 */
const CONTENT_SHEET_RADIUS = 34;

/**
 * Gap above the back bar. The safe-area inset is ADDED to this rather than replacing it,
 * so a browser preview renders exactly 32 while a notched device still clears its
 * status bar.
 */
const PROFILE_TOP_BAR_TOP_GAP = 32;

/**
 * Bottom clearance inside the sheet. The frame runs the shell with `contentEdgeToEdge`,
 * which drops the shell's own bottom-nav clearance so the sheet can paint to the screen
 * edge — the content then has to carry it, or the last rows sit under the nav pill.
 *
 * Same formula as AccountPageShell's non-edge padding (clearance + 18). A bare 96
 * left My Wallet's 2x2 tiles under the floating pill (iPhone 2026-08-25).
 */
const PROFILE_CONTENT_BOTTOM_GAP = mobileShellLayout.bottomNavClearance + 18;

/**
 * The shared frame behind every page the Profile menu opens — Personal Information,
 * My Rating Score, Withdraw Methods, Account Setting.
 *
 * Each of those four used to hand-roll the same thing (shell + back bar + white
 * surface), so a spacing fix landed on one page and quietly missed the other three.
 * The layout signed off on /profile/info lives here once:
 *
 * - the shell runs edge-to-edge, so the sheet reaches the screen sides
 * - bar and sheet share ONE wrapper, so the shell's `gap: spacing.lg` never lands
 *   between them
 * - the back bar sits on the page background above the sheet (32 top, 16 sides/bottom)
 * - the sheet is rounded on top only, and covers the page's first card
 *
 * The inner rhythm is imposed too — 24 between cards, 16 around the edge, Personal
 * Information's spacing (founder call 2026-08-14). Pages used to supply their own and
 * drifted to five different answers, so `contentStyle` is now for non-spacing extras only.
 */
export function ProfileSubPageFrame({
  activeRouteId = "profile",
  children,
  contentStyle,
  keyboardAware = false,
  onBackPress,
  onRefresh,
  overlay,
  scrollRef,
  showProfileRail = false,
  stickyHeader,
  tabletContentMode = "capped",
  title,
}: {
  /**
   * Which bottom-nav tab stays lit. Defaults to the Profile menu these pages were
   * built for; a page that OWNS a tab (My Wallet) passes its own, or the member
   * would see Profile highlighted while standing on Wallet.
   */
  activeRouteId?: AccountRouteId;
  children: ReactNode;
  /**
   * How wide the content runs on a tablet, passed straight through to the
   * shell. The frame used to swallow it: a page rendering the shell on one
   * route and this frame on another could ask for `fluid` in one place and be
   * silently capped in the other, which is what CustomerQuestScreen did across
   * /quest and /quest/history.
   */
  /**
   * The shell's viewport-covering slot, forwarded. A page cannot reach it
   * through `children`: react-native-web's ScrollView sets
   * `transform: translateZ(0)` and so becomes the containing block for any
   * `position: fixed` descendant, which anchors the overlay to the scroll
   * content box and lands it off-screen for a scrolled reader.
   *
   * The cookie consent banner is the case that forced this. It is mounted by
   * exactly four screens, two of them the public legal pages, and nothing else
   * in the chrome supplies it — so without this prop those pages could not
   * adopt the frame without losing their consent banner.
   */
  overlay?: ReactNode;
  /**
   * The desktop profile rail, forwarded. Opt-in and default false, so every
   * existing caller renders exactly as it did.
   *
   * Its absence is the documented reason CustomerWalletScreen.tsx bypasses this
   * frame on desktop, and it is what the legal pages need to keep the rail a
   * signed-in desktop reader sees today.
   */
  showProfileRail?: boolean;
  tabletContentMode?: "capped" | "fluid";
  /**
   * Extra content-box properties for this page — a desktop reading width, for example.
   *
   * NOT for spacing: the frame owns gap and padding for every page on the layout, and
   * `subpage-content-rhythm` fails any page that declares either here. Most pages pass
   * nothing at all.
   */
  contentStyle?: StyleProp<ViewStyle>;
  /**
   * Wrap the content so the on-screen keyboard doesn't cover a focused field. Only
   * pages with text inputs need it. No-op layout on web.
   */
  keyboardAware?: boolean;
  /**
   * What the back row does instead of linking to `/profile`.
   *
   * The four Profile pages omit it and keep the plain link. The money pages
   * (Withdraw, MyCashback Withdraw, Add/Edit Withdrawal Method) supply one, because a
   * member reaches those from the Wallet or the methods list — sending them to Profile
   * would be a dead end, not a way back. Optional so adopting the frame never forces a
   * navigation decision on a page that does not need one.
   */
  onBackPress?: () => void;
  /**
   * Pull-to-refresh for the data this page owns. Optional so pages with nothing to
   * refresh are unaffected — but a page that HAS it must not lose it by adopting the
   * layout.
   */
  onRefresh?: () => Promise<unknown> | unknown;
  /**
   * Handle on the page scroller, for a page that moves its own scroll position (the
   * wallet returns a paging shopper to the top of the transaction list). On native
   * there is no DOM to scrollIntoView, so it can only come from the shell.
   */
  scrollRef?: RefObject<ScrollView | null>;
  /**
   * Chrome that stays on screen while the list scrolls. Forwarded to the
   * shell's stickyHeader slot on phone so it sits outside the page scroller
   * (#2526). Desktop inlines it at the top of the sheet so it stays inside
   * the profile rail card — pinning it above the whole ScrollView would sit
   * it on top of the sidebar.
   *
   * Optional so the other ~30 frame pages stay untouched.
   */
  stickyHeader?: ReactNode;
  /** Already-translated page name, shown in the back bar. */
  title: string;
}) {
  const styles = useThemedStyles(createProfileSubPageFrameStyles);
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;

  /*
   * Rhythm ALWAYS first, then the page's own entry, then the clearance.
   *
   * `contentStyle` used to REPLACE the rhythm, and the result was six pages restating gap
   * and padding with five different answers. Merging instead means a page can still add
   * what is genuinely its own (a desktop reading width) without being able to set spacing
   * by accident. Founder call 2026-08-14 — one rhythm, Personal Information's; pinned by
   * `subpage-content-rhythm`.
   */
  /*
   * The clearance is for the bottom nav, so it stops where the nav does. The
   * shell below renders that nav on phone only, and this padding used to be
   * applied on every width — so each desktop page carried 126pt of dead space
   * inside its card, under the last card and above nothing. AccountPageShell
   * already gates the identical formula on whether the nav is shown; this is
   * the frame catching up to its own shell. A page still cannot drop it: only
   * the width decides.
   */
  const content: StyleProp<ViewStyle> = [
    styles.defaultContent,
    contentStyle,
    isDesktop ? null : styles.contentBottomClearance,
  ];
  /*
   * Phone-only pin. Desktop keeps the block inside the rail card so it does
   * not sit above the sidebar; the comfort problem on #2526 is a thumb-length
   * list on a phone.
   */
  const pinSticky = Boolean(stickyHeader) && !isDesktop;
  const sheetBody = (
    <>
      {isDesktop ? stickyHeader : null}
      {children}
    </>
  );
  const sheetContentStyle: StyleProp<ViewStyle> = [
    content,
    pinSticky ? styles.contentAfterSticky : null,
  ];

  return (
    <AccountPageShell
      activeRouteId={activeRouteId}
      contentEdgeToEdge
      onRefresh={onRefresh}
      overlay={overlay}
      scrollRef={scrollRef}
      showProfileRail={showProfileRail}
      showTitle={false}
      tabletContentMode={tabletContentMode}
      stickyHeader={
        pinSticky ? (
          <View style={styles.stickyBlock}>
            <ProfileSubPageTopBar onBackPress={onBackPress} title={title} />
            <View style={styles.stickySheet}>
              <View style={styles.stickyHeaderContent}>{stickyHeader}</View>
            </View>
          </View>
        ) : undefined
      }
      title={title}
    >
      {/* ONE child on purpose — see `stack` below. */}
      <View style={styles.stack}>
        {/* Mobile-only back link: desktop navigates from the persistent sidebar
            (web parity — the SubPage topbar is md:hidden). When this page pins
            chrome, the back row lives in the sticky slot so it stays too. */}
        {isDesktop || pinSticky ? null : (
          <ProfileSubPageTopBar onBackPress={onBackPress} title={title} />
        )}
        {/* The sheet opens ABOVE the children, so it covers the page's first card
            rather than starting below it. Desktop keeps a fully-rounded surface.
            A pinned phone header already drew the rounded top, so the scrolling
            sheet continues square. */}
        <View
          style={[
            isDesktop ? styles.desktopSurface : styles.sheet,
            pinSticky ? styles.sheetContinuation : null,
          ]}
        >
          {keyboardAware ? (
            <KeyboardAwareScreen contentContainerStyle={sheetContentStyle}>
              {sheetBody}
            </KeyboardAwareScreen>
          ) : (
            <View style={sheetContentStyle}>{sheetBody}</View>
          )}
        </View>
      </View>
    </AccountPageShell>
  );
}

/**
 * Exported for the PUBLIC legal documents (/terms-of-service and friends), which
 * need this exact back row but must not take the whole frame: they are reachable
 * signed-out, `desktop-shell-parity` lists them as self-chrome routes, and the
 * frame's shell would strip the header and bottom nav they own. Those pages pass
 * `onBackPress` so the chevron returns where the member came from instead of
 * pushing a signed-out reader at the protected /profile.
 */
export function ProfileSubPageTopBar({
  onBackPress,
  title,
}: {
  onBackPress?: () => void;
  title: string;
}) {
  const styles = useThemedStyles(createProfileSubPageFrameStyles);
  const tc = useCopy();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  /*
   * The row is a chevron plus the page title, so without an explicit label a screen
   * reader names this control after the page — and on Withdraw that collides head-on
   * with the button that moves the money: two "Withdraw, button"s, one going back.
   * Naming the purpose first resolves it while keeping the page name announced.
   */
  const backLabel = `${tc("Back")}: ${title}`;
  // FLATTENED for the `Link asChild` reason below; shared so both branches are identical
  // apart from what the press does.
  const barStyle = StyleSheet.flatten([
    styles.topBar,
    { paddingTop: insets.top + PROFILE_TOP_BAR_TOP_GAP },
  ]);
  const barContent = (
    <>
      <ChevronLeftIcon
        color={colors.accent}
        size={26}
        strokeWidth={typography.iconStrokeWidth}
      />
      {/* Local design mix: page titles at 16 Bold (owner, 2026-10-07). */}
      <Text style={[styles.topBarTitle, designMixPageTitle()]} testID="profile-subpage-top-bar-title">
        {title}
      </Text>
    </>
  );

  // A handler means there is no href to give: the destination is decided at press time
  // (usually "wherever the member came from"), so this is a button, not a link — and it
  // must NOT be wrapped in Link, or expo-router would navigate as well.
  if (onBackPress) {
    return (
      <Pressable
        accessibilityLabel={backLabel}
        accessibilityRole="button"
        hitSlop={8}
        onPress={onBackPress}
        style={barStyle}
      >
        {barContent}
      </Pressable>
    );
  }

  return (
    <Link asChild href="/profile">
      {/* hitSlop keeps the 26px chevron's tappable area at the 44px minimum target. */}
      <Pressable
        accessibilityLabel={backLabel}
        accessibilityRole="link"
        hitSlop={8}
        // FLATTENED on purpose: `Link asChild` clones this child, and expo-router throws
        // "You are passing an array of styles to a child of <Slot>" on a raw array —
        // which shipped a blank error page, not a layout glitch. A direct mount does NOT
        // reproduce it (no <Slot> above the screen in a test), so `profile-subpage-frame`
        // guards it at the source.
        style={barStyle}
      >
        {barContent}
      </Pressable>
    </Link>
  );
}

function createProfileSubPageFrameStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /**
     * Single wrapper the shell sees, so its `gap: spacing.lg` never lands between the
     * back bar and the sheet. Spacing between the two is owned here (the bar's own
     * padding), not inherited from a shared page-level rule.
     */
    stack: {
      // Part of the fill chain (shell `pageMinFill` -> `questContentFill` -> here ->
      // `sheet`). Every level has to grow or the sheet stops where its content ends.
      flexGrow: 1,
      width: "100%",
    },
    /** Phone: one sheet, rounded on top only, running to the screen sides. */
    sheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: CONTENT_SHEET_RADIUS,
      borderTopRightRadius: CONTENT_SHEET_RADIUS,
      // A short page (e.g. two payout methods) would otherwise end halfway down with
      // the page background showing beneath it, which reads as a failed render.
      flexGrow: 1,
      overflow: "hidden",
      width: "100%",
    },
    /** Desktop keeps the framed card the sidebar layout was built around. */
    desktopSurface: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      overflow: "hidden",
      width: "100%",
    },
    /**
     * The one rhythm for every page on this layout — 24 between cards, 16 around the
     * edge. Taken from Personal Information, the page that owns the locked look.
     */
    defaultContent: {
      gap: spacing.lg,
      padding: spacing.md,
    },
    contentBottomClearance: {
      paddingBottom: PROFILE_CONTENT_BOTTOM_GAP,
    },
    /**
     * Phone sticky cap. flexGrow must stay 0 or this block eats the list's
     * remaining viewport and the page stops scrolling.
     */
    stickyBlock: {
      width: "100%",
    },
    stickySheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: CONTENT_SHEET_RADIUS,
      borderTopRightRadius: CONTENT_SHEET_RADIUS,
      overflow: "hidden",
      width: "100%",
    },
    stickyHeaderContent: {
      gap: spacing.lg,
      paddingBottom: spacing.lg,
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
    },
    sheetContinuation: {
      borderTopLeftRadius: 0,
      borderTopRightRadius: 0,
    },
    contentAfterSticky: {
      paddingTop: 0,
    },
    topBar: {
      alignItems: "center",
      // On the page background, so no card fill and no divider — either would read as a
      // detached white strip hovering above the sheet.
      backgroundColor: "transparent",
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 48,
      paddingBottom: spacing.md,
      paddingHorizontal: spacing.md,
    },
    topBarTitle: {
      /*
       * Monochrome, founder call 2026-09-13. The page name reads as content,
       * not as chrome, and the back row stops being the one place a colour is
       * spent on a title across 21 screens.
       *
       * Asked for as "white". The bar is transparent, so this text sits on the
       * page wash — white is 18.95:1 on dark but 1.13:1 on light, i.e. white
       * only works on one theme. `colors.ink` is white where white can be
       * white: #E8ECEA on dark (15.90:1), #3B3B3B on light (9.92:1).
       *
       * The chevron keeps `colors.accent`: the affordance stays coloured, the
       * name does not.
       */
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
  });
}
