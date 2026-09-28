import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import type {
  MembershipActiveCopy,
  MembershipActiveView,
} from "./membershipPaywallModel";
import { MembershipSecondaryButton } from "./MembershipStateCard";

/*
 * The manage view an active member sees at /membership (brief section 3,
 * "already active -> manage"). Cancellation always happens in the store that
 * sold the subscription (Customer Center on native, the Web Billing page on
 * web); a subscription from the other platform's store is named, not linked.
 */
export function MembershipManageCard({
  busy,
  children,
  copy,
  onCheckStatus,
  onManage,
  view,
}: {
  readonly busy: boolean;
  /** Plan-change section (slice B3), placed right above Manage subscription. */
  readonly children?: ReactNode;
  readonly copy: MembershipActiveCopy;
  readonly onCheckStatus: () => void;
  readonly onManage: () => void;
  readonly view: MembershipActiveView;
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createMembershipManageCardStyles);
  const canManage = view.manage === "customer_center" || view.manage === "management_url";
  return (
    <SurfaceCard style={styles.card} testID="membership-v2-active">
      <StatusChip label={copy.chip.label} tone={copy.chip.tone} />
      <Text accessibilityRole="header" style={styles.title}>
        {tc("GoGoPass is active")}
      </Text>
      {copy.welcome ? (
        <Text accessibilityLiveRegion="polite" style={styles.welcome}>
          {copy.welcome}
        </Text>
      ) : null}
      <View style={styles.lines}>
        {copy.lines.map((line) => (
          <Text key={line} style={styles.line}>
            {line}
          </Text>
        ))}
        {copy.otherStoreNote ? (
          <Text style={styles.line} testID="membership-v2-other-store">
            {copy.otherStoreNote}
          </Text>
        ) : null}
      </View>
      {children}
      {canManage ? (
        <MembershipSecondaryButton
          busy={busy}
          label={tc("Manage subscription")}
          onPress={onManage}
          role={view.manage === "management_url" ? "link" : "button"}
          testID="membership-v2-manage"
        />
      ) : null}
      {/* Only a verification pause can clear on a status check; a membership
          whose benefits do not apply (App Review sandbox) gets no check loop. */}
      {view.benefitsPause === "verification" ? (
        <MembershipSecondaryButton
          busy={busy}
          label={tc("Check membership status")}
          onPress={onCheckStatus}
          testID="membership-v2-check-status"
        />
      ) : null}
    </SurfaceCard>
  );
}

function createMembershipManageCardStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    card: {
      gap: v2Space.sm,
      padding: v2Space.md,
    },
    title: {
      ...v2Type.section,
      color: surfaces.inkStrong,
    },
    welcome: {
      ...v2Type.body,
      color: colors.accentSoft,
    },
    lines: {
      gap: v2Space.xxs,
    },
    line: {
      ...v2Type.body,
      color: colors.ink,
    },
  });
}
