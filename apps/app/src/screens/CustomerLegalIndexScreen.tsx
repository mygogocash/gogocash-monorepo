import { Link } from "expo-router";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useLegalDocumentIndex } from "@mobile/legal/useLegalDocumentIndex";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

export function CustomerLegalIndexScreen() {
  const styles = useThemedStyles(createStyles);
  const { locale } = useLocale();
  const documents = useLegalDocumentIndex();
  return (
    <ScrollView
      contentContainerStyle={styles.content}
      testID="legal-document-index"
    >
      <Text style={styles.title}>
        {locale === "th" ? "เอกสารกฎหมาย" : "Legal documents"}
      </Text>
      <Text style={styles.body}>
        {locale === "th"
          ? "ดูเงื่อนไข ประกาศความเป็นส่วนตัว และนโยบายที่มีผลใช้ในปัจจุบัน"
          : "Review the current terms, privacy notice, and other published policies."}
      </Text>
      <View style={styles.list}>
        {documents.map((document) => {
          const canonicalHref =
            document.slug === "terms-of-service"
              ? "/terms-of-service"
              : document.slug === "privacy-notice"
                ? "/privacy-notice"
                : `/legal/${document.slug}`;
          return (
            <Link asChild href={canonicalHref as never} key={document.slug}>
              <Pressable accessibilityRole="link" style={styles.row}>
                <Text style={styles.rowTitle}>
                  {locale === "th"
                    ? document.navigation.labelTh
                    : document.navigation.labelEn}
                </Text>
                <Text
                  style={styles.meta}
                >{`v${document.version} • ${document.effectiveAt}`}</Text>
              </Pressable>
            </Link>
          );
        })}
      </View>
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 23,
      marginTop: spacing.sm,
    },
    content: {
      alignSelf: "center",
      maxWidth: 800,
      padding: spacing.xl,
      width: "100%",
    },
    list: { gap: spacing.md, marginTop: spacing.xl },
    meta: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      marginTop: spacing.xs,
    },
    row: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      padding: spacing.lg,
    },
    rowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
    },
  });
}
