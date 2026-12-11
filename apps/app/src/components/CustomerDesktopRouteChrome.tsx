import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { usePathname } from "expo-router";

import { CustomerDesktopHeader } from "@mobile/components/CustomerDesktopHeader";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

export const desktopSelfChromePathnames = [
  "/",
  "/login",
  "/register",
  "/account-setup",
  "/privacy-notice",
  "/term-of-use",
  "/terms-of-service",
] as const;

function normalizeDesktopPathname(pathname: string) {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }

  return pathname;
}

export function isDesktopSelfChromePathname(pathname: string) {
  const normalizedPathname = normalizeDesktopPathname(pathname);

  return desktopSelfChromePathnames.some((selfChromePathname) => {
    return selfChromePathname === normalizedPathname;
  });
}

/**
 * Global desktop header search is always shown (founder request 2026-07-22 / 2026-07-25).
 * Seam kept so per-route hiding can return later if needed; submit navigates to `/search`
 * (not home), so directory pages are safe to keep the bar visible.
 */
export function shouldHideDesktopHeaderSearch(_pathname: string): boolean {
  return false;
}

/**
 * Wraps the whole root navigator, so it renders the same tree whether or not the
 * desktop header shows: the header is an optional first child and `{children}`
 * always sits in the second slot. Returning a different wrapper on each side of
 * the desktop line remounted every routed screen, which lost scroll position and
 * typed text when a window crossed 1024dp (a 4:3 foldable turned sideways, a
 * split-screen or browser resize) and on desktop visits into or out of a
 * self-chrome route. Pinned by desktop-route-chrome-stable-tree.render.test.tsx.
 */
export function CustomerDesktopRouteChrome({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const styles = useThemedStyles(createRouteChromeStyles);
  const showDesktopChrome = isDesktop && !isDesktopSelfChromePathname(pathname);

  return (
    <View
      // A real native view at every width. Without it, Fabric flattens this
      // View away while the header is hidden (it then has only layout styles)
      // and creates it when the header shows (a background colour and a test
      // id), so the navigator's native views would move to a new parent at the
      // desktop line. react-native-web drops the prop.
      collapsable={false}
      style={showDesktopChrome ? styles.desktopViewport : styles.routeContent}
      testID={showDesktopChrome ? "desktop-route-chrome" : undefined}
    >
      {showDesktopChrome ? (
        <CustomerDesktopHeader
          hideSearch={shouldHideDesktopHeaderSearch(pathname)}
          viewportWidth={width}
        />
      ) : null}
      <View style={styles.routeContent}>{children}</View>
    </View>
  );
}

function createRouteChromeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    desktopViewport: {
      backgroundColor: colors.card,
      flex: 1,
      width: "100%",
    },
    routeContent: {
      flex: 1,
      minHeight: 0,
      width: "100%",
    },
  });
}
