import { useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";

import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import {
  LegalMarkdownBlockView,
  parseLegalMarkdown,
  useLegalMarkdownStyles,
} from "@mobile/legal/legalMarkdown";
import { useRuntimeLegalDocument } from "@mobile/legal/useRuntimeLegalDocument";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { spacing, typography } from "@mobile/theme/tokens";

export function CustomerLegalDocumentScreen({ slug }: { slug: string }) {
  const legal = useRuntimeLegalDocument(slug);
  const styles = useThemedStyles(createStyles);
  const markdownStyles = useLegalMarkdownStyles();
  const router = useRouter();
  const session = useMobileSessionSnapshot();
  const blocks = useMemo(
    () => parseLegalMarkdown(legal.document?.markdown ?? ""),
    [legal.document?.markdown],
  );
  const title = legal.document?.title ?? slug;

  /* Same contract as its three legal siblings: back never dead-ends, and a
     signed-out reader is never pushed at the guarded /profile. */
  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace(session ? "/profile" : "/");
  }, [router, session]);

  if (!legal.document) {
    /*
     * Inside the page's chrome, not instead of it.
     *
     * A bare CustomerRouteState REPLACES the page: no bottom nav, no back row,
     * no way out. An uncached slug is a normal outcome — a deep link from an
     * email, or a document published after this build shipped — and offline is
     * the likeliest reason to be here at all, so "Try again" is exactly the
     * button least likely to work.
     *
     * `embedded` keeps the state from drawing its own viewport and a second
     * CustomerDesktopFooterSlot inside a shell that already renders a footer.
     */
    return (
      <ProfileSubPageFrame
        activeRouteId="profile"
        onBackPress={goBack}
        title={title}
      >
        <View style={styles.unavailable}>
          <CustomerRouteState
            action={{ label: "Try again", onPress: legal.refresh }}
            body="This legal document is not available on this device yet."
            embedded
            testID="legal-document-unavailable"
            title="Document unavailable"
            variant="offline"
          />
        </View>
      </ProfileSubPageFrame>
    );
  }

  return (
    <ProfileSubPageFrame
      activeRouteId="profile"
      contentStyle={styles.reading}
      onBackPress={goBack}
      title={title}
    >
      <View
        accessibilityLabel={title}
        style={styles.article}
        testID="runtime-legal-article"
      >
        <Text style={styles.meta}>
          {`Version ${legal.document.version} \u2022 Effective ${legal.document.effectiveAt}`}
        </Text>
        {blocks.map((block, index) => (
          <LegalMarkdownBlockView
            block={block}
            isDesktop={false}
            key={`${block.kind}-${index}`}
            styles={markdownStyles}
          />
        ))}
      </View>
    </ProfileSubPageFrame>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    unavailable: {
      alignItems: "center",
      flex: 1,
      justifyContent: "center",
    },
    /*
     * A desktop reading width — the one thing `contentStyle` is FOR. Spacing
     * is the frame's, and `subpage-content-rhythm` fails any page that
     * declares gap or padding here.
     */
    reading: { maxWidth: 800 },
    article: { gap: spacing.md, width: "100%" },
    meta: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
  });
}
