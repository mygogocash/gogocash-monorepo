import { useCallback } from "react";
import { Link, useRouter } from "expo-router";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { ProfileSubPageTopBar } from "@mobile/components/ProfileSubPageFrame";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useLegalDocumentIndex } from "@mobile/legal/useLegalDocumentIndex";
import { LEGAL_GROUP_LABEL } from "@mobile/legal/legalNavigation";
import {
  ChevronRight as ChevronRightIcon,
  FileText as FileTextIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { spacing, typography } from "@mobile/theme/tokens";

const LEGAL_INDEX_TITLE = "Legal documents";
const LEGAL_INDEX_BODY =
  "Review the current terms, privacy notice, and other published policies.";

/**
 * Turn the API's ISO effective date into something a member can read.
 *
 * The index shipped printing `document.effectiveAt` raw, so every row ended in
 * "2026-08-01T17:00:00.000Z". The value stays the source of truth — only its
 * presentation changes — and an unparseable date falls back to the raw string
 * rather than rendering "Invalid Date" on a legal page.
 */
export function formatLegalEffectiveDate(effectiveAt: string): string {
  const parsed = new Date(effectiveAt);
  if (Number.isNaN(parsed.getTime())) return effectiveAt;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

/**
 * The Legal documents index, on the locked sub-page layout (owner call 2026-08-15)
 * so it reads as one set with Terms of Service and Privacy Notice: the back row
 * inside the scroller, then a full-width sheet rounded only at the TOP.
 *
 * It is a LIST, so the sheet holds rows rather than an article. The rows lost their
 * white card fill in the move — a white card on a white sheet leaves only its 1px
 * outline — and became the same rule-separated rows the legal MENU already uses.
 *
 * The page also gained the chrome it never had: safe-area handling (through the back
 * row), the bottom nav, and the desktop header and footer.
 */
export function CustomerLegalIndexScreen() {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const { locale } = useLocale();
  const tc = useCopy();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const session = useMobileSessionSnapshot();
  const documents = useLegalDocumentIndex();

  /* Same contract as its two siblings: back never dead-ends, and a signed-out
     reader is never pushed at the guarded /profile. */
  const goBackFromIndex = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(session ? "/profile" : "/");
  }, [router, session]);

  const list = (
    <View style={styles.list}>
      {documents.map((document, index) => {
        const canonicalHref =
          document.slug === "terms-of-service"
            ? "/terms-of-service"
            : document.slug === "privacy-notice"
              ? "/privacy-notice"
              : `/legal/${document.slug}`;
        // Row labels come from the published index, which carries its own
        // translations — they are data, not app copy, so tc() does not apply.
        const label =
          locale === "th"
            ? document.navigation.labelTh
            : document.navigation.labelEn;
        return (
          <Link asChild href={canonicalHref as never} key={document.slug}>
            <Pressable
              accessibilityLabel={label}
              accessibilityRole="link"
              /* FLATTENED, not an array: `Link asChild` clones this child and
                 expo-router throws "You are passing an array of styles to a child
                 of <Slot>" on a raw array — a blank error page, not a layout glitch.
                 The same trap ProfileSubPageFrame documents on its own back row. */
              style={StyleSheet.flatten([
                styles.row,
                index === documents.length - 1 ? styles.rowLast : null,
              ])}
            >
              <FileTextIcon color={colors.primary} size={24} weight="regular" />
              <View style={styles.rowCopy}>
                <Text style={styles.rowTitle}>{label}</Text>
                <Text style={styles.meta}>
                  {`v${document.version} • ${formatLegalEffectiveDate(document.effectiveAt)}`}
                </Text>
              </View>
              <ChevronRightIcon color={colors.muted} size={20} weight="regular" />
            </Pressable>
          </Link>
        );
      })}
    </View>
  );

  return (
    <View style={styles.viewport}>
      <View style={styles.shell}>
        {/*
         * No desktop header here. `/legal` is NOT in `desktopSelfChromePathnames`,
         * so CustomerDesktopRouteChrome already mounts one for this route —
         * mounting a second stacked them on every desktop visit. The two legal
         * siblings that DO self-mount (/privacy-notice, /terms-of-service) are
         * on that opt-out list; this screen never was.
         */}
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            isDesktop ? styles.pageDesktop : null,
            isDesktop ? null : styles.pageMinFill,
            {
              // Phone clearance lives INSIDE the sheet (see sheetContent), the way
              // ProfileSubPageFrame does it — put it out here and the sheet stops
              // short of the bottom, leaving a band of page wash under it.
              paddingBottom: isDesktop ? 0 : 0,
              paddingTop: isDesktop ? mobileShellLayout.desktopHomeTopGap : 0,
            },
          ]}
          showsVerticalScrollIndicator={false}
          testID="legal-document-index"
        >
          {isDesktop ? (
            <>
              <View style={styles.desktopSurface}>
                <Text style={styles.title}>{tc(LEGAL_INDEX_TITLE)}</Text>
                <Text style={styles.body}>{tc(LEGAL_INDEX_BODY)}</Text>
                {list}
              </View>
              <CustomerDesktopFooterSlot
                horizontalPadding={mobileShellLayout.desktopContentHorizontalPadding}
                style={styles.desktopFooter}
              />
            </>
          ) : (
            <View style={styles.stack}>
              {/* The bar names the SECTION, not the page (owner call 2026-08-15). */}
              <ProfileSubPageTopBar
                onBackPress={goBackFromIndex}
                title={tc(LEGAL_GROUP_LABEL)}
              />
              <View style={styles.listSheet}>
                <View style={styles.sheetContent}>
                  {/* Unlike its siblings this page has no document heading, so with
                      the group name in the bar its own title has to live here — or
                      nothing on screen would say which page the member is on. */}
                  <View style={styles.intro}>
                    <Text style={styles.title}>{tc(LEGAL_INDEX_TITLE)}</Text>
                    <Text style={styles.body}>{tc(LEGAL_INDEX_BODY)}</Text>
                  </View>
                  {list}
                </View>
              </View>
            </View>
          )}
        </ScrollView>
        {isDesktop ? null : (
          <CustomerMobileBottomNav activeRouteId="profile" bottomInset={insets.bottom} />
        )}
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    shell: {
      backgroundColor: colors.background,
      flex: 1,
      width: "100%",
    },
    pageDesktop: {
      alignItems: "center",
      paddingHorizontal: mobileShellLayout.desktopContentHorizontalPadding,
    },
    pageMinFill: {
      minHeight: "100%",
    },
    /** ProfileSubPageFrame's `stack`: the back row and the sheet, as one column. */
    stack: {
      flexGrow: 1,
      width: "100%",
    },
    /**
     * The same sheet as Terms of Service and Privacy Notice — card colour, Home's
     * 34pt corner on the top two corners only, full width, growing to the bottom.
     */
    listSheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: 34,
      borderTopRightRadius: 34,
      flexGrow: 1,
      overflow: "hidden",
      width: "100%",
    },
    sheetContent: {
      gap: spacing.lg,
      padding: spacing.md,
      // Clears the floating bottom nav from inside the sheet, so the sheet itself
      // still reaches the bottom edge of the screen.
      paddingBottom: mobileShellLayout.bottomNavClearance + spacing.xl,
    },
    desktopSurface: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      maxWidth: 800,
      overflow: "hidden",
      padding: spacing.xl,
      width: "100%",
    },
    desktopFooter: {
      marginTop: 64,
      width: "100%",
    },
    /** Title and its description read as one block, tighter than the sheet's gap. */
    intro: {
      gap: spacing.xs,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 23,
    },
    list: {
      width: "100%",
    },
    /**
     * The legal MENU's row, not a card: on the white sheet a card fill would be
     * invisible, so the rows are told apart by a hairline rule instead.
     */
    row: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: spacing.md,
      minHeight: 56,
      paddingVertical: spacing.sm,
    },
    /** The last row closes the list, so it carries no rule. */
    rowLast: {
      borderBottomWidth: 0,
    },
    rowCopy: {
      flex: 1,
    },
    rowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.labelWeight,
      lineHeight: 20,
    },
    meta: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      marginTop: 2,
    },
  });
}
