import { View } from "react-native";

import type { ShopTermsViewModel } from "@mobile/account/policyResource";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Info as InfoIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createShopDetailScreenStyles } from "./shopDetailStyles";

export function ShopTermsPanel({ terms }: { terms: ShopTermsViewModel }) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.termsPanel} testID="shop-detail-terms-panel">
      <View style={styles.termsHeader}>
        <Text style={styles.termsEmoji}>{terms.eyebrow}</Text>
        <View style={styles.termsTitleWrap}>
          <Text style={styles.sectionTitle}>{tc(terms.title)}</Text>
          <Text style={styles.termsSubtitle}>{tc(terms.subtitle)}</Text>
        </View>
        <InfoIcon
          color={colors.muted}
          size={20}
          strokeWidth={typography.iconStrokeWidth}
        />
      </View>
      <Text style={styles.termsSectionTitle}>{tc(terms.exclusionsTitle)}</Text>
      {terms.body ? (
        <Text style={styles.termsFreeformBody} testID="shop-detail-terms-body">
          {terms.body}
        </Text>
      ) : (
        <View style={styles.termsList}>
          {terms.bullets.map((bullet) => (
            <View key={bullet} style={styles.termBulletRow}>
              {/* #426 — muted legal markers, not tip-style green dots */}
              <Text style={styles.termBulletDot}>•</Text>
              <Text style={styles.termBulletText}>{bullet}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
