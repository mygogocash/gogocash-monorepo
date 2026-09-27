import { StyleSheet, View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import type { MembershipTimelineRow } from "./membershipPaywallModel";

/*
 * "Today — free · {date} — price starts" (brief section 3, trial timeline).
 * Rendered only when the store says this member can take the trial. Dates
 * and the renewal price are computed upstream from the store offering.
 */
export function MembershipTrialTimeline({
  note,
  rows,
}: {
  readonly note: string | null;
  readonly rows: readonly MembershipTimelineRow[];
}) {
  const styles = useThemedStyles(createMembershipTrialTimelineStyles);
  return (
    <View style={styles.root} testID="membership-v2-trial">
      {rows.map((row, index) => (
        <View key={`${row.when}-${row.what}`} style={styles.row}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.rail}
          >
            <View style={[styles.dot, index === 0 ? styles.dotFirst : null]} />
            {index < rows.length - 1 ? <View style={styles.line} /> : null}
          </View>
          <View style={styles.copy}>
            <Text style={styles.when}>{row.when}</Text>
            <Text style={styles.what}>{row.what}</Text>
          </View>
        </View>
      ))}
      {note ? (
        <Text style={styles.note} testID="membership-v2-trial-note">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

function createMembershipTrialTimelineStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    root: {
      gap: v2Space.xxs,
    },
    row: {
      flexDirection: "row",
      gap: v2Space.sm,
    },
    rail: {
      alignItems: "center",
      width: 12,
    },
    dot: {
      backgroundColor: colors.border,
      borderRadius: 6,
      height: 12,
      marginTop: 4,
      width: 12,
    },
    dotFirst: {
      backgroundColor: colors.primary,
    },
    line: {
      backgroundColor: surfaces.borderSubtle,
      flex: 1,
      marginVertical: 2,
      width: 2,
    },
    copy: {
      flex: 1,
      paddingBottom: v2Space.xs,
    },
    when: {
      ...v2Type.label,
      color: surfaces.inkStrong,
    },
    what: {
      ...v2Type.caption,
      color: colors.muted,
    },
    note: {
      ...v2Type.caption,
      color: colors.muted,
    },
  });
}
