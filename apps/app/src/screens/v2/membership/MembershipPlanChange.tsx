import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import type { MembershipErrorNotice } from "./membershipPaywallModel";
import type {
  MembershipPlanChangeConfirm,
  MembershipPlanChangeView,
} from "./membershipPlanChangeModel";
import { MembershipInlineNotice, MembershipSecondaryButton } from "./MembershipStateCard";

/*
 * Monthly <-> yearly on the manage view (brief section 6, slice B3).
 *
 * The section sits inside the manage card, above "Manage subscription", so a
 * subscription that changes plan elsewhere reads "switch ... from Manage
 * subscription" right above that link. The switch itself always goes through
 * the confirm sheet first: the sheet says what the store will charge and when,
 * then the store's own sheet takes over.
 *
 * 200% text: nothing is clamped or capped, text has no fixed height, and the
 * sheet scrolls, so the renewal terms are never cut off.
 */

export function MembershipPlanChangeSection({
  busy,
  onCheckStatus,
  onOpen,
  outcome,
  view,
}: {
  readonly busy: boolean;
  readonly onCheckStatus: () => void;
  readonly onOpen: () => void;
  /** What the store answered after the last switch, if anything. */
  readonly outcome: MembershipErrorNotice | null;
  readonly view: MembershipPlanChangeView;
}) {
  const styles = useThemedStyles(createMembershipPlanChangeStyles);
  if (view.kind === "hidden" && !outcome) return null;
  return (
    <View style={styles.section} testID="membership-v2-plan-change">
      {view.kind === "note" ? (
        <Text style={styles.line} testID="membership-v2-plan-change-note">
          {view.line}
        </Text>
      ) : null}
      {view.kind === "offer" ? (
        <>
          <Text style={styles.current}>{view.currentLine}</Text>
          {view.savingsLabel ? (
            <Text style={styles.savings} testID="membership-v2-plan-change-savings">
              {view.savingsLabel}
            </Text>
          ) : null}
          <MembershipSecondaryButton
            busy={busy}
            label={view.actionLabel}
            onPress={onOpen}
            testID="membership-v2-plan-change-action"
          />
        </>
      ) : null}
      {outcome ? (
        <View testID="membership-v2-plan-change-outcome">
          <MembershipInlineNotice notice={outcome} onCheckStatus={onCheckStatus} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The confirm sheet before a plan change. Two plain choices of equal reach:
 * switch, or keep the current plan. Nothing is preselected and dismissing it
 * (scrim, Android back) keeps the current plan.
 */
export function MembershipPlanChangeSheet({
  confirm,
  onCancel,
  onConfirm,
}: {
  readonly confirm: MembershipPlanChangeConfirm;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const styles = useThemedStyles(createMembershipPlanChangeStyles);
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();

  const sheet = (
    <View style={styles.overlay}>
      {/* Tap-outside keeps the current plan; hidden from screen readers,
          which reach the same choice through the cancel button. */}
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onPress={onCancel}
        style={styles.scrim}
      />
      <View
        {...({ role: "dialog" } as const)}
        accessibilityLabel={confirm.title}
        accessibilityViewIsModal
        style={[styles.sheet, { paddingBottom: insets.bottom + v2Space.md }]}
        testID="membership-v2-plan-change-sheet"
      >
        <ScrollView contentContainerStyle={styles.sheetContent}>
          <Text accessibilityRole="header" style={styles.title}>
            {confirm.title}
          </Text>
          {confirm.lines.map((line) => (
            <Text key={line} style={styles.body}>
              {line}
            </Text>
          ))}
          <Text style={styles.disclosure} testID="membership-v2-plan-change-disclosure">
            {confirm.disclosure}
          </Text>
          <Pressable
            accessibilityLabel={confirm.confirmLabel}
            accessibilityRole="button"
            onPress={onConfirm}
            style={styles.confirm}
            testID="membership-v2-plan-change-confirm"
          >
            <Text style={styles.confirmLabel}>{confirm.confirmLabel}</Text>
          </Pressable>
          <MembershipSecondaryButton
            label={confirm.cancelLabel}
            onPress={onCancel}
            testID="membership-v2-plan-change-cancel"
          />
        </ScrollView>
      </View>
    </View>
  );

  if (Platform.OS === "web") {
    // Same trick as LogoutConfirmCard: RN web can paint a nested Modal inline.
    return <View style={[styles.webLayer, webFixedLayerStyle]}>{sheet}</View>;
  }
  return (
    // onRequestClose: Android back keeps the current plan.
    <Modal
      animationType={reducedMotion ? "none" : "slide"}
      onRequestClose={onCancel}
      statusBarTranslucent
      transparent
      visible
    >
      {sheet}
    </Modal>
  );
}

/** RN web accepts `fixed`; escape scroll parents the way bottom nav does. */
const webFixedLayerStyle = {
  position: "fixed",
  zIndex: 1000,
} as unknown as ViewStyle;

function createMembershipPlanChangeStyles(colors: ThemeColors) {
  const surfaces = v2Surfaces(colors);
  return StyleSheet.create({
    section: {
      gap: v2Space.xs,
    },
    line: {
      ...v2Type.body,
      color: colors.ink,
    },
    current: {
      ...v2Type.label,
      color: colors.muted,
    },
    savings: {
      ...v2Type.label,
      color: colors.accentSoft,
    },
    webLayer: {
      bottom: 0,
      left: 0,
      right: 0,
      top: 0,
    },
    overlay: {
      flex: 1,
      justifyContent: "flex-end",
    },
    scrim: {
      backgroundColor: "rgba(0, 0, 0, 0.5)",
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    sheet: {
      alignSelf: "center",
      backgroundColor: surfaces.page,
      borderTopLeftRadius: v2Shape.sheet,
      borderTopRightRadius: v2Shape.sheet,
      maxHeight: "90%",
      maxWidth: 640,
      width: "100%",
    },
    sheetContent: {
      gap: v2Space.sm,
      paddingHorizontal: v2Space.gutter,
      paddingTop: v2Space.lg,
    },
    title: {
      ...v2Type.section,
      color: surfaces.inkStrong,
    },
    body: {
      ...v2Type.body,
      color: colors.ink,
    },
    disclosure: {
      ...v2Type.caption,
      color: colors.muted,
    },
    confirm: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: v2Shape.pill,
      justifyContent: "center",
      minHeight: 52,
      paddingHorizontal: v2Space.md,
      paddingVertical: v2Space.sm,
    },
    confirmLabel: {
      ...v2Type.title,
      color: colors.onPrimary,
      textAlign: "center",
    },
  });
}
