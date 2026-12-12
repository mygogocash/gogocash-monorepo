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
  webPrivacyNoticePage,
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

const legalArticleMaxWidth = webPrivacyNoticePage.legalArticleMaxWidth;
export function CustomerPrivacyNoticeScreen() {
  const styles = useThemedStyles(createPrivacyNoticeScreenStyles);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const tc = useCopy();
  const router = useRouter();
  const session = useMobileSessionSnapshot();
  /*
   * Same contract as the Terms page: back never dead-ends. `router.back()` is a no-op
   * with no history to pop — a refresh or a deep link — and this route is PUBLIC, so a
   * signed-out reader who arrived from the sign-up consent row lands on Home rather
   * than being bounced at the guarded /profile.
   */
  const goBackFromNotice = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(session ? "/profile" : "/");
  }, [router, session]);
  const legal = useRuntimeLegalDocument("privacy-notice");
  // The reading language sits above the layout switch: each layout remounts the
  // article, so a crossing of the desktop line keeps the language picked.
  const reading = useLegalReadingLocale();
  // The text is a chunk of its own on web (#3929); the page chrome draws first.
  const article = (isDesktop: boolean) =>
    legal.document ? (
      <PrivacyNoticeArticle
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
          title={tc(webPrivacyNoticePage.title)}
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
            // Phone carries NO page gutter: the sheet runs edge to edge, matching
            // Personal Information and the Terms page. The document's own inset moved
            // inside the sheet.
            isDesktop ? styles.publicLegalPageDesktop : null,
            isDesktop ? null : styles.publicLegalPageMinFill,
            {
              paddingBottom: isDesktop
                ? 0
                : mobileShellLayout.bottomNavClearance + 180,
              // Phone: the back row owns the top gap, as it does inside the frame.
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
             * The locked sub-page shape (owner call 2026-08-15), identical to the Terms
             * page this notice is the twin of: the back row inside the scroller, then a
             * full-width sheet rounded only at the TOP that grows to the bottom.
             */
            <View style={styles.articleStack}>
              {/* The bar names the SECTION, not the page (owner call 2026-08-15) —
                  the notice's own heading sits directly below it. */}
              <ProfileSubPageTopBar
                onBackPress={goBackFromNotice}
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

function PrivacyNoticeArticle({
  isDesktop,
  markdown,
  reading,
}: {
  isDesktop: boolean;
  markdown: string;
  /** The reading language, held by the screen so a crossing of the desktop line keeps it. */
  reading: LegalReadingLocaleState;
}) {
  const styles = useThemedStyles(createPrivacyNoticeScreenStyles);
  const markdownStyles = useLegalMarkdownStyles();
  const tc = useCopy();
  /*
   * The notice carries BOTH languages end to end, like the Terms — and it is longer:
   * the Thai half starts around 28,000 characters in, so without this picker a Thai
   * member scrolls the entire English notice to reach the one that governs them
   * (§22 says the Thai version prevails for data subjects resident in Thailand).
   *
   * Display-only, and this page only: the served markdown is untouched, so what a
   * member accepted and the hash the API checks are unchanged.
   */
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
      accessibilityLabel={tc(webPrivacyNoticePage.articleLabel)}
      testID="privacy-notice-article"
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
              // Endonyms — already in the language they name, so no tc().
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

function createPrivacyNoticeScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewport: {
      alignItems: "center",
      backgroundColor: colors.background,
      flex: 1,
    },
    /** ProfileSubPageFrame's `stack`: the back row and the sheet, as one column. */
    articleStack: {
      flexGrow: 1,
      width: "100%",
    },
    /**
     * ProfileSubPageFrame's `sheet`, value for value — the same surface the Terms page
     * and Personal Information use. Top corners only: the sheet meets the bottom of
     * the screen, so a bottom corner would be drawn mid-page.
     */
    articleSheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: 34,
      borderTopRightRadius: 34,
      flexGrow: 1,
      overflow: "hidden",
      width: "100%",
    },
    /** The frame's `defaultContent` rhythm. */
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
    /**
     * Sits between the document's version line and its first section (owner call
     * 2026-08-15) — so it needs air on BOTH sides now, not just below.
     */
    languagePicker: {
      marginBottom: spacing.lg,
      marginTop: spacing.md,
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
    legalArticle: {
      maxWidth: legalArticleMaxWidth,
      width: "100%",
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
