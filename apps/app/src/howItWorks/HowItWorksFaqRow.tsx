import { StyleSheet } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { HOW_IT_WORKS_COPY } from "@mobile/howItWorks/howItWorksModel";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { BookOpen, ChevronRight } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * "How GoGoCash works" as the first row of today's FAQs page (wide screens and
 * builds without FAQs design A). Today's colours, so it follows the page in
 * light and dark; design A draws its own row in `FaqsGuide`.
 */
export function HowItWorksFaqRow({ onPress }: { onPress: () => void }) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const label = tc(HOW_IT_WORKS_COPY.faqsRow);
  return (
    <MotionPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      hoverLift={false}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      style={styles.row}
      testID="how-it-works-entry-faqs"
    >
      <BookOpen color={colors.primaryDark} size={22} />
      <Text style={styles.label}>{label}</Text>
      <ChevronRight color={colors.muted} size={16} />
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    label: { color: colors.ink, flex: 1, fontSize: 16, fontWeight: "600", lineHeight: 22, minWidth: 0 },
    row: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      minHeight: 56,
      paddingHorizontal: 16,
    },
  });
}
