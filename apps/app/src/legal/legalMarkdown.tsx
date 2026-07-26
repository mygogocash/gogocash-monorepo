import { Fragment, type ReactNode } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";

import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

// Extended sibling of the parser inside CustomerPrivacyPolicyScreen.
// Adds ordered lists (`1. `), inline links (`[text](url)`), and inline code
// (`` `code` ``) — the extra markdown features the landing-page's
// content/legal/term-of-use.md relies on but the privacy-policy markdown does
// not. Keeping the privacy parser untouched preserves its parity contracts.
export type LegalMarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "hr" }
  | { kind: "list"; items: string[] }
  | { kind: "orderedList"; items: string[]; startNumber: number }
  | { kind: "paragraph"; text: string };

export type LegalInlineFragment =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: LegalInlineFragment[] }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; href: string };

const ORDERED_LIST_RE = /^(\d+)\.\s+(.+)$/;
const HEADING_RE = /^(#{1,3})\s+(.+)$/;
// Fresh instance per call — `extractInlineFragments` recurses into bold content,
// and a shared global regex would leak `lastIndex` between outer/inner invocations
// and infinite-loop. Order matters: bold first (bold can wrap a link), then
// link, then code.
function createInlineRegex(): RegExp {
  return /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`/g;
}

export function parseLegalMarkdown(markdown: string): LegalMarkdownBlock[] {
  const blocks: LegalMarkdownBlock[] = [];
  const paragraphLines: string[] = [];
  const lines = markdown.split(/\r?\n/);

  const flushParagraph = () => {
    if (paragraphLines.length === 0) {
      return;
    }
    blocks.push({ kind: "paragraph", text: paragraphLines.join("").trim() });
    paragraphLines.length = 0;
  };

  const pushParagraphLine = (line: string) => {
    const hasHardBreak = /\s{2,}$/.test(line);
    paragraphLines.push(line.trimEnd());
    paragraphLines.push(hasHardBreak ? "\n" : " ");
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    if (trimmed === "---") {
      flushParagraph();
      blocks.push({ kind: "hr" });
      continue;
    }

    const heading = HEADING_RE.exec(trimmed);
    if (heading) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2],
      });
      continue;
    }

    if (trimmed.startsWith("- ")) {
      const items: string[] = [];
      flushParagraph();
      while (index < lines.length) {
        const itemLine = lines[index].trim();
        if (!itemLine.startsWith("- ")) {
          index -= 1;
          break;
        }
        items.push(itemLine.slice(2));
        index += 1;
      }
      blocks.push({ items, kind: "list" });
      continue;
    }

    const orderedStart = ORDERED_LIST_RE.exec(trimmed);
    if (orderedStart) {
      flushParagraph();
      const items: string[] = [orderedStart[2]];
      const startNumber = Number(orderedStart[1]);
      index += 1;
      while (index < lines.length) {
        const itemLine = lines[index].trim();
        const itemMatch = ORDERED_LIST_RE.exec(itemLine);
        if (!itemMatch) {
          index -= 1;
          break;
        }
        items.push(itemMatch[2]);
        index += 1;
      }
      blocks.push({ items, kind: "orderedList", startNumber });
      continue;
    }

    pushParagraphLine(line);
  }

  flushParagraph();
  return blocks;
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
      fontSize: 24,
      fontWeight: "600",
      lineHeight: 32,
      marginBottom: 12,
      marginTop: 2,
    },
    legalH1Desktop: {
      fontSize: 30,
      lineHeight: 38,
    },
    legalH2: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
      lineHeight: 28,
      marginBottom: 12,
      marginTop: 32,
    },
    legalH2Desktop: {
      fontSize: 24,
      lineHeight: 32,
    },
    legalH3: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "600",
      lineHeight: 24,
      marginBottom: 8,
      marginTop: 20,
    },
    legalH3Desktop: {
      fontSize: 18,
      lineHeight: 26,
    },
    legalBody: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "400",
      lineHeight: 22,
      marginVertical: 4,
    },
    legalBodyDesktop: {
      fontSize: 16,
      lineHeight: 27,
    },
    legalStrong: {
      fontWeight: "700",
    },
    legalCode: {
      backgroundColor: "rgba(48, 65, 85, 0.08)",
      borderRadius: 4,
      fontFamily: typography.family,
      fontSize: 13,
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
      fontSize: 14,
      lineHeight: 22,
      width: 10,
    },
    legalBulletDesktop: {
      fontSize: 16,
      lineHeight: 27,
    },
    legalOrderedMarker: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      lineHeight: 22,
      minWidth: 24,
    },
    legalOrderedMarkerDesktop: {
      fontSize: 16,
      lineHeight: 27,
    },
    legalRule: {
      borderTopColor: "rgba(48, 65, 85, 0.14)",
      borderTopWidth: 1,
      marginVertical: 32,
      width: "100%",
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
    return <Text style={headingStyle}>{renderLegalInline(block.text, styles)}</Text>;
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

  return (
    <Text style={[styles.legalBody, isDesktop ? styles.legalBodyDesktop : null]}>
      {renderLegalInline(block.text, styles)}
    </Text>
  );
}

export function useLegalMarkdownStyles(): LegalMarkdownStyles {
  return useThemedStyles(createLegalMarkdownStyles);
}
