import type { SupportContextType } from "@gogocash/contracts";
import { ScrollView, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ChatSheetV2 } from "@mobile/components/v2/chat/ChatSheetV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ChevronRight } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";
import {
  useSupportContextOptions,
  type SupportContextOption,
} from "@mobile/screens/v2/activity/support/supportContextOptions";
import {
  supportOptionCaption,
  supportSourceStatus,
} from "@mobile/screens/v2/activity/support/supportThreadModel";

/*
 * Self-serve picker (plan §7, §10.4): the member's own recent claims or
 * withdrawals. A pick sends a `context` message; the server re-checks
 * ownership and answers with the source status only. Loading, empty, error and
 * offline are each explicit, and "Not listed?" always leads to the composer.
 */
export function SupportContextPickerSheetV2({
  onClose,
  onPick,
  onTypeInstead,
  type,
}: {
  readonly onClose: () => void;
  readonly onPick: (type: SupportContextType, option: SupportContextOption) => void;
  readonly onTypeInstead: () => void;
  readonly type: SupportContextType | null;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const neutral = v2StatusTone(colors, "neutral").fg;
  const action = v2StatusTone(colors, "success").fg;
  const { state, reload } = useSupportContextOptions(type);
  const claims = type === "missing_order";

  return (
    <ChatSheetV2
      onClose={onClose}
      testID="support-picker"
      title={claims ? tc("Choose a claim") : tc("Choose a withdrawal")}
      visible={type !== null}
    >
      <ScrollView contentContainerStyle={styles.list} style={styles.scroll}>
        {state.kind === "loading" || state.kind === "idle" ? (
          <View
            accessibilityLabel={tc("Loading")}
            accessibilityRole="progressbar"
            style={styles.list}
            testID="support-picker-loading"
          >
            {[0, 1, 2].map((key) => (
              <ShimmerBlock height={56} key={key} radius={v2Shape.strip} />
            ))}
          </View>
        ) : state.kind === "ready" ? (
          state.options.length === 0 ? (
            <Text style={[styles.note, { color: neutral }]} testID="support-picker-empty">
              {claims ? tc("No cashback claims yet") : tc("No withdrawals yet")}
            </Text>
          ) : (
            state.options.map((option) => {
              const title = option.title ?? (claims ? tc("Cashback claim") : tc("Withdrawal"));
              const caption = type ? supportOptionCaption(type, option, locale) : null;
              const status = supportSourceStatus(type ?? "withdrawal", option.status);
              return (
                <SpringPressable
                  accessibilityLabel={[title, caption, tc(status.label)].filter(Boolean).join(", ")}
                  accessibilityRole="button"
                  contentStyle={[styles.row, { borderBottomColor: surfaces.borderSubtle }]}
                  // A pick from a list (#6058): nothing is pre-selected, so every tap is a choice.
                  haptic="segmentChange"
                  key={option.id}
                  onPress={() => type && onPick(type, option)}
                  pressScale={motion.scale.subtlePress}
                  testID={`support-picker-option-${option.id}`}
                >
                  <View style={styles.rowCopy}>
                    <Text numberOfLines={1} style={[styles.rowTitle, { color: surfaces.inkStrong }]}>
                      {title}
                    </Text>
                    {caption ? (
                      <Text numberOfLines={1} style={[styles.rowCaption, { color: neutral }]}>
                        {caption}
                      </Text>
                    ) : null}
                  </View>
                  <StatusChip label={tc(status.label)} tone={status.tone} />
                  <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
                    <ChevronRight color={neutral} size={16} weight="bold" />
                  </View>
                </SpringPressable>
              );
            })
          )
        ) : (
          <View accessibilityRole="alert" style={styles.failure} testID={`support-picker-${state.kind}`}>
            <Text style={[styles.note, { color: colors.ink }]}>
              {state.kind === "offline"
                ? tc("You're offline")
                : claims
                  ? tc("Couldn't load your claims")
                  : tc("Couldn't load your withdrawals")}
            </Text>
            <SpringPressable
              accessibilityLabel={tc("Try again")}
              accessibilityRole="button"
              contentStyle={styles.textButton}
              onPress={reload}
              pressScale={motion.scale.subtlePress}
              testID="support-picker-retry"
            >
              <Text style={[styles.textButtonLabel, { color: action }]}>{tc("Try again")}</Text>
            </SpringPressable>
          </View>
        )}
      </ScrollView>
      <SpringPressable
        accessibilityLabel={tc("Not listed? Type a message instead")}
        accessibilityRole="button"
        contentStyle={styles.textButton}
        onPress={onTypeInstead}
        pressScale={motion.scale.subtlePress}
        testID="support-picker-type-instead"
      >
        <Text style={[styles.textButtonLabel, { color: action }]}>
          {tc("Not listed? Type a message instead")}
        </Text>
      </SpringPressable>
    </ChatSheetV2>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flexGrow: 0,
  },
  list: {
    gap: v2Space.xs,
  },
  row: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: v2Space.xs,
    minHeight: 56,
    paddingVertical: v2Space.xs,
  },
  rowCopy: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  rowCaption: {
    fontSize: 13,
    lineHeight: 18,
  },
  note: {
    fontSize: 15,
    lineHeight: 22,
    paddingVertical: v2Space.sm,
    textAlign: "center",
  },
  failure: {
    alignItems: "center",
  },
  textButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.sm,
  },
  textButtonLabel: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
  },
});
