import { StyleSheet } from "react-native";

import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import type { MembershipValueCardCopy } from "./membershipPaywallModel";

/*
 * Personal value card: what GoGoPass would have done for THIS member over
 * their real recent history (brief section 3, "Truthful savings"). The copy
 * is resolved upstream and is null whenever there is nothing true to say.
 */
export function MembershipValueCard({ copy }: { readonly copy: MembershipValueCardCopy }) {
  const styles = useThemedStyles(createMembershipValueCardStyles);
  return (
    <SurfaceCard style={styles.card} testID="membership-v2-value">
      <Text style={styles.sentence}>{copy.sentence}</Text>
      {copy.aboveMonthlyPrice ? (
        <Text style={styles.emphasis}>{copy.aboveMonthlyPrice}</Text>
      ) : null}
      <Text style={styles.footnote}>{copy.footnote}</Text>
    </SurfaceCard>
  );
}

function createMembershipValueCardStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    card: {
      backgroundColor: colors.primarySoft,
      gap: v2Space.xs,
      padding: v2Space.md,
    },
    sentence: {
      ...v2Type.title,
      color: surfaces.inkStrong,
    },
    emphasis: {
      ...v2Type.label,
      color: colors.accentSoft,
    },
    footnote: {
      ...v2Type.caption,
      color: colors.ink,
    },
  });
}
