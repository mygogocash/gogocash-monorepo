import { useCallback, useMemo } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import { ProfileSubPageTopBar } from "@mobile/components/ProfileSubPageFrame";
import { TabletFrame } from "@mobile/components/TabletFrame";
import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import { CustomerDesktopFooterSlot } from "@mobile/components/CustomerDesktopFooterSlot";
import { CustomerDesktopHeader } from "@mobile/components/CustomerDesktopHeader";
import { CustomerLineOfficialFab } from "@mobile/components/CustomerLineOfficialFab";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { bottomNavScrollProps } from "@mobile/components/bottomNavScrollCollapse";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  mobileShellLayout,
  webLocaleRegionPanel,
  webTermsOfServicePage,
} from "@mobile/design/webDesignParity";
import {
  splitBilingualLegalDocument,
  splitLegalPreambleBlocks,
} from "@mobile/legal/bilingualLegalDocument";
import { LEGAL_GROUP_LABEL } from "@mobile/legal/legalNavigation";
import {
  LegalMarkdownBlockView,
  parseLegalMarkdown,
  useLegalMarkdownStyles,
} from "@mobile/legal/legalMarkdown";
import { LegalArticlePending } from "@mobile/legal/LegalArticlePending";
import {
  type LegalReadingLocaleState,
  useLegalReadingLocale,
} from "@mobile/legal/legalReadingLocale";
import { useRuntimeLegalDocument } from "@mobile/legal/useRuntimeLegalDocument";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing } from "@mobile/theme/tokens";

const legalArticleMaxWidth = webTermsOfServicePage.legalArticleMaxWidth;
export function CustomerTermsOfServiceScreen() {
  const styles = useThemedStyles(createTermsOfServiceScreenStyles);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const tc = useCopy();
  const router = useRouter();
  const session = useMobileSessionSnapshot();
  /*
   * Back must never dead-end. `router.back()` is a no-op with no history to pop — a
   * refresh, a deep link, or the sign-in consent link on a cold start — so it falls
   * back to a real destination, the same shape Wallet and the money pages use.
   *
   * The fallback is session-aware because this page is PUBLIC: /profile is behind the
   * auth guard, so a signed-out reader lands on Home instead of being bounced to the
   * sign-in screen they were reading these Terms for.
   */
  const goBackFromTerms = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(session ? "/profile" : "/");
  }, [router, session]);
  const legal = useRuntimeLegalDocument("terms-of-service");
  // The reading language sits above the layout switch: each layout remounts the
  // article, so a crossing of the desktop line keeps the language picked.
  const reading = useLegalReadingLocale();
  // The text is a chunk of its own on web (#3929); the page chrome draws first.
  const article = (isDesktop: boolean) =>
    legal.document ? (
      <TermsOfServiceArticle
        isDesktop={isDesktop}
        markdown={legal.document.markdown}
        reading={reading}
      />
    ) : (
      <LegalArticlePending onRetry={legal.refresh} status={legal.status} />
    );

  if (isDesktop && session) {
    return (
      <View style={styles.inShellRoot}>
        <CustomerDesktopHeader viewportWidth={width} />
        <AccountPageShell
          activeRouteId="profile"
          showProfileRail
          showTitle={false}
          title={tc(webTermsOfServicePage.title)}
        >
          <View style={styles.inShellArticleCard}>
            {article(true)}
          </View>
        </AccountPageShell>
      </View>
    );
  }

  return (
    <View style={styles.viewport}>
      <View style={styles.shell}>
        {isDesktop ? <CustomerDesktopHeader viewportWidth={width} /> : null}
        <ScrollView
          {...bottomNavScrollProps}
          contentContainerStyle={[
            // Phone carries NO page gutter: the sheet runs edge to edge exactly as
            // Personal Information's does (measured at left 0 / right 0), and the
            // document's own inset lives inside the sheet instead.
            isDesktop ? styles.publicLegalPageDesktop : null,
            isDesktop ? null : styles.publicLegalPageMinFill,
            {
              paddingBottom: isDesktop
                ? 0
                : mobileShellLayout.bottomNavClearance + 180,
              // Phone: the back row owns the top gap, exactly as it does inside
              // ProfileSubPageFrame, so the sheet can start immediately beneath it.
              paddingTop: isDesktop ? mobileShellLayout.desktopHomeTopGap : 0,
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {isDesktop ? (
            <>
              <TabletFrame>
                <View style={styles.desktopArticleSurface}>
                  {article(true)}
                </View>
              </TabletFrame>
              <CustomerDesktopFooterSlot
                horizontalPadding={mobileShellLayout.desktopContentHorizontalPadding}
                style={styles.desktopFooter}
              />
            </>
          ) : (
            /*
             * Personal Information's shape, reproduced (owner call 2026-08-15) —
             * ProfileSubPageFrame's `stack`: the back row, then a full-width sheet
             * rounded only at the TOP that grows to the bottom of the screen. The row
             * sits INSIDE the scroller so it travels with the document, and the sheet
             * is edge to edge, so the page's horizontal padding lives inside it.
             *
             * The frame itself is still not used: this page is public and owns its own
             * header and bottom nav, and the frame's back row links to the protected
             * /profile. Only the shape is borrowed.
             */
            <View style={styles.articleStack}>
              {/* The bar names the SECTION, not the page (owner call 2026-08-15) —
                  the document's own "Terms of Service" heading is directly below it,
                  so repeating it here said the same thing twice. */}
              <ProfileSubPageTopBar
                onBackPress={goBackFromTerms}
                title={tc(LEGAL_GROUP_LABEL)}
              />
              <View style={styles.articleSheet}>
                <View style={styles.articleSheetContent}>
                  {article(false)}
                </View>
              </View>
            </View>
          )}
        </ScrollView>
        {isDesktop ? null : (
          <CustomerMobileBottomNav activeRouteId="profile" bottomInset={insets.bottom} />
        )}
      </View>
      <CustomerCookieConsentBanner isDesktop={isDesktop} />
      {isDesktop ? <CustomerLineOfficialFab /> : null}
    </View>
  );
}

/**
 * The Terms are ONE document carrying both languages end to end — the English body,
 * a rule, then the same terms in Thai (the document says so itself in section 19,
 * and adds that the Thai text prevails for members resident in Thailand).
 *
 * Rendered whole, a Thai member scrolls past about twelve thousand characters of
 * English to reach the version that governs them. This picker shows one language at
 * a time, opening on whichever the app is already in.
 *
 * It changes THIS PAGE only — never the app's language. The globe in the desktop
 * header is the app-wide control and sits on this same screen; a second one that
 * silently reset the whole app would be a trap. Nothing is hidden either: the other
 * language is always one tap away, and the markdown that gets hashed and accepted is
 * untouched — the split is display-only.
 */
function TermsOfServiceArticle({
  isDesktop,
  markdown,
  reading,
}: {
  isDesktop: boolean;
  markdown: string;
  /** The reading language, held by the screen so a crossing of the desktop line keeps it. */
  reading: LegalReadingLocaleState;
}) {
  const styles = useThemedStyles(createTermsOfServiceScreenStyles);
  const markdownStyles = useLegalMarkdownStyles();
  const tc = useCopy();
  const bilingual = useMemo(
    () => splitBilingualLegalDocument(markdown),
    [markdown],
  );
  const { readingLocale, setReadingLocale } = reading;
  const body =
    bilingual.th === null
      ? bilingual.en
      : readingLocale === "th"
        ? bilingual.th
        : bilingual.en;
  /* Title and version render ABOVE the picker, the sections below it — the member
     sees which document they are on before being offered a language for it. */
  const { preamble, body: sectionBlocks } = useMemo(
    () => splitLegalPreambleBlocks(parseLegalMarkdown(body)),
    [body],
  );

  return (
    <View
      accessibilityLabel={tc(webTermsOfServicePage.articleLabel)}
      testID="terms-of-service-article"
      style={[
        styles.legalArticle,
        isDesktop ? styles.legalArticleDesktop : styles.legalArticleMobile,
      ]}
    >
      {preamble.map((block, index) => (
        <LegalMarkdownBlockView
          block={block}
          isDesktop={isDesktop}
          key={`preamble-${block.kind}-${index}`}
          styles={markdownStyles}
        />
      ))}
      {bilingual.th === null ? null : (
        <View style={styles.languagePicker}>
          <CustomerSectionTabs
            items={webLocaleRegionPanel.languages.map((language) => ({
              // Endonyms — "English" and "ไทย" — straight from the locale panel.
              // They are already in the language they name, so they neither need
              // nor want tc().
              id: language.code as "en" | "th",
              label: language.label,
            }))}
            onValueChange={setReadingLocale}
            value={readingLocale}
          />
        </View>
      )}
      {sectionBlocks.map((block, index) => (
        <LegalMarkdownBlockView
          block={block}
          isDesktop={isDesktop}
          key={`section-${block.kind}-${index}`}
          styles={markdownStyles}
        />
      ))}
    </View>
  );
}

function createTermsOfServiceScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    inShellRoot: {
      flex: 1,
    },
    inShellArticleCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      overflow: "hidden",
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.lg,
    },
    shell: {
      backgroundColor: colors.background,
      flex: 1,
      width: "100%",
    },
    publicLegalPageMinFill: {
      minHeight: "100%",
    },
    publicLegalPageDesktop: {
      paddingHorizontal: mobileShellLayout.desktopContentHorizontalPadding,
    },
    /** ProfileSubPageFrame's `stack`: the back row and the sheet, as one column. */
    articleStack: {
      flexGrow: 1,
      width: "100%",
    },
    /**
     * ProfileSubPageFrame's `sheet`, value for value: the card colour, Home's 34pt
     * corner on the TOP two corners only, full width, growing to the bottom of the
     * screen. The bottom corners stay square because the sheet meets the bottom edge
     * — rounding them would draw a corner in the middle of the page.
     */
    articleSheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: 34,
      borderTopRightRadius: 34,
      flexGrow: 1,
      overflow: "hidden",
      width: "100%",
    },
    /** The frame's `defaultContent` rhythm — one spacing answer across sub-pages. */
    articleSheetContent: {
      alignItems: "center",
      gap: spacing.lg,
      padding: spacing.md,
    },
    /** Desktop keeps a fully-rounded surface, as the frame's `desktopSurface` does. */
    desktopArticleSurface: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      overflow: "hidden",
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.lg,
      width: "100%",
    },
    legalArticle: {
      maxWidth: legalArticleMaxWidth,
      width: "100%",
    },
    /**
     * Sits between the document's version line and its first section (owner call
     * 2026-08-15) — so it needs air on BOTH sides now, not just below.
     */
    languagePicker: {
      marginBottom: spacing.lg,
      marginTop: spacing.md,
    },
    legalArticleMobile: {
      paddingHorizontal: 0,
    },
    legalArticleDesktop: {
      paddingHorizontal: 24,
    },
    desktopFooter: {
      marginTop: 64,
      width: "100%",
    },
  });
}
