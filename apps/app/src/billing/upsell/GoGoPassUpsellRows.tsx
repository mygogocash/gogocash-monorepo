import { useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";

import { trackGoGoPassUpsellEvent } from "@mobile/billing/gogopassTelemetry";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Sparkles, X } from "@mobile/theme/icons";
import { v2Space, v2Type } from "@mobile/theme/v2Tokens";

import {
  formatGoGoPassUpsellPoints,
  goGoPassWithdrawUpsellMessage,
  GOGOPASS_UPSELL_COPY,
  type GoGoPassQuestProspect,
  type GoGoPassUpsellSurface,
  type GoGoPassWithdrawUpsell,
} from "./gogoPassUpsellModel";
import { useGoGoPassUpsellCap } from "./useGoGoPassUpsellCap";

/**
 * What happened to a row. Every event reaches the analytics map
 * (`trackGoGoPassUpsellEvent`: `gogopass_entry_viewed`,
 * `gogopass_entry_tapped`, `gogopass_upsell_dismissed`) and then the
 * optional `onEvent`. Carries the surface only: no amount, no id.
 */
export type GoGoPassUpsellEvent = {
  readonly surface: GoGoPassUpsellSurface;
  readonly type: "dismissed" | "opened" | "shown";
};

const MEMBERSHIP_HREF = "/membership";

/*
 * One inline, non-blocking row: the fact, a "See GoGoPass" link and a dismiss
 * button. No checkbox, nothing pre-selected, no price, no trial promise. It
 * never covers or disables anything around it.
 */
function GoGoPassUpsellRow({
  message,
  onDismiss,
  onOpen,
  testID,
}: {
  readonly message: string;
  readonly onDismiss: () => void;
  readonly onOpen: () => void;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <SurfaceCard style={styles.card} testID={testID}>
      <View style={styles.row}>
        <View style={[styles.mark, { backgroundColor: colors.primarySoft }]}>
          <Sparkles color={colors.primaryDark} size={18} />
        </View>
        <View style={styles.copy}>
          <Text style={[styles.message, { color: colors.ink }]}>{message}</Text>
          <Pressable
            accessibilityRole="link"
            hitSlop={8}
            onPress={onOpen}
            style={styles.link}
          >
            <Text style={[styles.linkText, { color: colors.link }]}>
              {tc(GOGOPASS_UPSELL_COPY.seeGoGoPass)}
            </Text>
          </Pressable>
        </View>
        <Pressable
          accessibilityLabel={tc(GOGOPASS_UPSELL_COPY.dismiss)}
          accessibilityRole="button"
          hitSlop={12}
          onPress={onDismiss}
          style={styles.dismiss}
        >
          <X color={colors.muted} size={18} />
        </Pressable>
      </View>
    </SurfaceCard>
  );
}

function useUpsellRowActions(
  surface: GoGoPassUpsellSurface,
  eligible: boolean,
  onEvent: ((event: GoGoPassUpsellEvent) => void) | undefined,
) {
  const router = useRouter();
  // Analytics (slice B5) sees every row event; `onEvent` stays for callers.
  const report = (event: GoGoPassUpsellEvent) => {
    trackGoGoPassUpsellEvent(event);
    onEvent?.(event);
  };
  const cap = useGoGoPassUpsellCap(surface, eligible, () =>
    report({ surface, type: "shown" }),
  );
  return {
    visible: cap.visible,
    onDismiss: () => {
      cap.dismiss();
      report({ surface, type: "dismissed" });
    },
    onOpen: () => {
      report({ surface, type: "opened" });
      router.push(MEMBERSHIP_HREF);
    },
  };
}

/** Non-member row under the withdraw card: this fee with GoGoPass. */
export function GoGoPassWithdrawUpsellCard({
  onEvent,
  upsell,
}: {
  readonly onEvent?: (event: GoGoPassUpsellEvent) => void;
  readonly upsell: GoGoPassWithdrawUpsell;
}) {
  const tc = useCopy();
  const actions = useUpsellRowActions("withdraw_fee", upsell.kind === "prospect", onEvent);
  if (upsell.kind !== "prospect" || !actions.visible) return null;
  const message = goGoPassWithdrawUpsellMessage(upsell);
  return (
    <GoGoPassUpsellRow
      message={tc(message.template, message.values)}
      onDismiss={actions.onDismiss}
      onOpen={actions.onOpen}
      testID="gogopass-upsell-withdraw-fee"
    />
  );
}

/** Non-member row under a completed Quest task: what this award would have added. */
export function GoGoPassQuestUpsellCard({
  onEvent,
  prospect,
}: {
  readonly onEvent?: (event: GoGoPassUpsellEvent) => void;
  readonly prospect: GoGoPassQuestProspect | null;
}) {
  const tc = useCopy();
  const actions = useUpsellRowActions("quest_award", prospect !== null, onEvent);
  if (!prospect || !actions.visible) return null;
  return (
    <GoGoPassUpsellRow
      message={tc(GOGOPASS_UPSELL_COPY.questProspect, {
        percent: String(prospect.boostPercent),
        points: formatGoGoPassUpsellPoints(prospect.bonusPoints),
      })}
      onDismiss={actions.onDismiss}
      onOpen={actions.onOpen}
      testID="gogopass-upsell-quest-award"
    />
  );
}

/**
 * A member's "+N GoGoPass bonus" on a completed Quest task. Points, never
 * baht. The Completed label's green in dark mode; in light mode primaryDark
 * is 2.97:1 on the task card, so it takes the deeper `accent` (7.91:1), the
 * same per-theme tint the Quest tabs use. Never clamped: at 200% text the
 * number is the fact, so the line wraps.
 */
export function GoGoPassQuestBonusLine({ points }: { readonly points: number }) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <Text
      style={[styles.bonus, { color: pickThemed(colors, colors.accent, colors.primaryDark) }]}
      testID="gogopass-quest-bonus"
    >
      {tc(GOGOPASS_UPSELL_COPY.questBonus, { points: formatGoGoPassUpsellPoints(points) })}
    </Text>
  );
}

const styles = StyleSheet.create({
  bonus: { ...v2Type.label },
  card: { marginTop: v2Space.sm, padding: v2Space.sm },
  copy: { flex: 1, gap: v2Space.xxs, minWidth: 0 },
  dismiss: {
    alignItems: "center",
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  link: { alignSelf: "flex-start", paddingVertical: v2Space.xxs },
  linkText: { ...v2Type.label },
  mark: {
    alignItems: "center",
    borderRadius: 999,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  message: { ...v2Type.body },
  row: { alignItems: "flex-start", flexDirection: "row", gap: v2Space.sm },
});
