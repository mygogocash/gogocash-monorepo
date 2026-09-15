import { Fragment, type ReactNode } from "react";
import { Linking, ScrollView, StyleSheet, View } from "react-native";
import {
  parseLegalMarkdown,
  type LegalMarkdownBlock,
} from "@gogocash/contracts";

import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { spacing, typography } from "@mobile/theme/tokens";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * Narrowest a legal-table column may become before its cells stop being
 * readable. #1748: five columns cannot be made legible inside a 320pt phone at
 * any shrink factor, so the table reserves this much per column and scrolls
 * horizontally instead of clipping what does not fit.
 */
const LEGAL_TABLE_MIN_COLUMN_WIDTH = 108;

// Shared legal markdown parser used by Privacy Notice / Terms screens.
// Adds ordered lists (`1. `), inline links (`[text](url)`), and inline code
// (`` `code` ``) — the extra markdown features the landing-page's
// content/legal/term-of-use.md relies on but the privacy-policy markdown does
// not. Keeping the privacy parser untouched preserves its parity contracts.
export { parseLegalMarkdown };
export type { LegalMarkdownBlock };

export type LegalInlineFragment =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: LegalInlineFragment[] }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; href: string };

// Fresh instance per call — `extractInlineFragments` recurses into bold content,
// and a shared global regex would leak `lastIndex` between outer/inner invocations
// and infinite-loop. Order matters: bold first (bold can wrap a link), then
// link, then code.
function createInlineRegex(): RegExp {
  return /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`/g;
}

export function extractInlineFragments(text: string): LegalInlineFragment[] {
  const inlineRe = createInlineRegex();
  const out: LegalInlineFragment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = inlineRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push({ kind: "text", text: text.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      out.push({ kind: "bold", children: extractInlineFragments(match[1]) });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      out.push({ kind: "link", text: match[2], href: match[3] });
    } else if (match[4] !== undefined) {
      out.push({ kind: "code", text: match[4] });
    }
    lastIndex = inlineRe.lastIndex;
  }

  if (lastIndex < text.length) {
    out.push({ kind: "text", text: text.slice(lastIndex) });
  }

  return out;
}

export type LegalMarkdownStyles = ReturnType<typeof createLegalMarkdownStyles>;

export function createLegalMarkdownStyles(colors: ThemeColors) {
  return StyleSheet.create({
    legalH1: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "600",
      lineHeight: 32,
      marginBottom: 12,
      marginTop: 2,
    },
    legalH1Desktop: {
      fontSize: 28,
      lineHeight: 38,
    },
    legalH2: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "600",
      lineHeight: 28,
      marginBottom: 12,
      marginTop: 32,
    },
    legalH2Desktop: {
      fontSize: 28,
      lineHeight: 32,
    },
    legalH3: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
      lineHeight: 24,
      marginBottom: 8,
      marginTop: 20,
    },
    legalH3Desktop: {
      fontSize: 20,
      lineHeight: 26,
    },
    legalBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "400",
      lineHeight: 22,
      marginVertical: 4,
    },
    legalBodyDesktop: {
      fontSize: 17,
      lineHeight: 27,
    },
    legalStrong: {
      fontWeight: "700",
    },
    legalCode: {
      backgroundColor: "rgba(48, 65, 85, 0.08)",
      borderRadius: 4,
      fontFamily: typography.family,
      fontSize: 15,
      paddingHorizontal: 4,
      paddingVertical: 1,
    },
    legalLink: {
      color: colors.link,
      fontWeight: "600",
      textDecorationLine: "underline",
    },
    legalList: {
      gap: 0,
      marginBottom: 8,
      marginTop: 6,
    },
    legalListItem: {
      flexDirection: "row",
      gap: spacing.sm,
      paddingLeft: 16,
    },
    legalBullet: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 22,
      width: 10,
    },
    legalBulletDesktop: {
      fontSize: 17,
      lineHeight: 27,
    },
    legalOrderedMarker: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 22,
      minWidth: 24,
    },
    legalOrderedMarkerDesktop: {
      fontSize: 17,
      lineHeight: 27,
    },
    legalRule: {
      borderTopColor: "rgba(48, 65, 85, 0.14)",
      borderTopWidth: 1,
      marginVertical: 32,
      width: "100%",
    },
    legalTableScroller: {
      marginBottom: 16,
      marginTop: 8,
      width: "100%",
    },
    /** flexGrow so a table that fits still fills the width instead of hugging its minimum. */
    legalTableScrollContent: {
      flexGrow: 1,
    },
    legalTable: {
      borderColor: "rgba(48, 65, 85, 0.14)",
      borderRadius: 8,
      borderWidth: 1,
      flexGrow: 1,
      overflow: "hidden",
    },
    legalTableRow: {
      borderTopColor: "rgba(48, 65, 85, 0.1)",
      borderTopWidth: 1,
      flexDirection: "row",
    },
    legalTableHeaderRow: {
      backgroundColor: "rgba(48, 65, 85, 0.06)",
      borderTopWidth: 0,
    },
    legalTableCell: {
      color: colors.ink,
      flex: 1,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
      paddingHorizontal: 8,
      paddingVertical: 8,
    },
    legalTableCellDesktop: {
      fontSize: 15,
      lineHeight: 22,
    },
    /**
     * Inside the horizontal scroller there is no width to flex against, so a
     * fixed column width is what makes the cell wrap. Without it every row
     * renders on one line and the table grows to thousands of points wide.
     */
    legalTableCellScrollable: {
      flexBasis: LEGAL_TABLE_MIN_COLUMN_WIDTH,
      flexGrow: 0,
      width: LEGAL_TABLE_MIN_COLUMN_WIDTH,
    },
    legalTableHeaderCell: {
      fontWeight: "700",
    },
  });
}

function openLegalLink(href: string) {
  if (!isSafeLegalHref(href)) {
    return;
  }

  Linking.openURL(href).catch(() => {
    // Swallow: legal-page link is presentational; a failed open should not
    // crash the document. The `href` is still surfaced in accessibility metadata
    // so assistive tech can still convey the destination.
  });
}

export function isSafeLegalHref(href: string): boolean {
  return /^(?:https:\/\/|mailto:)/i.test(href.trim());
}

export function renderLegalInline(
  text: string,
  styles: LegalMarkdownStyles,
): ReactNode[] {
  const fragments = extractInlineFragments(text);
  return fragments.map((fragment, index) =>
    renderFragment(fragment, styles, `frag-${index}`),
  );
}

function renderFragment(
  fragment: LegalInlineFragment,
  styles: LegalMarkdownStyles,
  key: string,
): ReactNode {
  if (fragment.kind === "text") {
    return <Fragment key={key}>{fragment.text}</Fragment>;
  }
  if (fragment.kind === "bold") {
    return (
      <Text key={key} style={styles.legalStrong}>
        {fragment.children.map((child, index) =>
          renderFragment(child, styles, `${key}-b-${index}`),
        )}
      </Text>
    );
  }
  if (fragment.kind === "code") {
    return (
      <Text key={key} style={styles.legalCode}>
        {fragment.text}
      </Text>
    );
  }

  if (!isSafeLegalHref(fragment.href)) {
    return <Fragment key={key}>{fragment.text}</Fragment>;
  }

  return (
    <Text
      key={key}
      accessibilityRole="link"
      accessibilityHint={fragment.href}
      onPress={() => openLegalLink(fragment.href)}
      style={styles.legalLink}
    >
      {fragment.text}
    </Text>
  );
}

export function LegalMarkdownBlockView({
  block,
  isDesktop,
  styles,
}: {
  block: LegalMarkdownBlock;
  isDesktop: boolean;
  styles: LegalMarkdownStyles;
}) {
  if (block.kind === "heading") {
    const headingStyle =
      block.level === 1
        ? [styles.legalH1, isDesktop ? styles.legalH1Desktop : null]
        : block.level === 2
          ? [styles.legalH2, isDesktop ? styles.legalH2Desktop : null]
          : [styles.legalH3, isDesktop ? styles.legalH3Desktop : null];
    return (
      <Text style={headingStyle}>{renderLegalInline(block.text, styles)}</Text>
    );
  }

  if (block.kind === "hr") {
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.legalRule}
      />
    );
  }

  if (block.kind === "list") {
    return (
      <View style={styles.legalList}>
        {block.items.map((item, index) => (
          <View key={`bullet-${index}`} style={styles.legalListItem}>
            <Text
              style={[
                styles.legalBullet,
                isDesktop ? styles.legalBulletDesktop : null,
              ]}
            >
              {"•"}
            </Text>
            <Text
              style={[
                styles.legalBody,
                isDesktop ? styles.legalBodyDesktop : null,
              ]}
            >
              {renderLegalInline(item, styles)}
            </Text>
          </View>
        ))}
      </View>
    );
  }

  if (block.kind === "orderedList") {
    return (
      <View style={styles.legalList}>
        {block.items.map((item, index) => (
          <View key={`ordered-${index}`} style={styles.legalListItem}>
            <Text
              style={[
                styles.legalOrderedMarker,
                isDesktop ? styles.legalOrderedMarkerDesktop : null,
              ]}
            >
              {`${block.startNumber + index}.`}
            </Text>
            <Text
              style={[
                styles.legalBody,
                isDesktop ? styles.legalBodyDesktop : null,
              ]}
            >
              {renderLegalInline(item, styles)}
            </Text>
          </View>
        ))}
      </View>
    );
  }

  if (block.kind === "table") {
    const cellStyle = [
      styles.legalTableCell,
      isDesktop ? styles.legalTableCellDesktop : styles.legalTableCellScrollable,
    ];
    // #1748 — on a phone the table used to be `overflow: hidden` at 100% width,
    // so on anything narrower than 400pt the outer columns were cut off with no
    // gesture that reached them. Narrow screens now scroll the table sideways,
    // with a fixed column width so each cell still wraps to a readable measure
    // rather than stretching every row onto one very long line.
    //
    // Desktop keeps the original flex layout untouched: the content column is
    // wide enough for the columns to share it, and wrapping it in a horizontal
    // scroller would remove the width constraint and stop the cells wrapping.
    const columnCount = Math.max(block.headers.length, 1);
    const table = (
      <View
        accessibilityRole="summary"
        style={[
          styles.legalTable,
          isDesktop ? null : { minWidth: columnCount * LEGAL_TABLE_MIN_COLUMN_WIDTH },
        ]}
        testID="legal-table"
      >
        <View style={[styles.legalTableRow, styles.legalTableHeaderRow]}>
          {block.headers.map((header, index) => (
            <Text
              key={`th-${index}`}
              style={[...cellStyle, styles.legalTableHeaderCell]}
            >
              {renderLegalInline(header, styles)}
            </Text>
          ))}
        </View>
        {block.rows.map((row, rowIndex) => (
          <View key={`tr-${rowIndex}`} style={styles.legalTableRow}>
            {row.map((cell, cellIndex) => (
              <Text key={`td-${rowIndex}-${cellIndex}`} style={cellStyle}>
                {renderLegalInline(cell, styles)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    );

    if (isDesktop) {
      return table;
    }

    return (
      <ScrollView
        contentContainerStyle={styles.legalTableScrollContent}
        horizontal
        showsHorizontalScrollIndicator
        style={styles.legalTableScroller}
      >
        {table}
      </ScrollView>
    );
  }

  if (block.kind === "paragraph") {
    return (
      <Text
        style={[styles.legalBody, isDesktop ? styles.legalBodyDesktop : null]}
      >
        {renderLegalInline(block.text, styles)}
      </Text>
    );
  }

  const _exhaustive: never = block;
  return _exhaustive;
}

export function useLegalMarkdownStyles(): LegalMarkdownStyles {
  return useThemedStyles(createLegalMarkdownStyles);
}
