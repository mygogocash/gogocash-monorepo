import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
  ChevronDown as ChevronDownIcon,
  CircleHelp as HelpIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { minimumTapTargetStyle, TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { typography } from "@mobile/theme/tokens";

/*
 * The FAQ accordion, shared by Missing Orders and Referral.
 *
 * Founder call 2026-08-14: Referral's FAQ takes this design and behaviour, and the two
 * become one component rather than a third copy. Web parity: the first question is open,
 * tapping a question toggles its answer and flips the chevron.
 *
 * The page owns its own heading — the two word and place theirs differently, and both are
 * already held to the section-header lock. This owns the LIST.
 */
export type CustomerFaqItem = {
  readonly answer: string;
  readonly question: string;
};

export function CustomerFaqAccordion({ items }: { items: readonly CustomerFaqItem[] }) {
  const styles = useThemedStyles(createCustomerFaqAccordionStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [openIndex, setOpenIndex] = useState(0);

  return (
    <View style={styles.faqStack}>
      {items.map((item, index) => {
        const open = index === openIndex;
        return (
          <View key={item.question} style={styles.faqCard}>
            <Pressable
              accessibilityRole="button"
              // Without this a screen-reader user cannot tell an open question from a
              // closed one — the Referral copy of this accordion announced nothing.
              accessibilityState={{ expanded: open }}
              /*
               * `accessibilityState` alone leaves aria-expanded UNSET on web — verified null
               * on every row here before adding this. Same gap the Quest tab strip hit with
               * aria-selected, and the reason it carries an explicit prop too. Native reads
               * accessibilityState; the web build needs the attribute spelled out.
               */
              aria-expanded={open}
              hitSlop={TAP_TARGET_HIT_SLOP}
              onPress={() => setOpenIndex(open ? -1 : index)}
              style={styles.faqQuestionRow}
            >
              <HelpIcon
                color={colors.primaryDark}
                size={21}
                strokeWidth={typography.iconStrokeWidth}
              />
              <Text style={styles.faqQuestion}>{tc(item.question)}</Text>
              {/* Rotated by WRAPPING it: the glyph is an svg whose own `style` does not
                  carry a transform reliably across web and native. */}
              <View style={open ? styles.faqChevronOpen : null}>
                <ChevronDownIcon
                  color={colors.ink}
                  size={16}
                  strokeWidth={typography.iconStrokeWidth}
                />
              </View>
            </Pressable>
            {open ? <Text style={styles.faqAnswer}>{tc(item.answer)}</Text> : null}
          </View>
        );
      })}
    </View>
  );
}

function createCustomerFaqAccordionStyles(colors: ThemeColors) {
  return StyleSheet.create({
    faqStack: {
      gap: 8,
      maxWidth: 948,
      width: "100%",
    },
    faqCard: {
      backgroundColor: colors.card,
      /*
       * Light is byte-identical to what Missing Orders shipped. Dark is themed because
       * #B7E7DB is a pale mint that stays pale mint on a dark card, where it reads as a
       * rendering artefact rather than a divider — Referral had already been moved off this
       * literal for exactly that reason (founder call 2026-08-14, chosen over an exact copy).
       */
      borderBottomColor: pickThemed(colors, "#B7E7DB", colors.border),
      borderBottomWidth: 1,
      boxShadow: "0 4px 6px rgba(0,0,0,0.05)",
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    faqQuestionRow: {
      ...minimumTapTargetStyle,
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
    },
    faqQuestion: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "500",
      lineHeight: 21,
    },
    /** 29 = the 21pt glyph plus the row's 8pt gap, so the answer hangs under the question. */
    faqAnswer: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
      paddingLeft: 29,
      paddingTop: 8,
    },
    faqChevronOpen: {
      transform: [{ rotate: "180deg" }],
    },
  });
}
